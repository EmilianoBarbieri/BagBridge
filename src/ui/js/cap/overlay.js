// BagBridge 3 — reference overlay for tethered shooting (Capture One "Overlay", BagBridge 2.x "Reference Overlay").
// Written by Claude, phase 9. A reference image (a layout, a previous shot, a sketch) is drawn over the viewer, on top
// of the live view or of the last capture, to match perspective and size. It follows the picture shown: it is fitted
// inside the live view frame when live view is on, otherwise inside the displayed photo, then scaled, moved, rotated
// and flipped by the user. An optional grid helps with lines and proportions. Visible only in the Capture space.
// State: "capture.overlay" {path, show, opacity, scale, x, y, rot, flip, blend, grid, cols, rows, color}.
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { api } from "/js/api.js";
import { el, slider, toggle, select, toast, iconButton } from "/js/ui-kit.js";
import { registerTool, setToolActions } from "/js/tools.js";
import { getState, setState } from "/js/state.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { getPrimary, getItem } from "/js/lib/store.js";
import { previewUrl } from "/js/lib/thumbs.js";
import { getSpace } from "/js/layout.js";

const DEF = { path: "", show: true, opacity: 50, scale: 100, x: 0, y: 0, rot: 0, flip: false, blend: "normal",
  grid: false, cols: 3, rows: 3, color: "#ff3b30" };
const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".heic", ".psd", ".raf", ".nef", ".arw", ".cr2", ".cr3", ".dng", ".orf", ".rw2"];
const GRID_COLORS = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff", "#000000"];

let cfg = { ...DEF };
let layer = null, img = null, gridSvg = null;
let localUrl = "";               // a file dropped from the desktop: shown, not saved (no path)
let lastView = null;             // displayed photo rect from the viewer {x, y, w, h}

const save = () => setState("capture.overlay", { ...cfg });

function sourceUrl() {
  if (localUrl) return localUrl;
  if (!cfg.path) return "";
  return previewUrl({ path: cfg.path, mtime: 0, size: 0 });
}

/** Rectangle (in viewer coordinates) of the picture the overlay is aligned to. */
function targetRect(root) {
  const live = root.querySelector(".live-view img");
  if (live && live.naturalWidth) {
    const r = live.getBoundingClientRect(), base = root.getBoundingClientRect();
    const s = Math.min(r.width / live.naturalWidth, r.height / live.naturalHeight);
    const w = live.naturalWidth * s, h = live.naturalHeight * s;
    return { x: r.left - base.left + (r.width - w) / 2, y: r.top - base.top + (r.height - h) / 2, w, h };
  }
  if (lastView && lastView.w > 2) return lastView;
  return { x: 0, y: 0, w: root.clientWidth, h: root.clientHeight };
}

function ensureLayer() {
  const root = viewerRoot();
  if (!root) return null;
  if (!layer || !layer.isConnected) {
    img = el("img", { class: "cap-ov-img", alt: "", draggable: "false" });
    img.addEventListener("load", place);
    gridSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    gridSvg.setAttribute("class", "cap-ov-grid");
    layer = el("div", { class: "cap-ov" }, img, gridSvg);
    root.appendChild(layer);
  }
  return root;
}

