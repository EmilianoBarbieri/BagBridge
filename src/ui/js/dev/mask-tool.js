// BagBridge 3 — mask tools in the viewer (phase 6c, written by Claude): brush / erase, linear and radial gradients,
// object selection (SAM click). Active when the toolbar cursor is "brush" and a photo is developed; painting on the
// background creates a layer first (like Capture One). Pointer → output px (view rect) → source px (geom.outToSrc),
// so masks stay attached to the image whatever the crop, straightening or keystone.
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, toast } from "/js/ui-kit.js";
import { getState } from "/js/state.js";
import * as dev from "/js/dev/session.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { outToSrc } from "/js/dev/geom.js";
import { srcToOut } from "/js/dev/upright.js";
import * as L from "/js/dev/layers.js";

const SVG = "http://www.w3.org/2000/svg";
let layer = null, cursor = null, inner = null, svg = null;
let viewRect = null;
let drag = null;
let on = false;

function geo() { return dev.geometryNow({ editCrop: false }); }

/** CSS px in the viewer → source px (and normalised). */
function toSrc(G, x, y) {
  const r = viewRect;
  const [sx, sy] = outToSrc(G, ((x - r.x) / r.w) * G.outW, ((y - r.y) / r.h) * G.outH);
  return { sx, sy, u: sx / G.W, v: sy / G.H };
}

function local(e) {
  const b = layer.getBoundingClientRect();
  return { x: e.clientX - b.left, y: e.clientY - b.top };
}

function build() {
  layer = el("div", { class: "mask-layer" });
  cursor = el("div", { class: "mask-cursor", hidden: true }, inner = el("div", { class: "mask-cursor-inner" }));
  svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "mask-svg");
  layer.append(svg, cursor);
  layer.addEventListener("pointerdown", onDown);
  layer.addEventListener("pointermove", onMove);
  layer.addEventListener("pointerup", onUp);
  layer.addEventListener("pointercancel", onUp);
  layer.addEventListener("pointerleave", () => { cursor.hidden = true; });
  layer.addEventListener("dblclick", (e) => { if (L.maskTool() === "pen" && pen) { e.preventDefault(); e.stopPropagation(); if (pen.pts.length > 3) pen.pts.pop(); closePen(); } });
  // Shift + wheel: brush size (Ctrl/Cmd/Alt + wheel and the trackpad pinch zoom the viewer, phase 9)
  layer.addEventListener("wheel", (e) => { if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return; e.preventDefault(); e.stopPropagation();
    const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    L.setBrush({ size: Math.max(2, Math.min(600, L.brush().size * Math.exp(-d * 0.002))) }); }, { passive: false });
  viewerRoot().appendChild(layer);
  style();
}

function style() {
  if (!layer) return;
  const tool = L.maskTool();
  layer.className = "mask-layer" + (tool === "linear" || tool === "radial" || tool === "pen" ? " gradient" : tool === "object" ? " object" : "");
  if (tool !== "pen" && pen) { pen = null; svg.replaceChildren(); }
  drawGrads();
  const b = L.brush();
  Object.assign(cursor.style, { width: `${b.size}px`, height: `${b.size}px` });
  const h = Math.max(0.05, b.hardness / 100);
  Object.assign(inner.style, { width: `${h * 100}%`, height: `${h * 100}%` });
}

function sync() {
  const want = getState("cursorTool", "pan") === "brush" && !!dev.current();
  if (want && !on) { on = true; build(); }
  else if (!want && on) { on = false; layer.remove(); layer = cursor = inner = svg = null; drag = null; }
  else style();
}

function line(x1, y1, x2, y2, dash) {
  const l = document.createElementNS(SVG, "line");
  for (const [k, v] of Object.entries({ x1, y1, x2, y2 })) l.setAttribute(k, v);
  if (dash) l.setAttribute("class", "dash");
  svg.appendChild(l);
}

function dot(x, y) {
  const c = document.createElementNS(SVG, "circle");
  c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", 4);
  svg.appendChild(c);
}

