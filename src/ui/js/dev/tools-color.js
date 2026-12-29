// BagBridge 3 — phase 6 develop tools with custom controls: Curve, Color Balance (3 wheels), Color Editor,
// Film Simulation (previews of the current photo), LUT, Adjustments (copy / paste / styles). Written by Claude.
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, slider, segmented, select, openMenu, dialog, toast } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import { getState, setState } from "/js/state.js";
import { registerShortcut } from "/js/shortcuts.js";
import { getSelection } from "/js/lib/store.js";
import * as dev from "/js/dev/session.js";
import { body, bound, resetAction, track } from "/js/dev/tools.js";
import { curveFn } from "/js/dev/curves.js";
import { FILM_GROUPS } from "/js/dev/looks.js";
import { pick as pickColor } from "/js/dev/picker.js";
import { rangeControls, RANGE_DEF } from "/js/dev/color-range.js";
import * as L from "/js/dev/layers.js";

const IDENT = [[0, 0], [1, 1]];
const clone = (v) => JSON.parse(JSON.stringify(v));
let lastBins = null;
bus.on("dev:histogram", (b) => { lastBins = b; });

// ------------------------------------------------------------------ curve
function curveTool(container) {
  const KEYS = { rgb: "rgbCurve", luma: "lumaCurve", r: "rCurve", g: "gCurve", b: "bCurve" };
  const COLORS = { rgb: "#e6e6e8", luma: "#e6e6e8", r: "#ff5a5a", g: "#4cd964", b: "#5a8dff" };
  let ch = "rgb";
  let drag = -1;
  const cv = el("canvas", { class: "dev-curve", width: "520", height: "520" });
  const seg = segmented({
    items: [{ value: "rgb", label: "RGB" }, { value: "luma", label: t("dev.curve.luma") }, { value: "r", label: "R" },
      { value: "g", label: "G" }, { value: "b", label: "B" }],
    value: ch, onChange: (v) => { ch = v; draw(); },
  });
  const pts = () => clone(dev.get(KEYS[ch]) || IDENT);
  const setPts = (p, commit) => dev.set({ [KEYS[ch]]: p }, commit);
  function draw() {
    const g = cv.getContext("2d"), W = cv.width, H = cv.height;
    g.clearRect(0, 0, W, H);
    if (lastBins) {
      const bins = lastBins[3];
      let mx = 1;
      for (let i = 2; i < 254; i++) mx = Math.max(mx, bins[i]);
      g.fillStyle = "rgba(255,255,255,0.07)";
      g.beginPath();
      g.moveTo(0, H);
      for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.sqrt(Math.min(1, bins[i] / mx)) * H * 0.9);
      g.lineTo(W, H);
      g.fill();
    }
    g.strokeStyle = "rgba(255,255,255,0.10)";
    g.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      g.beginPath(); g.moveTo((i / 4) * W, 0); g.lineTo((i / 4) * W, H); g.stroke();
      g.beginPath(); g.moveTo(0, (i / 4) * H); g.lineTo(W, (i / 4) * H); g.stroke();
    }
    g.beginPath(); g.moveTo(0, H); g.lineTo(W, 0); g.stroke();
    const p = pts(), f = curveFn(p);
    g.strokeStyle = COLORS[ch];
    g.lineWidth = 3;
    g.beginPath();
    for (let i = 0; i <= 200; i++) { const x = i / 200; const y = f(x); i ? g.lineTo(x * W, (1 - y) * H) : g.moveTo(x * W, (1 - y) * H); }
    g.stroke();
    g.fillStyle = COLORS[ch];
    for (const [x, y] of p) { g.beginPath(); g.arc(x * W, (1 - y) * H, 9, 0, Math.PI * 2); g.fill(); }
  }
  const pos = (e) => {
    const r = cv.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };
  const hit = (p, [x, y]) => p.findIndex(([px, py]) => Math.hypot(px - x, (py - y)) < 0.04);
  cv.addEventListener("pointerdown", (e) => {
    if (!dev.current()) return;
    const p = pts(), q = pos(e);
    drag = hit(p, q);
    if (drag < 0) {
      p.push([q[0], curveFn(p)(q[0])]);
      p.sort((a, b) => a[0] - b[0]);
      drag = p.findIndex((v) => v[0] === q[0]);
      setPts(p, false);
    }
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener("pointermove", (e) => {
    if (drag < 0) return;
    const p = pts(), q = pos(e);
    const lo = drag > 0 ? p[drag - 1][0] + 0.01 : 0, hi = drag < p.length - 1 ? p[drag + 1][0] - 0.01 : 1;
    const end = drag === 0 || drag === p.length - 1;
    p[drag] = [end ? p[drag][0] : Math.min(hi, Math.max(lo, q[0])), q[1]];
    setPts(p, false);
    draw();
  });
  cv.addEventListener("pointerup", () => { if (drag >= 0) { drag = -1; setPts(pts(), true); } });
  cv.addEventListener("dblclick", (e) => {
    const p = pts(), i = hit(p, pos(e));
    if (i > 0 && i < p.length - 1) { p.splice(i, 1); setPts(p, true); draw(); }
  });
  track(Object.values(KEYS), draw);
  bus.on("dev:histogram", draw);
  body(container, (b) => b.append(seg.el, cv, el("div", { class: "dev-note muted" }, t("dev.curve.hint"))));
}

// ------------------------------------------------------------------ colour balance wheels
function wheel(zone) {
  const size = 240;
  const cv = el("canvas", { class: "dev-wheel", width: String(size), height: String(size) });
  const base = document.createElement("canvas");
  base.width = base.height = size;
  {
    const g = base.getContext("2d"), r = size / 2 - 4;
    for (let a = 0; a < 360; a += 1) {
      const rad = (a * Math.PI) / 180;
      const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, r);
      grad.addColorStop(0, "rgba(128,128,128,1)");
      grad.addColorStop(1, `hsl(${a}, 70%, 50%)`);
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(size / 2, size / 2);
      g.arc(size / 2, size / 2, r, rad - 0.01, rad + (Math.PI / 180) + 0.01);
      g.fill();
    }
  }
  const get = () => (dev.get("colorBalance") || {})[zone] || { h: 0, s: 0, l: 0 };
  const put = (v, commit) => dev.set({ colorBalance: { ...clone(dev.get("colorBalance") || {}), [zone]: { ...get(), ...v } } }, commit);
  const draw = () => {
    const g = cv.getContext("2d");
    g.clearRect(0, 0, size, size);
    g.drawImage(base, 0, 0);
    const v = get(), r = (size / 2 - 4) * (Number(v.s) || 0) / 100, a = ((Number(v.h) || 0) * Math.PI) / 180;
    const x = size / 2 + Math.cos(a) * r, y = size / 2 - Math.sin(a) * r;
    g.strokeStyle = "#fff"; g.lineWidth = 3;
    g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.stroke();
  };
  const setFrom = (e, commit) => {
    const rc = cv.getBoundingClientRect();
    const dx = (e.clientX - rc.left) / rc.width - 0.5, dy = 0.5 - (e.clientY - rc.top) / rc.height;
    const s = Math.min(100, (Math.hypot(dx, dy) / 0.49) * 100);
    let h = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (h < 0) h += 360;
    put({ h: Math.round(h), s: Math.round(s) }, commit);
    draw();
  };
  let down = false;
  cv.addEventListener("pointerdown", (e) => { if (!dev.current()) return; down = true; cv.setPointerCapture(e.pointerId); setFrom(e, false); });
  cv.addEventListener("pointermove", (e) => { if (down) setFrom(e, false); });
  cv.addEventListener("pointerup", (e) => { if (down) { down = false; setFrom(e, true); } });
  cv.addEventListener("dblclick", () => { put({ h: 0, s: 0 }, true); draw(); });
  const lum = slider({ label: t("dev.cb.lum"), min: -100, max: 100, step: 1, value: 0, defaultValue: 0,
    onInput: (v) => put({ l: v }, false), onChange: (v) => put({ l: v }, true) });
  track(["colorBalance"], () => { draw(); lum.set(Number(get().l) || 0); });
  return el("div", { class: "dev-wheel-box" }, el("div", { class: "dev-wheel-title" }, t("dev.cb." + zone)), cv, lum.el);
}

