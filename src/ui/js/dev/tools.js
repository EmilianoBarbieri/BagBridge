// BagBridge 3 — develop tools of phase 5 (Capture One layout): Histogram, White Balance, Exposure, High Dynamic
// Range (Exposure tab), Vibrance (Color tab), Export (Output tab). Written by Claude.
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, slider, select, segmented, iconButton, toast } from "/js/ui-kit.js";
import { icon } from "/js/icons.js";
import { drawWaveform, drawParade, drawVectorscope } from "/js/dev/scopes.js";
import { registerTool, setToolActions } from "/js/tools.js";
import { registerShortcut } from "/js/shortcuts.js";
import { getState, setState } from "/js/state.js";
import * as dev from "/js/dev/session.js";
import { exportCurrent, isRunning, cancel } from "/js/dev/export.js";

const controls = [];          // {keys, update()} for every bound control
const hints = [];

// ui-kit already prefixes "+" on centred sliders
const signed = (d = 0) => (v) => Number(v).toFixed(d);

/** Value of a settings key; "group.key" reads inside a 2.x nested object (e.g. "vignettePro.amount"). */
export function getPath(key) {
  const [a, b] = key.split(".");
  const v = dev.get(a);
  return b ? (v && typeof v === "object" ? v[b] : undefined) : v;
}

/** Set a (possibly nested) settings key. */
export function setPath(key, value, commit) {
  const [a, b] = key.split(".");
  if (!b) return dev.set({ [a]: value }, commit);
  const cur = dev.get(a);
  dev.set({ [a]: { ...(cur && typeof cur === "object" ? cur : {}), [b]: value } }, commit);
}

/** Register a control to refresh when one of `keys` (top-level settings keys) changes. */
export function track(keys, update) {
  controls.push({ keys: keys.map((k) => k.split(".")[0]), update });
}

/** Slider bound to a settings key (nested keys allowed). opts: min, max, step, def, format. */
export function bound(key, label, opts = {}) {
  const def = opts.def ?? 0;
  const s = slider({
    label: t(label), min: opts.min ?? -100, max: opts.max ?? 100, step: opts.step ?? 1, value: def, defaultValue: def,
    format: opts.format || signed(0),
    onInput: (v) => setPath(key, v, false),
    onChange: (v) => setPath(key, v, true),
  });
  track([key], () => { const v = getPath(key); s.set(v === undefined || v === null || v === "" ? def : Number(v)); });
  return s.el;
}

/** Tool body with the "no image" hint; build(content) fills it. */
export function body(container, build) {
  const hint = el("div", { class: "dev-hint" }, t("dev.noImage"));
  const content = el("div", { class: "dev-body" });
  build(content);
  container.append(hint, content);
  hints.push({ hint, content });
  queueMicrotask(refreshAll);           // tools are rendered lazily, maybe after the image was loaded
}

/** Reset button in the tool header. values: {key: default}; a key may be a whole 2.x group object. */
export function resetAction(toolId, keys, values = {}) {
  setToolActions(toolId, [iconButton({ icon: "refresh", title: t("dev.reset"), onClick: () => {
    const defaults = { wbMode: "asShot", ...values };
    dev.set(Object.fromEntries(keys.map((k) => [k, defaults[k] ?? 0])), true);
  } })]);
}

export function refreshAll() {
  const on = !!dev.current();
  for (const h of hints) { h.hint.hidden = on; h.content.hidden = !on; }
  if (on) for (const c of controls) c.update();
}

// ------------------------------------------------------------------ histogram + scopes (phase 9)
let lastBins = null, lastSnap = null;
bus.on("dev:histogram", (bins) => { lastBins = bins; });
bus.on("dev:scopeimg", (snap) => { lastSnap = snap; });
const SCOPES = ["histogram", "waveform", "parade", "vector"];