// ------------------------------------------------------------------ pointer
function onDown(e) {
  if (e.button !== 0 || !viewRect) return;
  e.preventDefault();
  e.stopPropagation();
  let id = L.active();
  if (!id) { id = L.add(); if (!id) return; }
  const p = local(e), G = geo(), tool = L.maskTool();
  if (tool === "pen") { penDown(e, id, p); return; }
  if (tool === "object") {
    const s = toSrc(G, p.x, p.y);
    if (s.u < 0 || s.v < 0 || s.u > 1 || s.v > 1) return;
    layer.classList.add("busy");
    L.objectAt(id, s.u, s.v, !e.altKey).catch((err) => toast(err.message, "error")).finally(() => layer && layer.classList.remove("busy"));
    return;
  }
  try { layer.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  if (tool === "linear" || tool === "radial") {
    const h = hitHandle(p);
    if (h) {
      L.selectGradient(h.gi);
      const s = toSrc(G, p.x, p.y);
      drag = { kind: "edit", id, G, part: h.part, index: h.gi, g0: { ...L.gradients(id)[h.gi] }, s0: s };
      return;
    }
    drag = { kind: tool, id, G, p0: p, index: -1 };
    return;
  }
  const erase = tool === "erase" || e.altKey;
  drag = { kind: "brush", id, G, last: p, erase };
  L.beginStroke(id);
  stamp(drag, p);
}

/** Brush dab at a viewer point: the radius follows the zoom (screen px → source px). */
function stamp(d, p) {
  const s = toSrc(d.G, p.x, p.y);
  const rOut = (L.brush().size / 2) * (d.G.outW / viewRect.w);
  L.dab(d.id, s.sx, s.sy, rOut / d.G.zoom, d.erase);
}

function onMove(e) {
  if (!layer) return;
  const p = local(e);
  if (L.maskTool() === "brush" || L.maskTool() === "erase") {
    cursor.hidden = false;
    Object.assign(cursor.style, { left: `${p.x}px`, top: `${p.y}px` });
  }
  if (L.maskTool() === "pen") { penMove(e, p); return; }
  if (!drag) {
    if (L.maskTool() === "linear" || L.maskTool() === "radial") {
      const h = hitHandle(p);
      layer.style.cursor = h ? (h.part === "c" || h.part === "mid" ? "move" : h.part === "fring" || h.part === "ring" ? "nwse-resize" : "grab") : "";
    }
    return;
  }
  e.stopPropagation();
  if (drag.kind === "edit") { editMove(e, p); return; }
  if (drag.kind === "brush") {
    const dx = p.x - drag.last.x, dy = p.y - drag.last.y, dist = Math.hypot(dx, dy);
    const step = Math.max(1, L.brush().size * 0.15);
    if (dist < step) return;
    const n = Math.floor(dist / step);
    for (let i = 1; i <= n; i++) stamp(drag, { x: drag.last.x + (dx * i) / n, y: drag.last.y + (dy * i) / n });
    drag.last = p;
    return;
  }
  // gradients: live preview of the layer and of the handles
  const G = drag.G, p0 = drag.p0;
  svg.replaceChildren();
  let g;
  if (drag.kind === "linear") {
    const a = toSrc(G, p0.x, p0.y), b = toSrc(G, p.x, p.y);
    g = { type: "linear", x0: a.u, y0: a.v, x1: b.u, y1: b.v };
    const nx = -(p.y - p0.y), ny = p.x - p0.x, k = 2000 / Math.max(1, Math.hypot(nx, ny));
    line(p0.x - nx * k, p0.y - ny * k, p0.x + nx * k, p0.y + ny * k, false);
    line(p.x - nx * k, p.y - ny * k, p.x + nx * k, p.y + ny * k, true);
    line(p0.x, p0.y, p.x, p.y, true);
    dot(p0.x, p0.y); dot(p.x, p.y);
  } else {
    const rx = Math.max(4, Math.abs(p.x - p0.x)), ry = Math.max(4, e.shiftKey ? rx : Math.abs(p.y - p0.y));
    const c = toSrc(G, p0.x, p0.y), ex = toSrc(G, p0.x + rx, p0.y), ey = toSrc(G, p0.x, p0.y + ry);
    const ax = Math.hypot(ex.sx - c.sx, ex.sy - c.sy), ay = Math.hypot(ey.sx - c.sx, ey.sy - c.sy);
    g = { type: "radial", cx: c.u, cy: c.v, rx: ax / G.W, ry: ay / G.H, angle: Math.atan2(ex.sy - c.sy, ex.sx - c.sx), feather: 0.5 };
    const el2 = document.createElementNS(SVG, "ellipse");
    for (const [k, v] of Object.entries({ cx: p0.x, cy: p0.y, rx, ry })) el2.setAttribute(k, v);
    svg.appendChild(el2);
    dot(p0.x, p0.y);
  }
  drag.g = g;
  drag.index = L.setGradient(drag.id, drag.index, g, false);
}

// ------------------------------------------------------------------ parametric gradients (Capture One style)
// The gradients of the active layer keep their handles in the viewer while a gradient tool is chosen: linear =
// start (full effect), end (no effect) and the middle line to move it; radial = centre, the two radii (the first one
// also rotates the ellipse, Shift keeps a circle) and the feather (inner dashed ellipse). Drawn in source px mapped to
// the view, so crop, straightening, keystone and lens correction are followed.
const HIT = 9;

function toView(G, sx, sy) {
  const [ox, oy] = srcToOut(G, sx, sy);
  return { x: viewRect.x + (ox / G.outW) * viewRect.w, y: viewRect.y + (oy / G.outH) * viewRect.h };
}

/** Handles of the gradients of the active layer in viewer px: [{gi, part, x, y}] plus the drawing of each one. */
function gradShapes() {
  const id = L.active(), G = geo();
  if (!id || !G || !viewRect) return [];
  const W = G.W, H = G.H, out = [];
  L.gradients(id).forEach((g, gi) => {
    if (g.type === "radial") {
      const cx = g.cx * W, cy = g.cy * H, rx = Math.max(1, g.rx * W), ry = Math.max(1, g.ry * H);
      const a = Number(g.angle) || 0, ca = Math.cos(a), sa = Math.sin(a), f = Math.min(1, Math.max(0.01, Number(g.feather ?? 0.5)));
      const ring = (k) => { const pts = []; for (let i = 0; i <= 72; i++) { const t = (i / 72) * Math.PI * 2, x = Math.cos(t) * rx * k, y = Math.sin(t) * ry * k;
        pts.push(toView(G, cx + ca * x - sa * y, cy + sa * x + ca * y)); } return pts; };
      out.push({ gi, type: "radial", rings: [ring(1), ring(1 - f)], handles: [
        { part: "c", ...toView(G, cx, cy) },
        { part: "rx", ...toView(G, cx + ca * rx, cy + sa * rx) },
        { part: "ry", ...toView(G, cx - sa * ry, cy + ca * ry) },
        { part: "f", ...toView(G, cx - ca * rx * (1 - f), cy - sa * rx * (1 - f)) }] });
    } else {
      const x0 = g.x0 * W, y0 = g.y0 * H, x1 = g.x1 * W, y1 = g.y1 * H;
      const dx = x1 - x0, dy = y1 - y0, len = Math.max(1e-6, Math.hypot(dx, dy)), nx = -dy / len, ny = dx / len;
      const L2 = Math.hypot(W, H) * 1.2;
      const lineAt = (px, py) => { const pts = []; for (let i = -24; i <= 24; i++) { const k = (i / 24) * L2; pts.push(toView(G, px + nx * k, py + ny * k)); } return pts; };
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      out.push({ gi, type: "linear", lines: [lineAt(x0, y0), lineAt(mx, my), lineAt(x1, y1)], handles: [
        { part: "p0", ...toView(G, x0, y0) }, { part: "mid", ...toView(G, mx, my) }, { part: "p1", ...toView(G, x1, y1) }] });
    }
  });
  return out;
}

function hitHandle(p) {
  if (!viewRect) return null;
  const shapes = gradShapes(), sel = L.selectedGradient();
  // the selected gradient first, then the others from the top
  const order = shapes.slice().sort((a, b) => (b.gi === sel) - (a.gi === sel) || b.gi - a.gi);
  for (const sh of order) for (const h of sh.handles) if (Math.hypot(h.x - p.x, h.y - p.y) <= HIT) return { gi: sh.gi, part: h.part };
  // the middle line of a linear gradient moves it too; the rings of a radial: inner (dashed) = feather, outer = size
  for (const sh of order) {
    const near = (pts) => { for (let i = 1; i < pts.length; i++) if (segDist(p, pts[i - 1], pts[i]) <= 6) return true; return false; };
    if (sh.type === "linear") { if (near(sh.lines[1])) return { gi: sh.gi, part: "mid" }; continue; }
    if (near(sh.rings[1])) return { gi: sh.gi, part: "fring" };
    if (near(sh.rings[0])) return { gi: sh.gi, part: "ring" };
  }
  return null;
}

function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function poly(pts, cls) {
  const e2 = document.createElementNS(SVG, "polyline");
  e2.setAttribute("points", pts.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" "));
  if (cls) e2.setAttribute("class", cls);
  svg.appendChild(e2);
}

