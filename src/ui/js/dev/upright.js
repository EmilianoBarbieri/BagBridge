// BagBridge 3 — guided perspective (phase 9, Claude), like Camera Raw "Guided Upright" / Capture One keystone lines:
// the user draws up to 2 vertical and 2 horizontal guides on edges that should be straight; the keystone
// (geometry.vertical / horizontal) and the rotation (geometry.rotate) are solved so that they become exactly
// vertical / horizontal. Guides are stored in source-normalised coordinates (geometry.guides) so they follow every
// other geometry change. Rules: 1 guide → rotation only; 2 guides of one kind → that keystone + rotation;
// vertical and horizontal guides → both keystones + rotation.
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, toast } from "/js/ui-kit.js";
import * as dev from "/js/dev/session.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { geometry, outToSrc } from "/js/dev/geom.js";

registerStrings("it", {
  "up.auto": "Raddrizzamento automatico", "up.manual": "Con le guide", "up.auto.off": "Spento", "up.auto.auto": "Auto",
  "up.auto.level": "Livella", "up.auto.vertical": "Verticale", "up.auto.full": "Completo",
  "up.auto.offHint": "Toglie prospettiva e rotazione", "up.auto.autoHint": "Raddrizza orizzonte e verticali con una correzione moderata e naturale",
  "up.auto.levelHint": "Solo rotazione: orizzonte e linee verticali dritte", "up.auto.verticalHint": "Verticali parallele (edifici) e rotazione",
  "up.auto.fullHint": "Verticali e orizzontali parallele e rotazione (facciate frontali)",
  "up.auto.none": "Nessuna linea dritta affidabile nella foto: traccia tu una linea da raddrizzare (strumento Raddrizza, tasto R)",
  "up.auto.onlyLevel": "Nessuna verticale affidabile: corretta solo la rotazione", "up.auto.done": "Verticale {v} · orizzontale {h} · rotazione {r}°",
  "up.hint": "Trascina lungo un bordo che deve essere verticale o orizzontale (fino a 2 + 2). Trascina un'estremità per spostarla, Alt+clic su una guida per toglierla. Invio o Esc per finire.",
  "up.done": "Fine", "up.max": "Al massimo 2 guide verticali e 2 orizzontali: sostituita la più vecchia",
});
registerStrings("en", {
  "up.auto": "Automatic upright", "up.manual": "With guides", "up.auto.off": "Off", "up.auto.auto": "Auto",
  "up.auto.level": "Level", "up.auto.vertical": "Vertical", "up.auto.full": "Full",
  "up.auto.offHint": "Removes perspective and rotation", "up.auto.autoHint": "Straightens horizon and verticals with a moderate, natural correction",
  "up.auto.levelHint": "Rotation only: horizon and vertical lines straight", "up.auto.verticalHint": "Parallel verticals (buildings) and rotation",
  "up.auto.fullHint": "Parallel verticals and horizontals and rotation (frontal facades)",
  "up.auto.none": "No reliable straight line in the photo: draw a line to straighten yourself (Straighten tool, R key)",
  "up.auto.onlyLevel": "No reliable verticals: rotation only", "up.auto.done": "Vertical {v} · horizontal {h} · rotation {r}°",
  "up.hint": "Drag along an edge that should be vertical or horizontal (up to 2 + 2). Drag an end to move it, Alt+click a guide to remove it. Enter or Esc to finish.",
  "up.done": "Done", "up.max": "At most 2 vertical and 2 horizontal guides: the oldest was replaced",
});

const SVG = "http://www.w3.org/2000/svg";
let layer = null, svg = null, viewRect = null, drag = null, active = false;

// ------------------------------------------------------------------ geometry: source px → output px (inverse of outToSrc)
function srcToFrame(G, sx, sy) {
  let x = sx - G.W / 2, y = sy - G.H / 2;
  if (G.k1) {                                     // distorted → undistorted: fixed point on r
    let ux = x, uy = y;
    for (let i = 0; i < 6; i++) { const r2 = (ux * ux + uy * uy) / (G.R * G.R), f = 1 - G.k1 + G.k1 * r2; ux = x / f; uy = y / f; }
    x = ux; y = uy;
  }
  for (let i = 0; i < G.rot; i++) { const tt = y; y = x; x = -tt; }          // redo the 90° steps (inverse of (x,y)→(y,−x))
  const px = x / G.Rf / G.ax, py = y / G.Rf / G.ay;                            // keystone inverse (closed form)
  const w = 1 / (1 + G.kv * py + G.kh * px);
  let nx = px * w, ny = py * w;
  x = (nx * G.Rf + G.offX) * G.zoom;
  y = (ny * G.Rf + G.offY) * G.zoom;
  return [x, y];
}

/** Source px → output px (continuous). */
export function srcToOut(G, sx, sy) {
  const [x, y] = srcToFrame(G, sx, sy);
  const qx = G.cos * x - G.sin * y, qy = G.sin * x + G.cos * y;
  return [qx - G.cx0 + G.Wr / 2, qy - G.cy0 + G.Hr / 2];
}