function histogramTool(container) {
  let mode = SCOPES.includes(getState("dev.scope")) ? getState("dev.scope") : "histogram";
  let vzoom = getState("dev.scopeZoom") === 2 ? 2 : 1;
  const cv = el("canvas", { class: "dev-histo", width: "512", height: "160" });
  const info = el("div", { class: "dev-histo-info muted" });
  const seg = segmented({ items: SCOPES.map((v) => ({ value: v, label: t("dev.scope." + v), title: t("dev.scope." + v + "Hint") })), value: mode,
    onChange: (v) => { mode = v; setState("dev.scope", v); shape(); redraw(); } });
  seg.el.classList.add("dev-scope-seg");
  container.append(seg.el, cv, info);
  cv.addEventListener("click", () => {
    if (mode !== "vector") return;
    vzoom = vzoom === 1 ? 2 : 1;
    setState("dev.scopeZoom", vzoom);
    redraw();
  });
  function shape() {
    const sq = mode === "vector";
    cv.width = sq ? 360 : 512;
    cv.height = sq ? 360 : mode === "histogram" ? 160 : 256;
    cv.className = "dev-histo" + (sq ? " vector" : mode === "histogram" ? "" : " wave");
    cv.title = sq ? t("dev.scope.zoomHint") : "";
  }
  const drawHisto = (bins) => {
    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    let max = 1;
    for (let c = 0; c < 3; c++) for (let i = 2; i < 254; i++) max = Math.max(max, bins[c][i]);
    ctx.globalCompositeOperation = "lighter";
    const colors = ["rgba(230,60,60,0.75)", "rgba(60,200,80,0.75)", "rgba(70,110,240,0.8)"];
    for (let c = 0; c < 3; c++) {
      ctx.fillStyle = colors[c];
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < 256; i++) ctx.lineTo((i / 255) * W, H - Math.min(1, Math.sqrt(bins[c][i] / max)) * H);
      ctx.lineTo(W, H);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  };
  function redraw() {
    if (lastBins) {
      const bins = lastBins;
      const total = bins[3].reduce((a, b) => a + b, 0) || 1;
      const lo = (bins[3][0] / total) * 100, hi = ((bins[0][255] + bins[1][255] + bins[2][255]) / 3 / total) * 100;
      info.textContent = t("dev.clipInfo", { lo: lo.toFixed(1), hi: hi.toFixed(1) });
    }
    if (mode === "histogram") { if (lastBins) drawHisto(lastBins); return; }
    if (!lastSnap) return;
    if (mode === "waveform") drawWaveform(cv, lastSnap);
    else if (mode === "parade") drawParade(cv, lastSnap);
    else drawVectorscope(cv, lastSnap, vzoom);
  }
  shape();
  bus.on("dev:histogram", redraw);
  redraw();
}

// ------------------------------------------------------------------ white balance
function wbTool(container) {
  const mode = select({
    items: ["asShot", "auto", "daylight", "cloudy", "shade", "tungsten", "fluorescent", "flash", "custom"]
      .map((v) => ({ value: v, label: t("dev.wb." + v) })),
    value: "asShot",
    onChange: (v) => {
      const wb = dev.currentWB();
      dev.set(v === "custom" && wb ? { wbMode: v, wbKelvin: wb.kelvin, wbTintC: wb.tint } : { wbMode: v }, true);
    },
  });
  const toCustom = (patch, commit) => {
    const wb = dev.currentWB();
    dev.set({ wbMode: "custom", wbKelvin: wb.kelvin, wbTintC: wb.tint, ...patch }, commit);
  };
  const kelvin = slider({
    label: t("dev.wb.kelvin"), min: 2000, max: 12000, step: 50, value: 5500, defaultValue: 5500,
    format: (v) => `${Math.round(v)} K`,
    onInput: (v) => toCustom({ wbKelvin: v }, false), onChange: (v) => toCustom({ wbKelvin: v }, true),
  });
  const tint = slider({
    label: t("dev.wb.tint"), min: -100, max: 100, step: 1, value: 0, defaultValue: 0, format: signed(0),
    onInput: (v) => toCustom({ wbTintC: v }, false), onChange: (v) => toCustom({ wbTintC: v }, true),
  });
  const asShot = el("div", { class: "dev-note muted" });
  controls.push({ keys: ["wbMode", "wbKelvin", "wbTintC"], update: () => {
    const wb = dev.currentWB();
    mode.set(dev.get("wbMode") || "asShot");
    if (wb) { kelvin.set(wb.kelvin); tint.set(wb.tint); }
    const a = dev.asShotWB();
    asShot.textContent = a ? t("dev.wb.asShotInfo", { k: a.kelvin, tint: Math.round(a.tint) }) : "";
  } });
  // picker (phase 9): the W cursor tool, handled in tools-normalize.js; stays on until Esc or another tool
  const pickBtn = el("button", { class: "btn dev-wb-pick", title: t("wb.pickPrompt"), onclick: () => bus.emit("cursor:set", "picker") },
    icon("picker"), " ", t("wb.pick"));
  bus.on("cursor", (n) => pickBtn.classList.toggle("active", n === "picker"));
  pickBtn.classList.toggle("active", getState("cursorTool", "pan") === "picker");
  body(container, (c) => c.append(el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.wb.mode")), mode.el),
    el("div", { class: "dev-row dev-buttons" }, pickBtn), kelvin.el, tint.el, asShot));
}

// ------------------------------------------------------------------ export
const FORMAT_ITEMS = ["jpeg", "tiff16", "tiff8", "png16", "png8", "webp"];
const SPACE_ITEMS = ["srgb", "p3", "adobe", "prophoto", "rec2020"];