function drawGrads() {
  if (!svg || pen || (drag && drag.kind !== "edit")) return;
  svg.replaceChildren();
  const tool = L.maskTool();
  if (tool !== "linear" && tool !== "radial") return;
  const sel = L.selectedGradient();
  for (const sh of gradShapes()) {
    const on = sh.gi === sel, k = on ? " sel" : "";
    if (sh.type === "radial") { poly(sh.rings[0], "grad" + k); poly(sh.rings[1], "grad dash" + k); }
    else { poly(sh.lines[0], "grad" + k); poly(sh.lines[1], "grad mid" + k); poly(sh.lines[2], "grad dash" + k); }
    for (const h of sh.handles) {
      const c = document.createElementNS(SVG, "circle");
      c.setAttribute("cx", h.x); c.setAttribute("cy", h.y); c.setAttribute("r", on ? 5 : 4);
      c.setAttribute("class", "gh gh-" + h.part + k);
      svg.appendChild(c);
    }
  }
}

/** Drag of a handle: new parameters from the pointer in source px (Shift: circle / keep the direction). */
function editMove(e, p) {
  const d = drag, G = d.G, W = G.W, H = G.H, g0 = d.g0, s = toSrc(G, p.x, p.y);
  let g = { ...g0 };
  if (g0.type === "radial") {
    const cx = g0.cx * W, cy = g0.cy * H, vx = s.sx - cx, vy = s.sy - cy;
    const a = Number(g0.angle) || 0, ca = Math.cos(a), sa = Math.sin(a);
    // the inner (full effect) ellipse is independent from the outer one, as in Capture One: moving the outer edge
    // keeps the inner ellipse where it is (Alt: the inner one follows); the inner one is dragged on its own
    const f0 = Math.min(1, Math.max(0.01, Number(g0.feather ?? 0.5)));
    const keepInner = (scale) => { if (!e.altKey) g.feather = Math.min(1, Math.max(0.01, 1 - (1 - f0) / Math.max(1e-3, scale))); };
    const tNorm = () => Math.hypot((ca * vx + sa * vy) / Math.max(1, g0.rx * W), (-sa * vx + ca * vy) / Math.max(1, g0.ry * H));
    if (d.part === "c") { g.cx = g0.cx + (s.u - d.s0.u); g.cy = g0.cy + (s.v - d.s0.v); }
    else if (d.part === "rx") {
      const r = Math.max(2, Math.hypot(vx, vy));
      g.angle = Math.atan2(vy, vx); g.rx = r / W;
      if (e.shiftKey) g.ry = r / H;
      keepInner(r / Math.max(1, g0.rx * W));
    } else if (d.part === "ry") {
      const r = Math.max(2, Math.abs(-sa * vx + ca * vy));
      g.ry = r / H;
      if (e.shiftKey) g.rx = r / W;
      keepInner(r / Math.max(1, g0.ry * H));
    } else if (d.part === "ring") {
      const t0 = Math.max(0.05, d.t0 ?? (d.t0 = Math.hypot((ca * (d.s0.sx - cx) + sa * (d.s0.sy - cy)) / Math.max(1, g0.rx * W),
        (-sa * (d.s0.sx - cx) + ca * (d.s0.sy - cy)) / Math.max(1, g0.ry * H))));
      const k = Math.max(0.05, tNorm() / t0);
      g.rx = g0.rx * k; g.ry = g0.ry * k;
      keepInner(k);
    } else if (d.part === "f" || d.part === "fring") {
      g.feather = Math.min(0.99, Math.max(0.01, 1 - Math.min(1, tNorm())));
    }
  } else if (d.part === "mid") {
    const du = s.u - d.s0.u, dv = s.v - d.s0.v;
    g.x0 = g0.x0 + du; g.y0 = g0.y0 + dv; g.x1 = g0.x1 + du; g.y1 = g0.y1 + dv;
  } else {
    const k = d.part === "p0" ? "0" : "1";
    let u = s.u, v = s.v;
    if (e.shiftKey) {             // Shift: slide along the current direction (changes only the feather width)
      const dx = (g0.x1 - g0.x0) * W, dy = (g0.y1 - g0.y0) * H, l2 = Math.max(1e-6, dx * dx + dy * dy);
      const ox = g0["x" + k] * W, oy = g0["y" + k] * H, t = ((s.sx - ox) * dx + (s.sy - oy) * dy) / l2;
      u = (ox + dx * t) / W; v = (oy + dy * t) / H;
    }
    g["x" + k] = u; g["y" + k] = v;
  }
  d.g = g;
  L.setGradient(d.id, d.index, g, false);
  drawGrads();
}