// ------------------------------------------------------------------ colour editor
const CE_BANDS = [["red", "#e5484d"], ["orange", "#f76b15"], ["yellow", "#f5d90a"], ["green", "#30a46c"], ["cyan", "#00b8d4"],
  ["blue", "#3e63dd"], ["purple", "#8e4ec6"], ["magenta", "#d6409f"]];

function colorEditorTool(container) {
  let band = "red";
  const sw = el("div", { class: "dev-ce-bands" });
  const get = () => (dev.get("colorEditor") || {})[band] || { h: 0, s: 0, l: 0 };
  const put = (k, v, commit) => dev.set({ colorEditor: { ...clone(dev.get("colorEditor") || {}), [band]: { ...get(), [k]: v } } }, commit);
  const mk = (k, label) => slider({ label: t(label), min: -100, max: 100, step: 1, value: 0, defaultValue: 0,
    onInput: (v) => put(k, v, false), onChange: (v) => put(k, v, true) });
  const sh = mk("h", "dev.ce.hue"), ss = mk("s", "dev.ce.sat"), sl = mk("l", "dev.ce.lum");
  const sync = () => {
    const v = get();
    sh.set(Number(v.h) || 0); ss.set(Number(v.s) || 0); sl.set(Number(v.l) || 0);
    const ce = dev.get("colorEditor") || {};
    for (const b of sw.children) {
      const x = ce[b.dataset.band] || {};
      b.classList.toggle("on", b.dataset.band === band);
      b.classList.toggle("changed", !!(Number(x.h) || Number(x.s) || Number(x.l)));
    }
  };
  for (const [id, col] of CE_BANDS) {
    sw.appendChild(el("button", { class: "dev-ce-band", dataset: { band: id }, style: { background: col }, title: t("dev.ce." + id),
      onclick: () => { band = id; sync(); } }));
  }
  // basic mode: the picker selects the nearest of the 8 bands (OKLCh hue centres)
  const BAND_HUE = { red: 25, orange: 55, yellow: 100, green: 145, cyan: 195, blue: 260, purple: 300, magenta: 340 };
  const pickBand = el("button", { class: "btn" }, "⌖ " + t("dev.ce.pickBand"));
  pickBand.addEventListener("click", async () => {
    const c = await pickColor();
    if (!c) return;
    let best = "red", bd = 999;
    for (const [id, h] of Object.entries(BAND_HUE)) { const d = Math.abs(((c.h - h + 540) % 360) - 180); if (d < bd) { bd = d; best = id; } }
    band = best;
    sync();
  });
  track(["colorEditor"], sync);
  const basic = el("div", { class: "dev-ce-basic" }, sw, sh.el, ss.el, sl.el, el("div", { class: "dev-row dev-buttons" }, pickBand));

  // advanced mode (Capture One): free colour selection → masked layer, refined in the Layers tool
  const sel = () => ({ ...RANGE_DEF, ...(dev.get("colorEditorSel") || {}) });
  const rc = rangeControls(sel, (r, commit) => dev.set({ colorEditorSel: r }, commit));
  track(["colorEditorSel"], () => rc.refresh());
  const make = el("button", { class: "btn primary dev-wide-btn" }, "+ " + t("dev.ce.toLayer"));
  make.addEventListener("click", () => {
    if (!dev.current()) return;
    const id = L.add();
    if (!id) return;
    const r = sel();
    L.update(id, { colorRange: { ...r, on: true }, name: t("dev.ce.layerName", { h: Math.round(r.hue) }) }, true);
    L.setActive(id);
    L.showMask(true);
    toast(t("dev.ce.layerMade"), "success", 5000);
  });
  const advanced = el("div", { class: "dev-ce-adv", hidden: true }, rc.el, el("div", { class: "dev-row dev-buttons" }, make),
    el("div", { class: "dev-note muted" }, t("dev.ce.advHint")));
  const mode = segmented({ items: [{ value: "basic", label: t("dev.ce.basic") }, { value: "adv", label: t("dev.ce.advanced") }],
    value: "basic", onChange: (v) => { basic.hidden = v !== "basic"; advanced.hidden = v === "basic"; } });
  body(container, (b) => b.append(mode.el, basic, advanced));
}

