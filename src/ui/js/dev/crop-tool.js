// BagBridge 3 — crop and straighten tools drawn over the viewer (Capture One style), phase 6b.
// Qwen draft (overlay structure), pointer handling rewritten by Claude: see _dev/REVIEW_LOG.md.
// While active the session renders the whole rotated frame (dev.setEditCrop) and the crop rectangle is drawn on it;
// fractions x/y/w/h are relative to that frame, so the rectangle in px is r.x + c.x · r.w, … (r = image rect).
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el } from "/js/ui-kit.js";
import { registerShortcut } from "/js/shortcuts.js";
import { getState } from "/js/state.js";
import * as dev from "/js/dev/session.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { aspectRatio } from "/js/dev/geom.js";
import { setAngle, constrainCrop } from "/js/dev/cropops.js";

const DEF = { x: 0, y: 0, w: 1, h: 1, angle: 0, rot90: 0, aspect: "free" };
const MIN = 0.02;
let mode = null;              // null | "crop" | "straighten"
let layer = null, box = null, sizeLabel = null, svg = null, line = null;
let viewRect = null;
let saved = null;
let drag = null;

const cropNow = () => ({ ...DEF, ...(dev.get("crop") || {}) });
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function build() {
  layer = el("div", { class: "crop-layer" + (mode === "straighten" ? " straighten" : "") });
  if (mode === "crop") {
    box = el("div", { class: "crop-box" });
    for (const f of [1 / 3, 2 / 3]) {
      box.append(el("div", { class: "crop-third crop-v", style: { left: f * 100 + "%" } }),
        el("div", { class: "crop-third crop-h", style: { top: f * 100 + "%" } }));
    }
    for (const h of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) box.append(el("div", { class: "crop-handle", dataset: { h } }));
    sizeLabel = el("div", { class: "crop-size" });
    box.append(sizeLabel);
    layer.append(box,
      el("button", { class: "btn crop-btn crop-cancel", onclick: cancel }, t("crop.cancel")),
      el("button", { class: "btn primary crop-btn crop-apply", onclick: apply }, t("crop.apply")));
    layer.addEventListener("pointerdown", onCropDown);
  } else {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "crop-svg");
    line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.style.display = "none";
    svg.appendChild(line);
    layer.append(svg, el("div", { class: "crop-hint" }, t("crop.straightenHint")));
    showGrid(true, { hold: true });
    layer.addEventListener("pointerdown", onLineDown);
  }
  layer.addEventListener("pointermove", onMove);
  layer.addEventListener("pointerup", onUp);
  layer.addEventListener("pointercancel", onUp);
  layer.addEventListener("dblclick", (e) => { e.stopPropagation(); if (mode === "crop") apply(); });
  viewerRoot().appendChild(layer);
}

function update() {
  if (!box || !viewRect) return;
  const c = cropNow(), r = viewRect, F = dev.frameSize();
  Object.assign(box.style, { left: `${r.x + c.x * r.w}px`, top: `${r.y + c.y * r.h}px`, width: `${c.w * r.w}px`, height: `${c.h * r.h}px` });
  if (F) sizeLabel.textContent = `${Math.round(c.w * F.w)} × ${Math.round(c.h * F.h)} px`;
}

function activate(name) {
  if (mode === name) return;
  if (mode) deactivate(false);
  mode = name;
  saved = cropNow();
  dev.setEditCrop(true);
  build();
  update();
}

function deactivate(restoreView = true) {
  if (!mode) return;
  if (layer) layer.remove();
  if (mode === "straighten") showGrid(false, { hold: false });   // the line tool releases its grid
  layer = box = sizeLabel = svg = line = null;
  drag = null;
  mode = null;
  saved = null;
  if (restoreView) dev.setEditCrop(false);
}

function sync() {
  const tool = getState("cursorTool", "pan");
  if ((tool === "crop" || tool === "straighten") && dev.current()) activate(tool);
  else deactivate();
}

function apply() {
  constrainCrop(true);
  bus.emit("cursor:set", "pan");
}

function cancel() {
  if (saved) dev.set({ crop: saved }, true);
  bus.emit("cursor:set", "pan");
}