function gradKey(e) {
  if (!on || drag || (L.maskTool() !== "linear" && L.maskTool() !== "radial")) return;
  if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const id = L.active(), i = L.selectedGradient();
  if (!id || i < 0) return;
  if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); e.stopPropagation(); L.removeGradient(id, i); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); L.selectGradient(-1); }
}

function onUp(e) {
  if (L.maskTool() === "pen") { penUp(e); return; }
  if (!drag) return;
  e.stopPropagation();
  const d = drag;
  drag = null;
  try { layer.releasePointerCapture(e.pointerId); } catch { /* released */ }
  if (d.kind === "brush") { L.endStroke(d.id); return; }
  svg.replaceChildren();
  if (d.kind === "edit") { if (d.g) L.setGradient(d.id, d.index, d.g, true); drawGrads(); return; }
  if (d.g) { const i = L.setGradient(d.id, d.index, d.g, true); L.selectGradient(i); }
  drawGrads();
}


// ------------------------------------------------------------------ pen (Bézier paths → mask), phase 9
// Points are kept in OUTPUT px (stable while zooming / panning) and converted to source px point by point when the
// path is closed; each segment is a cubic Bézier p_i → p_i+1 with control points p_i + out_i and p_i+1 − in_i+1.
let pen = null;                 // {id, pts: [{x, y, ix, iy, ox, oy}], hover: {x, y} | null, dragging}