// ------------------------------------------------------------------ film simulation
// Capture One style (phase 9): the tool works on the active layer; with the Background active it changes the whole
// photo. "+ Film layer" puts the chosen film on a new full layer, to paint away or mask like any other layer.
function filmTool(container) {
  const grid = el("div", { class: "dev-film-grid" });
  const tiles = new Map();
  let thumbsFor = "";
  const layer = () => { const id = L.active(); return id ? L.list().find((l) => l.id === id) || null : null; };
  const film = () => { const l = layer(); return l ? l.film || { preset: "none", intensity: 100 } : dev.get("filmSim") || {}; };
  const cur = () => film().preset || "none";
  const setFilm = (patch, commit) => {
    const l = layer();
    if (l) L.setFilm(l.id, patch, commit);
    else dev.set({ filmSim: { preset: "none", intensity: 100, ...(dev.get("filmSim") || {}), ...patch } }, commit);
  };
  const choose = (id) => setFilm({ preset: id }, true);
  const tile = (id) => {
    const img = el("img", { class: "dev-film-img", alt: "" });
    const node = el("button", { class: "dev-film", title: t("dev.film." + id), onclick: () => choose(id) },
      img, el("span", { class: "dev-film-name" }, id === "none" ? t("dev.film.none") : t("dev.film." + id)));
    tiles.set(id, { node, img });
    return node;
  };
  grid.appendChild(tile("none"));
  for (const [group, ids] of Object.entries(FILM_GROUPS)) {
    grid.appendChild(el("div", { class: "dev-film-group" }, t("dev.filmGroup." + group)));
    for (const id of ids) grid.appendChild(tile(id));
  }
  const target = el("div", { class: "dev-film-target muted" });
  const addBtn = el("button", { class: "btn", title: t("dev.film.addLayerHint"), onclick: () => {
    const l = layer(), p = cur();
    const preset = p !== "none" ? p : "portrait400";
    // from the Background: the whole-photo film moves to the new layer
    if (!l && p !== "none") dev.set({ filmSim: { ...(dev.get("filmSim") || {}), preset: "none" } }, false);
    if (!L.addFilmLayer(preset) && !l && p !== "none") dev.set({ filmSim: { ...(dev.get("filmSim") || {}), preset: p } }, false);
  } }, t("dev.film.addLayer"));
  const intensity = slider({ label: t("dev.film.intensity"), min: 0, max: 100, step: 1, value: film().intensity ?? 100, defaultValue: 100,
    format: (v) => String(Math.round(v)), onInput: (v) => setFilm({ intensity: v }, false), onChange: (v) => setFilm({ intensity: v }, true) });
  const sync = () => {
    const l = layer();
    target.textContent = t("dev.film.target", { name: l ? l.name : t("dev.film.targetPhoto") });
    target.classList.toggle("on-layer", !!l);
    intensity.set(film().intensity ?? 100);
    for (const [id, tl] of tiles) tl.node.classList.toggle("on", id === cur());
  };
  async function previews() {
    const c = dev.current();
    if (!c || thumbsFor === c.path || !grid.isConnected || grid.offsetParent === null) return;
    thumbsFor = c.path;
    for (const [id, tl] of tiles) {
      if (dev.current() !== c) return;
      tl.img.src = dev.previewWith({ filmSim: { preset: id, intensity: 100 } }, 140) || "";
      await new Promise((r) => setTimeout(r, 0));          // keep the UI responsive
    }
  }
  track(["filmSim", "layers"], sync);
  bus.on("dev:layers", sync);
  bus.on("dev:loaded", () => { thumbsFor = ""; setTimeout(previews, 300); });
  bus.on("tools:tab", () => setTimeout(previews, 100));
  body(container, (b) => b.append(el("div", { class: "dev-film-head" }, target, addBtn), intensity.el, grid));
  sync();
  setTimeout(previews, 300);
}