// ------------------------------------------------------------------ solver
const isVertical = (g, G) => Math.abs((g.y1 - g.y0) * G.H) > Math.abs((g.x1 - g.x0) * G.W);

/**
 * Settings + guides → {vertical, horizontal, rotate} that straighten the guides (slider units).
 * opts (automatic upright, phase 9): free {vertical, horizontal, rotate} overrides which values may change, start
 * values, limits per value, robust = cap of each guide's squared error (lines that are not really vertical or
 * horizontal in the scene do not drag the result); guides may carry a weight w (their length).
 */
export function solve(settings, fullSize, guides, opts = {}) {
  const base = settings.geometry || {};
  const G0 = geometry(settings, fullSize, { editCrop: true });
  const vs = guides.filter((g) => isVertical(g, G0)), hs = guides.filter((g) => !isVertical(g, G0));
  if (!vs.length && !hs.length) return null;
  const free = { vertical: vs.length >= 2, horizontal: hs.length >= 2, rotate: true, ...(opts.free || {}) };
  if (free.vertical && vs.length < 2) free.vertical = false;
  if (free.horizontal && hs.length < 2) free.horizontal = false;
  const start = opts.start || base;
  const x = { vertical: Number(start.vertical) || 0, horizontal: Number(start.horizontal) || 0, rotate: Number(start.rotate) || 0 };
  for (const k of Object.keys(x)) if (!free[k] && opts.start) x[k] = Number(start[k]) || 0;
  const cost = (p) => {
    const G = geometry({ ...settings, geometry: { ...base, ...p, autoScale: false, scale: 100, offsetX: 0, offsetY: 0 } }, fullSize, { editCrop: true });
    let e = 0;
    for (const g of guides) {
      const [ax, ay] = srcToOut(G, g.x0 * G.W, g.y0 * G.H), [bx, by] = srcToOut(G, g.x1 * G.W, g.y1 * G.H);
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const d = isVertical(g, G0) ? (bx - ax) / len : (by - ay) / len;
      e += (g.w || 1) * (opts.robust ? Math.min(d * d, opts.robust) : d * d);
    }
    return e;
  };
  const keys = Object.keys(free).filter((k) => free[k]);
  const lim = { vertical: [-100, 100], horizontal: [-100, 100], rotate: [-45, 45], ...(opts.limits || {}) };
  let best = cost(x), step = { vertical: 20, horizontal: 20, rotate: 4 };
  for (let it = 0; it < 400; it++) {
    let improved = false;
    for (const k of keys) {
      for (const sgn of [1, -1]) {
        const y = { ...x, [k]: Math.min(lim[k][1], Math.max(lim[k][0], x[k] + sgn * step[k])) };
        const c = cost(y);
        if (c < best - 1e-12) { best = c; Object.assign(x, y); improved = true; }
      }
    }
    if (!improved) {
      for (const k of keys) step[k] *= 0.5;
      if (keys.every((k) => step[k] < (k === "rotate" ? 0.005 : 0.02))) break;
    }
  }
  const r = (v, d) => Math.round(v * d) / d;
  return { vertical: r(x.vertical, 10), horizontal: r(x.horizontal, 10), rotate: r(x.rotate, 100), error: best };
}

// ------------------------------------------------------------------ viewer tool
function guidesNow() { return ((dev.get("geometry") || {}).guides || []).slice(0, 4); }
function G() { return dev.geometryNow({ editCrop: false }); }

function toView(g, u, v) {
  const [ox, oy] = srcToOut(g, u * g.W, v * g.H);
  return { x: viewRect.x + (ox / g.outW) * viewRect.w, y: viewRect.y + (oy / g.outH) * viewRect.h };
}
function toSrcN(g, x, y) {
  const [sx, sy] = outToSrc(g, ((x - viewRect.x) / viewRect.w) * g.outW, ((y - viewRect.y) / viewRect.h) * g.outH);
  return { u: sx / g.W, v: sy / g.H };
}

function draw(preview = null) {
  if (!svg || !viewRect || !dev.current()) return;
  svg.replaceChildren();
  const g = G();
  const add = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.appendChild(n); return n; };
  const list = guidesNow().map((q) => ({ ...q }));
  if (preview) list.push(preview);
  list.forEach((q, i) => {
    const a = toView(g, q.x0, q.y0), b = toView(g, q.x1, q.y1);
    const vert = isVertical(q, g);
    add("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "up-line" + (vert ? " v" : " h") + (q === preview ? " new" : ""), "data-i": i });
    for (const p of [a, b]) add("circle", { cx: p.x, cy: p.y, r: 5, class: "up-end" });
  });
}

/** Apply guides: solve and store them with the geometry (one history step when commit). */
function applyGuides(guides, commit = true) {
  const d = dev.current();
  if (!d) return;
  const geo = { ...(dev.get("geometry") || {}), guides };
  if (!guides.length) { dev.set({ geometry: geo }, commit); return; }
  const r = solve({ ...d.settings, geometry: geo }, d.meta.fullSize, guides);
  dev.set({ geometry: r ? { ...geo, vertical: r.vertical, horizontal: r.horizontal, rotate: r.rotate } : geo }, commit);
}