function exportTool(container) {
  const st = { format: "jpeg", colorSpace: "srgb", quality: 92, longSide: 0, folder: "", ...(getState("dev.export", {}) || {}) };
  const save = () => setState("dev.export", { format: st.format, colorSpace: st.colorSpace, quality: st.quality, longSide: st.longSide, folder: st.folder });
  const fmt = select({ items: FORMAT_ITEMS.map((f) => ({ value: f, label: t("dev.fmt." + f) })), value: st.format,
    onChange: (v) => { st.format = v; quality.el.hidden = !["jpeg", "webp"].includes(v); save(); } });
  const space = select({ items: SPACE_ITEMS.map((s) => ({ value: s, label: t("dev.space." + s) })), value: st.colorSpace,
    onChange: (v) => { st.colorSpace = v; save(); } });
  const quality = slider({ label: t("dev.quality"), min: 50, max: 100, step: 1, value: st.quality, defaultValue: 92,
    format: (v) => String(Math.round(v)), onChange: (v) => { st.quality = Math.round(v); save(); } });
  quality.el.hidden = !["jpeg", "webp"].includes(st.format);
  const longSide = el("input", { class: "input", type: "number", min: "0", step: "100", value: String(st.longSide || ""), placeholder: t("dev.fullSize") });
  longSide.addEventListener("change", () => { st.longSide = Math.max(0, parseInt(longSide.value, 10) || 0); save(); });
  const folderLabel = el("span", { class: "dev-folder muted" });
  const showFolder = () => { folderLabel.textContent = st.folder || t("dev.sameFolder"); folderLabel.title = st.folder; };
  showFolder();
  const pick = el("button", { class: "btn", onclick: async () => {
    try {
      const r = await api("/api/dialog/pick-folder", { title: t("dev.chooseDest"), initialDir: st.folder });
      if (!r.canceled && r.folder) { st.folder = r.folder; save(); showFolder(); }
    } catch (e) { toast(e.message, "error"); }
  } }, t("dev.choose"));
  const same = el("button", { class: "btn", onclick: () => { st.folder = ""; save(); showFolder(); } }, t("dev.sameFolderShort"));
  const progress = el("progress", { class: "dev-progress", max: "1", value: "0", hidden: true });
  const go = el("button", { class: "btn primary dev-export-btn" }, t("dev.export"));
  go.addEventListener("click", async () => {
    if (isRunning()) { cancel(); return; }
    progress.hidden = false;
    go.textContent = t("common.cancel");
    try {
      const file = await exportCurrent({ format: st.format, colorSpace: st.colorSpace, quality: st.quality, longSide: st.longSide, folder: st.folder },
        (f) => { progress.value = f; });
      toast(t("dev.exported", { name: file.split(/[\\/]/).pop() }), "success");
      api("/api/reveal", { path: file }).catch(() => {});
    } catch (e) {
      if (e.message !== "cancelled") toast(t("dev.exportFailed") + " — " + e.message, "error");
    } finally {
      progress.hidden = true;
      progress.value = 0;
      go.textContent = t("dev.export");
    }
  });
  body(container, (c) => c.append(
    el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.format")), fmt.el),
    el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.colorSpace")), space.el),
    quality.el,
    el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.longSide")), longSide),
    el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.destination")), folderLabel),
    el("div", { class: "dev-row dev-buttons" }, same, pick),
    progress, go));
}

export function registerDevTools() {
  registerTool({ id: "dev.histogram", tab: "exposure", title: "dev.histogram", order: 5, render(c) { body(c, histogramTool); } });
  registerTool({ id: "dev.wb", tab: "exposure", title: "dev.wb", order: 10, render(c) {
    wbTool(c);
    resetAction("dev.wb", ["wbMode"]);
  } });
  registerTool({ id: "dev.exposure", tab: "exposure", title: "dev.exposureTool", order: 20, render(c) {
    body(c, (b) => b.append(
      bound("exposure", "dev.exposure", { min: -4, max: 4, step: 0.01, format: (v) => Number(v).toFixed(2) }),
      bound("contrast", "dev.contrast"), bound("brightness", "dev.brightness"), bound("saturation", "dev.saturation")));
    resetAction("dev.exposure", ["exposure", "contrast", "brightness", "saturation"]);
  } });
  registerTool({ id: "dev.hdr", tab: "exposure", title: "dev.hdr", order: 30, render(c) {
    body(c, (b) => b.append(bound("hdrHighlights", "dev.highlights"), bound("hdrShadows", "dev.shadows"),
      bound("hdrWhites", "dev.whites"), bound("hdrBlacks", "dev.blacks")));
    resetAction("dev.hdr", ["hdrHighlights", "hdrShadows", "hdrWhites", "hdrBlacks"]);
  } });
  registerTool({ id: "dev.vibrance", tab: "color", title: "dev.vibranceTool", order: 10, render(c) {
    body(c, (b) => b.append(bound("vibrance", "dev.vibrance"), bound("saturation", "dev.saturation")));
    resetAction("dev.vibrance", ["vibrance", "saturation"]);
  } });
  registerTool({ id: "dev.export", tab: "output", title: "dev.exportTool", order: 10, render(c) { exportTool(c); } });

  bus.on("dev:loaded", refreshAll);
  bus.on("dev:settings", ({ patch }) => {
    for (const c of controls) if (!patch || c.keys.some((k) => k in patch)) c.update();
  });
  registerShortcut("shift+mod+e", () => {
    const btn = document.querySelector(".dev-export-btn");
    if (btn && dev.current()) btn.click();
  }, { description: t("dev.export") });
  refreshAll();
}