function place() {
  const visible = getSpace() === "capture";
  const url = sourceUrl();
  if (!visible || (!url && !cfg.grid) || (!cfg.show && !cfg.grid)) {
    if (layer) layer.hidden = true;
    return;
  }
  const root = ensureLayer();
  if (!root) return;
  layer.hidden = false;
  const R = targetRect(root);
  // the layer covers the target picture; the grid uses it as is, the reference image is fitted inside it
  Object.assign(layer.style, { left: `${R.x}px`, top: `${R.y}px`, width: `${R.w}px`, height: `${R.h}px` });
  if (url && cfg.show) {
    if (img.dataset.src !== url) { img.dataset.src = url; img.src = url; }
    img.hidden = false;
    const nw = img.naturalWidth || R.w, nh = img.naturalHeight || R.h;
    const fit = Math.min(R.w / nw, R.h / nh);
    const w = nw * fit, h = nh * fit;
    Object.assign(img.style, {
      width: `${w}px`, height: `${h}px`, left: `${(R.w - w) / 2}px`, top: `${(R.h - h) / 2}px`,
      opacity: String(cfg.opacity / 100), mixBlendMode: cfg.blend,
      transform: `translate(${cfg.x / 100 * R.w}px, ${cfg.y / 100 * R.h}px) rotate(${cfg.rot}deg) scale(${(cfg.flip ? -1 : 1) * cfg.scale / 100}, ${cfg.scale / 100})`,
    });
  } else {
    img.hidden = true;
  }
  drawGrid(R);
}

function drawGrid(R) {
  gridSvg.replaceChildren();
  gridSvg.style.display = cfg.grid ? "block" : "none";
  if (!cfg.grid) return;
  gridSvg.setAttribute("viewBox", `0 0 ${R.w} ${R.h}`);
  const line = (x1, y1, x2, y2) => {
    const l = document.createElementNS("http://www.w3.org/2000/svg", "line");
    for (const [k, v] of Object.entries({ x1, y1, x2, y2, stroke: cfg.color, "stroke-width": 1, "vector-effect": "non-scaling-stroke" })) l.setAttribute(k, v);
    gridSvg.appendChild(l);
  };
  for (let i = 1; i < cfg.cols; i++) line(R.w * i / cfg.cols, 0, R.w * i / cfg.cols, R.h);
  for (let i = 1; i < cfg.rows; i++) line(0, R.h * i / cfg.rows, R.w, R.h * i / cfg.rows);
}

function setSource(path) {
  if (localUrl) { URL.revokeObjectURL(localUrl); localUrl = ""; }
  cfg.path = path || "";
  cfg.show = true;
  save();
  place();
  bus.emit("capture:overlay");
}