// ------------------------------------------------------------------ LUT
function lutTool(container) {
  const sel = select({ items: [], value: "", onChange: (v) => {
    const lt = dev.get("lut") || {};
    dev.set({ lut: { intensity: 100, ...lt, name: v } }, true);
  } });
  const reload = async (pick) => {
    try {
      const r = await api("/api/develop/luts");
      const items = [{ value: "", label: t("dev.lut.none") }, ...r.luts.map((n) => ({ value: n, label: n }))];
      const fresh = select({ items, value: pick ?? ((dev.get("lut") || {}).name || ""), onChange: sel.onChangeProxy });
      row.replaceChild(fresh.el, row.lastChild);
      current = fresh;
    } catch (e) { toast(e.message, "error"); }
  };
  let current = sel;
  sel.onChangeProxy = (v) => { const lt = dev.get("lut") || {}; dev.set({ lut: { intensity: 100, ...lt, name: v } }, true); };
  const row = el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.lut.file")), sel.el);
  const importBtn = el("button", { class: "btn", onclick: async () => {
    try {
      const r = await api("/api/dialog/pick-file", { title: t("dev.lut.import"), extensions: [".cube"] });
      if (r.canceled) return;
      const imp = await api("/api/develop/luts/import", { path: r.file });
      await reload(imp.name);
      sel.onChangeProxy(imp.name);
      toast(t("dev.lut.imported", { name: imp.name }), "success");
    } catch (e) { toast(e.message, "error"); }
  } }, t("dev.lut.import"));
  const intensity = bound("lut.intensity", "dev.lut.intensity", { min: 0, max: 100, def: 100 });
  track(["lut"], () => { if (current) current.set((dev.get("lut") || {}).name || ""); });
  body(container, (b) => b.append(row, intensity, importBtn, el("div", { class: "dev-note muted" }, t("dev.lut.note"))));
  reload();
}