const outPt = (p) => ({ x: ((p.x - viewRect.x) / viewRect.w) * geo().outW, y: ((p.y - viewRect.y) / viewRect.h) * geo().outH });
const viewPt = (q) => ({ x: viewRect.x + (q.x / geo().outW) * viewRect.w, y: viewRect.y + (q.y / geo().outH) * viewRect.h });

function penDown(e, id, p) {
  if (!pen || pen.id !== id) pen = { id, pts: [], hover: null, dragging: false };
  const q = outPt(p);
  if (pen.pts.length >= 3) {
    const f = viewPt(pen.pts[0]);
    if (Math.hypot(f.x - p.x, f.y - p.y) <= 9) { closePen(); return; }
  }
  pen.pts.push({ x: q.x, y: q.y, ix: 0, iy: 0, ox: 0, oy: 0 });
  pen.dragging = true;
  try { layer.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  drawPen();
}

function penMove(e, p) {
  if (!pen) return;
  e.stopPropagation();
  const q = outPt(p);
  if (pen.dragging) {
    const last = pen.pts[pen.pts.length - 1];
    last.ox = q.x - last.x; last.oy = q.y - last.y;
    if (!e.altKey) { last.ix = last.ox; last.iy = last.oy; }   // Alt: break the symmetry (cusp)
  }
  pen.hover = q;
  drawPen();
}

function penUp(e) {
  if (!pen) return;
  e.stopPropagation();
  pen.dragging = false;
  try { layer.releasePointerCapture(e.pointerId); } catch { /* released */ }
}

function penKey(e) {
  if (!pen || !on || L.maskTool() !== "pen") return;
  if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); closePen(); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); pen = null; svg.replaceChildren(); }
  else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); e.stopPropagation(); pen.pts.pop(); if (!pen.pts.length) pen = null; drawPen(); }
}