// ------------------------------------------------------------------ tool
function overlayTool(c) {
  const name = el("div", { class: "cap-ov-name muted" });
  const drop = el("div", { class: "cap-ov-drop" }, t("cap.ov.drop"));
  const useSel = el("button", { class: "btn" }, t("cap.ov.useSelected"));
  const choose = el("button", { class: "btn" }, t("cap.choose"));
  useSel.addEventListener("click", () => {
    const p = getPrimary();
    const item = p && getItem(p);
    if (!item || item.isDir) { toast(t("cap.ov.selectFirst"), "info"); return; }
    setSource(item.path);
  });
  choose.addEventListener("click", async () => {
    try {
      const r = await api("/api/dialog/pick-file", { title: t("cap.ov.chooseTitle"), extensions: [] });
      if (!r.canceled && r.file) {
        if (!IMAGE_EXT.some((e) => r.file.toLowerCase().endsWith(e))) { toast(t("cap.ov.notImage"), "warning"); return; }
        setSource(r.file);
      }
    } catch (e) {
      toast(e.message, "error");
    }
  });
  // a file dragged from the Finder / Explorer: shown for this session (the browser gives no path to save)
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f || !/^image\//.test(f.type)) { toast(t("cap.ov.notImage"), "warning"); return; }
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = URL.createObjectURL(f);
    cfg.path = "";
    cfg.show = true;
    save();
    name.textContent = f.name;
    place();
  });

  const show = toggle({ label: t("cap.ov.show"), value: cfg.show, onChange: (v) => { cfg.show = v; save(); place(); } });
  const mk = (key, label, min, max, step, unit) => slider({ label: t(label), min, max, step, value: cfg[key], defaultValue: DEF[key],
    format: (v) => (step < 1 ? v.toFixed(1) : String(Math.round(v))) + unit,
    onInput: (v) => { cfg[key] = v; place(); }, onChange: (v) => { cfg[key] = v; save(); place(); } });
  const opacity = mk("opacity", "cap.ov.opacity", 0, 100, 1, "%");
  const scale = mk("scale", "cap.ov.scale", 10, 400, 1, "%");
  const hx = mk("x", "cap.ov.x", -100, 100, 0.5, "%");
  const vy = mk("y", "cap.ov.y", -100, 100, 0.5, "%");
  const rot = mk("rot", "cap.ov.rot", -180, 180, 0.1, "°");
  const flip = toggle({ label: t("cap.ov.flip"), value: cfg.flip, onChange: (v) => { cfg.flip = v; save(); place(); } });
  const blend = select({ items: ["normal", "difference", "multiply", "screen"].map((v) => ({ value: v, label: t("cap.ov.blend." + v) })),
    value: cfg.blend, onChange: (v) => { cfg.blend = v; save(); place(); } });
  const grid = toggle({ label: t("cap.ov.grid"), value: cfg.grid, onChange: (v) => { cfg.grid = v; save(); place(); } });
  const cols = mk("cols", "cap.ov.cols", 2, 12, 1, "");
  const rows = mk("rows", "cap.ov.rows", 2, 12, 1, "");
  const colors = el("div", { class: "cap-ov-colors" }, ...GRID_COLORS.map((col) => {
    const b = el("button", { type: "button", class: "cap-ov-color", style: { background: col }, "aria-label": col });
    b.addEventListener("click", () => { cfg.color = col; save(); place(); refresh(); });
    return b;
  }));
  const row = (label, ctl) => el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t(label)), ctl);
  c.append(drop, el("div", { class: "dev-row dev-buttons" }, useSel, choose), name, show.el, opacity.el, scale.el, hx.el, vy.el,
    rot.el, flip.el, row("cap.ov.blend", blend.el), el("div", { class: "cap-ov-sep" }), grid.el, cols.el, rows.el, row("cap.ov.color", colors));
  setToolActions("cap.overlay", [
    iconButton({ icon: "refresh", title: t("cap.ov.reset"), onClick: () => {
      Object.assign(cfg, { opacity: DEF.opacity, scale: 100, x: 0, y: 0, rot: 0, flip: false, blend: "normal" });
      save(); refresh(); place();
    } }),
    iconButton({ icon: "trash", title: t("cap.ov.clear"), onClick: () => setSource("") }),
  ]);
  function refresh() {
    show.set(cfg.show); flip.set(cfg.flip); grid.set(cfg.grid); blend.set(cfg.blend);
    for (const [s, k] of [[opacity, "opacity"], [scale, "scale"], [hx, "x"], [vy, "y"], [rot, "rot"], [cols, "cols"], [rows, "rows"]]) s.set(cfg[k]);
    name.textContent = localUrl ? name.textContent : (cfg.path ? cfg.path.replace(/.*[/\\]/, "") : t("cap.ov.none"));
    colors.querySelectorAll(".cap-ov-color").forEach((b) => b.classList.toggle("active", b.getAttribute("aria-label") === cfg.color));
  }
  bus.on("capture:overlay", refresh);
  refresh();
}

export function registerOverlayTool() {
  cfg = { ...DEF, ...(getState("capture.overlay", {}) || {}) };
  registerTool({ id: "cap.overlay", tab: "capture", title: "cap.ov.title", order: 50, render: overlayTool });
  bus.on("view:changed", (r) => { lastView = r; place(); });
  bus.on("space", () => place());
  bus.on("layout", () => requestAnimationFrame(place));
  bus.on("tether:state", () => setTimeout(place, 60));
  // live view frames: keep the overlay on the frame once its size is known (cheap: only the first frames matter)
  let n = 0;
  document.addEventListener("load", (e) => {
    if (e.target && e.target.closest && e.target.closest(".live-view") && n++ < 5) place();
  }, true);
  window.addEventListener("resize", () => requestAnimationFrame(place));
}