// ------------------------------------------------------------------ adjustments: copy / paste / styles
const GROUPS = {
  wb: ["wbMode", "wbKelvin", "wbTintC"],
  exposure: ["exposure", "contrast", "brightness", "saturation", "vibrance", "hdrHighlights", "hdrShadows", "hdrWhites", "hdrBlacks"],
  curves: ["rgbCurve", "lumaCurve", "rCurve", "gCurve", "bCurve"],
  color: ["colorEditor", "colorBalance", "cameraProfile", "bw"],
  look: ["filmSim", "lut", "grain", "vignettePro"],
};
let clipboard = null;

function pick(settings, groups) {
  const out = {};
  for (const g of groups) for (const k of GROUPS[g]) if (settings[k] !== undefined) out[k] = clone(settings[k]);
  return out;
}

function groupDialog(title, okLabel, onOk, withName = false) {
  const saved = getState("dev.copyGroups", null);
  const checks = Object.keys(GROUPS).map((g) => {
    const cb = el("input", { type: "checkbox", checked: saved ? saved.includes(g) : g !== "wb" });
    return { g, cb, row: el("label", { class: "dev-check" }, cb, t("dev.group." + g)) };
  });
  const name = el("input", { class: "input", type: "text", placeholder: t("dev.style.name"), style: { width: "100%" } });
  dialog({
    title, width: 360,
    body: el("div", { class: "dev-groups" }, withName && name, ...checks.map((c) => c.row)),
    buttons: [{ label: t("common.cancel") }, { label: okLabel, primary: true, onClick: () => {
      const groups = checks.filter((c) => c.cb.checked).map((c) => c.g);
      if (!groups.length || (withName && !name.value.trim())) return false;
      onOk(groups, name.value.trim());
      return true;
    } }],
  });
}

async function pasteTo(paths, patch) {
  const current = dev.current();
  let n = 0;
  for (const p of paths) {
    try {
      if (current && p === current.path) dev.set(clone(patch), true);
      else {
        await api("/api/develop/settings", { path: p, settings: patch });
        await dev.rebuildThumb(p);
      }
      n++;
    } catch (e) {
      toast(`${p.split(/[\\/]/).pop()}: ${e.message}`, "warning");
    }
  }
  if (n) toast(t("dev.pasted", { n }), "success");
}

const targets = () => {
  const sel = getSelection();
  const c = dev.current();
  return sel.length ? sel : (c ? [c.path] : []);
};

export function copyAdjustments() {
  const c = dev.current();
  if (!c) return;
  groupDialog(t("dev.copy"), t("dev.copy"), (groups) => {
    setState("dev.copyGroups", groups);
    clipboard = pick(c.settings, groups);
    toast(t("dev.copied"), "success");
  });
}

export function pasteAdjustments() {
  if (!clipboard) { toast(t("dev.nothingCopied"), "info"); return; }
  pasteTo(targets(), clipboard);
}

async function styles() {
  try { return (await api("/api/prefs")).prefs.devStyles || []; } catch (e) { return []; }
}