// ------------------------------------------------------------------ crop rectangle dragging
/** Pointer → fractions of the frame. */
function frac(e) {
  const lr = layer.getBoundingClientRect(), r = viewRect;
  return { x: (e.clientX - lr.left - r.x) / r.w, y: (e.clientY - lr.top - r.y) / r.h };
}

/** Width/height ratio in FRACTIONS for the crop's aspect preset, or null. */
function fracRatio(c) {
  const F = dev.frameSize();
  const r = F && aspectRatio(c.aspect, F.w, F.h);
  return r ? (r * F.h) / F.w : null;
}

/** Shrink the rect towards the anchor point until it lies inside 0..1. */
function shrinkInside(q, ax, ay) {
  let k = 1;
  if (q.x0 < 0) k = Math.min(k, ax / (ax - q.x0));
  if (q.x1 > 1) k = Math.min(k, (1 - ax) / (q.x1 - ax));
  if (q.y0 < 0) k = Math.min(k, ay / (ay - q.y0));
  if (q.y1 > 1) k = Math.min(k, (1 - ay) / (q.y1 - ay));
  if (k < 1) {
    k = Math.max(0, k);
    q.x0 = ax + (q.x0 - ax) * k; q.x1 = ax + (q.x1 - ax) * k;
    q.y0 = ay + (q.y0 - ay) * k; q.y1 = ay + (q.y1 - ay) * k;
  }
  return q;
}

function onCropDown(e) {
  if (e.button !== 0 || !viewRect || e.target.closest(".crop-btn")) return;
  e.stopPropagation();
  e.preventDefault();
  const handle = e.target.closest(".crop-handle");
  const inBox = !handle && box.contains(e.target);
  const c = cropNow(), p = frac(e);
  drag = { kind: handle ? handle.dataset.h : inBox ? "move" : "new", start: p, c,
    r: { x0: c.x, y0: c.y, x1: c.x + c.w, y1: c.y + c.h } };
  if (drag.kind === "new") { const a = { x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) }; drag.start = a; drag.r = { x0: a.x, y0: a.y, x1: a.x, y1: a.y }; }
  layer.setPointerCapture(e.pointerId);
}

function onMove(e) {
  if (!drag) return;
  e.stopPropagation();
  if (drag.kind === "line") { const lr = layer.getBoundingClientRect(); line.setAttribute("x2", e.clientX - lr.left); line.setAttribute("y2", e.clientY - lr.top); return; }
  const p = frac(e), s = drag.r, c = drag.c;
  const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
  const rn = fracRatio(c);
  let q;
  if (drag.kind === "move") {
    const w = s.x1 - s.x0, h = s.y1 - s.y0;
    const x = clamp(s.x0 + dx, 0, 1 - w), y = clamp(s.y0 + dy, 0, 1 - h);
    q = { x0: x, y0: y, x1: x + w, y1: y + h };
  } else if (drag.kind === "new") {
    const a = drag.start, sx = p.x >= a.x ? 1 : -1, sy = p.y >= a.y ? 1 : -1;
    let w = Math.max(MIN, Math.abs(p.x - a.x)), h = Math.max(MIN, Math.abs(p.y - a.y));
    if (rn) { if (w / h > rn) h = w / rn; else w = h * rn; }
    q = { x0: Math.min(a.x, a.x + sx * w), x1: Math.max(a.x, a.x + sx * w), y0: Math.min(a.y, a.y + sy * h), y1: Math.max(a.y, a.y + sy * h) };
    q = shrinkInside(q, a.x, a.y);
  } else {
    const k = drag.kind;
    q = { ...s };
    if (k.includes("w")) q.x0 = Math.min(s.x0 + dx, s.x1 - MIN);
    if (k.includes("e")) q.x1 = Math.max(s.x1 + dx, s.x0 + MIN);
    if (k.includes("n")) q.y0 = Math.min(s.y0 + dy, s.y1 - MIN);
    if (k.includes("s")) q.y1 = Math.max(s.y1 + dy, s.y0 + MIN);
    // fixed point: the opposite corner, or the middle of the opposite edge
    let ax = k.includes("w") ? s.x1 : k.includes("e") ? s.x0 : (s.x0 + s.x1) / 2;
    let ay = k.includes("n") ? s.y1 : k.includes("s") ? s.y0 : (s.y0 + s.y1) / 2;
    if (rn) {
      let w = q.x1 - q.x0, h = q.y1 - q.y0;
      if (k === "e" || k === "w") h = w / rn;
      else if (k === "n" || k === "s") w = h * rn;
      else if (w / h > rn) h = w / rn; else w = h * rn;
      q.x0 = k.includes("w") ? ax - w : k.includes("e") ? ax : ax - w / 2; q.x1 = q.x0 + w;
      q.y0 = k.includes("n") ? ay - h : k.includes("s") ? ay : ay - h / 2; q.y1 = q.y0 + h;
    }
    q = shrinkInside(q, clamp(ax, 0, 1), clamp(ay, 0, 1));
  }
  dev.set({ crop: { ...c, x: q.x0, y: q.y0, w: Math.max(MIN, q.x1 - q.x0), h: Math.max(MIN, q.y1 - q.y0), auto: false } }, false);
  update();
}