function segD(a, b) {
  const A = viewPt(a), B = viewPt(b), c1 = viewPt({ x: a.x + a.ox, y: a.y + a.oy }), c2 = viewPt({ x: b.x - b.ix, y: b.y - b.iy });
  return ` C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${B.x} ${B.y}`;
}

function drawPen() {
  if (!svg) return;
  svg.replaceChildren();
  if (!pen || !pen.pts.length || !viewRect) return;
  const P = pen.pts, s0 = viewPt(P[0]);
  let d = `M ${s0.x} ${s0.y}`;
  for (let i = 1; i < P.length; i++) d += segD(P[i - 1], P[i]);
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  path.setAttribute("class", "pen-path");
  svg.appendChild(path);
  if (pen.hover && !pen.dragging) {                 // rubber band to the pointer
    const h = viewPt(pen.hover), l = viewPt(P[P.length - 1]);
    line(l.x, l.y, h.x, h.y, true);
  }
  P.forEach((q, i) => {
    const v = viewPt(q);
    if (q.ox || q.oy) {
      const o = viewPt({ x: q.x + q.ox, y: q.y + q.oy }), n = viewPt({ x: q.x - q.ix, y: q.y - q.iy });
      line(n.x, n.y, o.x, o.y, true);
    }
    dot(v.x, v.y);
    if (i === 0 && P.length >= 3) svg.lastChild.setAttribute("class", "pen-first");
  });
}

/** Close the path: sample it densely in output px, map every sample to source px, fill it into an N² mask. */
function closePen() {
  if (!pen || pen.pts.length < 3) { toast(t("lay.pen.few"), "info"); return; }
  const G = geo(), P = pen.pts, id = pen.id, samples = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    const c1 = { x: a.x + a.ox, y: a.y + a.oy }, c2 = { x: b.x - b.ix, y: b.y - b.iy };
    const curved = a.ox || a.oy || b.ix || b.iy;
    const n = curved ? 24 : 2;
    for (let k = 0; k < n; k++) {
      const u = k / n, m = 1 - u;
      const x = m * m * m * a.x + 3 * m * m * u * c1.x + 3 * m * u * u * c2.x + u * u * u * b.x;
      const y = m * m * m * a.y + 3 * m * m * u * c1.y + 3 * m * u * u * c2.y + u * u * u * b.y;
      if (curved || k === 0) samples.push(outToSrc(G, x, y));
      else { // straight edges: a few points, so lens / keystone curvature is followed
        for (let j = 1; j < 8; j++) { const w = j / 8; samples.push(outToSrc(G, a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w)); }
        break;
      }
    }
  }
  const N = L.MASK_N, c = document.createElement("canvas");
  c.width = N; c.height = N;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, N, N);
  const feather = Math.max(0, Number(L.brush().penFeather) || 0) * (N / G.W);
  if (feather > 0.3) ctx.filter = `blur(${feather.toFixed(2)}px)`;
  ctx.beginPath();
  samples.forEach(([sx, sy], k) => { const x = (sx / G.W) * N, y = (sy / G.H) * N; if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  ctx.closePath();
  ctx.fillStyle = "#fff";
  ctx.fill();
  const px = ctx.getImageData(0, 0, N, N).data, out = new Uint8Array(N * N);
  for (let k = 0, j = 0; k < out.length; k++, j += 4) out[k] = px[j];
  L.applyShape(id, out, L.combine());
  pen = null;
  svg.replaceChildren();
}

export function initMaskTool() {
  bus.on("cursor", sync);
  bus.on("dev:loaded", sync);
  bus.on("dev:layers", () => {
    // choosing a mask tool in the Layers panel switches the viewer cursor to the brush
    if (on) style();
  });
  bus.on("dev:brush", style);
  bus.on("view:changed", (r) => { viewRect = r; if (pen) drawPen(); else drawGrads(); });
  bus.on("dev:settings", () => { if (on) drawGrads(); });
  bus.on("dev:loaded", () => { pen = null; });
  document.addEventListener("keydown", penKey, true);
  document.addEventListener("keydown", gradKey, true);
  sync();
}

export function useMaskCursor() {
  if (getState("cursorTool", "pan") !== "brush") bus.emit("cursor:set", "brush");
  else if (!dev.current()) toast(t("dev.noImage"), "info");
}