function adjustmentsTool(container) {
  const stylesBtn = el("button", { class: "btn", onclick: async (e) => {
    const list = await styles();
    const anchor = e.currentTarget;
    openMenu(anchor, [
      ...(list.length ? list.map((s) => ({ label: s.name, onClick: () => pasteTo(targets(), s.settings) })) : [{ label: t("dev.style.none"), disabled: true }]),
      "-",
      { label: t("dev.style.save") + "…", disabled: !dev.current(), onClick: () => groupDialog(t("dev.style.save"), t("common.save"), async (groups, name) => {
        const all = await styles();
        all.push({ id: `s${Date.now().toString(36)}`, name, settings: pick(dev.current().settings, groups) });
        await api("/api/prefs", { updates: { devStyles: all } });
        toast(t("dev.style.saved"), "success");
      }, true) },
      list.length && { label: t("dev.style.delete"), submenu: list.map((s) => ({ label: s.name, onClick: async () => {
        await api("/api/prefs", { updates: { devStyles: (await styles()).filter((x) => x.id !== s.id) } });
      } })) },
    ].filter(Boolean));
  } }, t("dev.styles"));
  body(container, (b) => b.append(
    el("div", { class: "dev-row dev-buttons" },
      el("button", { class: "btn", onclick: copyAdjustments }, t("dev.copy")),
      el("button", { class: "btn", onclick: pasteAdjustments }, t("dev.paste"))),
    el("div", { class: "dev-row dev-buttons" }, stylesBtn,
      el("button", { class: "btn", onclick: () => dev.resetAll() }, t("dev.resetAll")))));
}

export function registerColorTools() {
  registerTool({ id: "dev.adjust", tab: "exposure", title: "dev.adjust", order: 1, render(c) { adjustmentsTool(c); } });
  registerTool({ id: "dev.curve", tab: "exposure", title: "dev.curve", order: 35, render(c) {
    curveTool(c);
    resetAction("dev.curve", ["rgbCurve", "lumaCurve", "rCurve", "gCurve", "bCurve"],
      { rgbCurve: IDENT, lumaCurve: IDENT, rCurve: IDENT, gCurve: IDENT, bCurve: IDENT });
  } });
  registerTool({ id: "dev.cb", tab: "color", title: "dev.cb", order: 20, render(c) {
    const deg = (v) => `${Math.round(v)}°`;
    body(c, (b) => b.append(el("div", { class: "dev-wheels" }, wheel("shadows"), wheel("midtones"), wheel("highlights")),
      // split toning of colour pictures (phase 9, as Lightroom; imported presets use it)
      el("div", { class: "dev-sub muted" }, t("dev.cb.split")),
      bound("splitToning.shHue", "dev.cb.shHue", { min: 0, max: 360, def: 0, format: deg }),
      bound("splitToning.shSat", "dev.cb.shSat", { min: 0, max: 100, def: 0, format: (v) => String(Math.round(v)) }),
      bound("splitToning.hiHue", "dev.cb.hiHue", { min: 0, max: 360, def: 0, format: deg }),
      bound("splitToning.hiSat", "dev.cb.hiSat", { min: 0, max: 100, def: 0, format: (v) => String(Math.round(v)) }),
      bound("splitToning.balance", "dev.cb.balance", { min: -100, max: 100, def: 0 })));
    resetAction("dev.cb", ["colorBalance", "splitToning"], { colorBalance: {}, splitToning: {} });
  } });
  registerTool({ id: "dev.ce", tab: "color", title: "dev.ce", order: 30, render(c) {
    colorEditorTool(c);
    resetAction("dev.ce", ["colorEditor"], { colorEditor: {} });
  } });
  registerTool({ id: "dev.film", tab: "color", title: "dev.film", order: 50, render(c) {
    filmTool(c);
    resetAction("dev.film", ["filmSim"], { filmSim: { preset: "none", intensity: 100 } });
  } });
  registerTool({ id: "dev.lut", tab: "color", title: "dev.lut", order: 60, render(c) {
    lutTool(c);
    resetAction("dev.lut", ["lut"], { lut: { name: "", intensity: 100 } });
  } });
  registerShortcut("shift+mod+c", copyAdjustments, { description: t("dev.copy") });
  registerShortcut("shift+mod+v", pasteAdjustments, { description: t("dev.paste") });
}