function onUp(e) {
  if (!drag) return;
  e.stopPropagation();
  const kind = drag.kind;
  drag = null;
  try { layer.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  if (kind === "line") return finishLine();
  constrainCrop(true);
  update();
}

// ------------------------------------------------------------------ straighten
function onLineDown(e) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const lr = layer.getBoundingClientRect();
  const x = e.clientX - lr.left, y = e.clientY - lr.top;
  for (const [k, v] of [["x1", x], ["y1", y], ["x2", x], ["y2", y]]) line.setAttribute(k, v);
  line.style.display = "";
  drag = { kind: "line" };
  layer.setPointerCapture(e.pointerId);
}

function finishLine() {
  const g = (k) => parseFloat(line.getAttribute(k));
  const dx = g("x2") - g("x1"), dy = g("y2") - g("y1");
  line.style.display = "none";
  if (Math.hypot(dx, dy) < 10) return;
  let a = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (a > 90) a -= 180;
  if (a < -90) a += 180;
  if (a > 45) a -= 90;
  if (a < -45) a += 90;
  setAngle((cropNow().angle || 0) - a, true);
}

// ------------------------------------------------------------------ alignment grid (Capture One style)
// Shown over the image while the Straighten / perspective sliders move and while a straighten line is drawn.
let grid = null, gridTimer = 0, gridHold = false;
function placeGrid() {
  if (!grid || !viewRect) return;
  const r = viewRect;
  const step = Math.max(24, Math.min(r.w, r.h) / 12);
  Object.assign(grid.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${(r.w / 2) % step}px ${(r.h / 2) % step}px` });
}
export function showGrid(on = true, { hold = null } = {}) {
  clearTimeout(gridTimer);
  if (hold !== null) gridHold = hold;
  if (!on && gridHold) return;
  if (!on) { if (grid) grid.remove(); grid = null; return; }
  if (!grid) { grid = el("div", { class: "straighten-grid" }); viewerRoot().appendChild(grid); }
  placeGrid();
}
/** Grid while a control moves; it goes away a moment after the last change. */
export function flashGrid(ms = 700) {
  showGrid(true);
  gridTimer = setTimeout(() => showGrid(false), ms);
}
/** Attach the grid to a slider element (pointer held → grid, released → fades). */
export function gridWhileDragging(sliderEl) {
  let held = false;
  sliderEl.addEventListener("pointerdown", () => { held = true; showGrid(true); });
  window.addEventListener("pointerup", () => { if (held) { held = false; flashGrid(500); } });
  sliderEl.addEventListener("input", () => { if (held) showGrid(true); else flashGrid(900); });
  sliderEl.addEventListener("wheel", () => flashGrid(900), { passive: true });
}

export function initCropTool() {
  bus.on("cursor", sync);
  bus.on("dev:loaded", sync);
  bus.on("view:changed", (r) => { viewRect = r; update(); placeGrid(); });
  bus.on("dev:settings", () => { if (mode) update(); });
  registerShortcut("enter", () => (mode === "crop" ? apply() : false), { description: t("crop.apply") });
  registerShortcut("escape", () => (mode ? cancel() : false), { description: t("crop.cancel") });
  sync();
}