function onDown(e) {
  if (e.button !== 0 || !viewRect) return;
  e.preventDefault();
  e.stopPropagation();
  const b = layer.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, g = G();
  const list = guidesNow();
  // Alt+click on a guide: remove it
  if (e.altKey) {
    const i = list.findIndex((q) => { const a = toView(g, q.x0, q.y0), c = toView(g, q.x1, q.y1); return distSeg(x, y, a, c) < 7; });
    if (i >= 0) { list.splice(i, 1); applyGuides(list); draw(); }
    return;
  }
  // grab an end of an existing guide
  for (let i = 0; i < list.length; i++) {
    const a = toView(g, list[i].x0, list[i].y0), c = toView(g, list[i].x1, list[i].y1);
    if (Math.hypot(a.x - x, a.y - y) < 9) { drag = { i, end: 0, g }; break; }
    if (Math.hypot(c.x - x, c.y - y) < 9) { drag = { i, end: 1, g }; break; }
  }
  if (!drag) { const p = toSrcN(g, x, y); drag = { i: -1, start: p, g, x0: x, y0: y }; }
  try { layer.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
}

function onMove(e) {
  if (!drag) return;
  e.stopPropagation();
  const b = layer.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
  const p = toSrcN(drag.g, x, y);
  if (drag.i < 0) { drag.cur = { x0: drag.start.u, y0: drag.start.v, x1: p.u, y1: p.v }; draw(drag.cur); return; }
  const list = guidesNow();
  const q = { ...list[drag.i] };
  if (drag.end === 0) { q.x0 = p.u; q.y0 = p.v; } else { q.x1 = p.u; q.y1 = p.v; }
  list[drag.i] = q;
  drag.moved = list;
  // move in the frame the user sees (no re-solve while dragging, it would move the picture under the pointer)
  svg && draw();
  const line = svg.querySelectorAll("line")[drag.i];
  if (line) { const a = toView(drag.g, q.x0, q.y0), c = toView(drag.g, q.x1, q.y1); line.setAttribute("x1", a.x); line.setAttribute("y1", a.y); line.setAttribute("x2", c.x); line.setAttribute("y2", c.y); }
}

function onUp(e) {
  if (!drag) return;
  e.stopPropagation();
  const d = drag;
  drag = null;
  try { layer.releasePointerCapture(e.pointerId); } catch { /* released */ }
  if (d.i >= 0) { if (d.moved) applyGuides(d.moved); draw(); return; }
  const q = d.cur;
  if (!q) return;
  const g = d.g, len = Math.hypot((q.x1 - q.x0) * g.W, (q.y1 - q.y0) * g.H);
  if (len < Math.max(g.W, g.H) * 0.02) { draw(); return; }        // a click, not a guide
  let list = guidesNow();
  const vert = isVertical(q, g);
  const same = list.filter((x) => isVertical(x, g) === vert);
  if (same.length >= 2) { const drop = same[0]; list = list.filter((x) => x !== drop); toast(t("up.max"), "info"); }
  list.push(q);
  applyGuides(list);
  draw();
}

function distSeg(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  const k = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
  return Math.hypot(x - (a.x + k * dx), y - (a.y + k * dy));
}

function onKey(e) {
  if (!active) return;
  if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(); }
}

export function start() {
  if (active) return;
  const root = viewerRoot();
  if (!root || !dev.current()) { toast(t("pick.noImage"), "info"); return; }
  active = true;
  svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "up-svg");
  const done = el("button", { class: "btn primary crop-btn crop-apply", onclick: () => stop() }, t("up.done"));
  layer = el("div", { class: "up-layer" }, svg, el("div", { class: "crop-hint" }, t("up.hint")), done);
  layer.addEventListener("pointerdown", onDown);
  layer.addEventListener("pointermove", onMove);
  layer.addEventListener("pointerup", onUp);
  layer.addEventListener("pointercancel", onUp);
  root.appendChild(layer);
  document.addEventListener("keydown", onKey, true);
  bus.emit("upright:active", true);
  draw();
}

export function stop() {
  if (!active) return;
  active = false;
  if (layer) layer.remove();
  layer = svg = null;
  drag = null;
  document.removeEventListener("keydown", onKey, true);
  bus.emit("upright:active", false);
}

export function isActive() { return active; }

export function clearGuides() {
  const geo = { ...(dev.get("geometry") || {}) };
  delete geo.guides;
  dev.set({ geometry: { ...geo, vertical: 0, horizontal: 0, rotate: 0 } }, true);
  draw();
}

bus.on("view:changed", (r) => { viewRect = r; if (active) draw(); });
bus.on("dev:settings", () => { if (active && !drag) requestAnimationFrame(() => draw()); });
bus.on("dev:loaded", () => stop());
bus.on("cursor", () => stop());
