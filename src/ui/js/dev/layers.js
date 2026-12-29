// BagBridge 3 — adjustment layers and masks (phase 6c, written by Claude).
// Layers keep the 2.x shape: {id, name, kind, visible, opacity, inverted, maskFile, settings} + v3 `gradients`
// (linear / radial, source-normalised) and `raster` (a raster mask exists). Raster masks are 2048² 8-bit, stretched
// over the SOURCE image (so crop, straightening and keystone never move them), painted here in memory, uploaded to the
// engine's mask array (slot = index in the list) and saved as PNG in BagBridge/Masks (2.x names) by /api/develop/mask.
// Limitation: undo/redo restores layer settings and gradients, not brush strokes on the raster mask.
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { toast } from "/js/ui-kit.js";
import * as dev from "/js/dev/session.js";
import { MAX_LAYERS, MASK_SIZE as N } from "/js/dev/engine.js";

export const MAX = MAX_LAYERS;
export const ADJUST = [
  { key: "exposure", label: "lay.adj.exposure", min: -4, max: 4, step: 0.01, def: 0 },
  { key: "contrast", label: "lay.adj.contrast", min: -100, max: 100, step: 1, def: 0 },
  { key: "brightness", label: "lay.adj.brightness", min: -100, max: 100, step: 1, def: 0 },
  { key: "saturation", label: "lay.adj.saturation", min: -100, max: 100, step: 1, def: 0 },
  { key: "hue", label: "lay.adj.hue", min: -180, max: 180, step: 1, def: 0 },
  { key: "hdrHighlights", label: "lay.adj.highlights", min: -100, max: 100, step: 1, def: 0 },
  { key: "hdrShadows", label: "lay.adj.shadows", min: -100, max: 100, step: 1, def: 0 },
  { key: "clarity", label: "lay.adj.clarity", min: -100, max: 100, step: 1, def: 0 },
  { key: "structure", label: "lay.adj.structure", min: -100, max: 100, step: 1, def: 0 },
  { key: "wbTemp", label: "lay.adj.temperature", min: -100, max: 100, step: 1, def: 0 },
  { key: "wbTint", label: "lay.adj.tint", min: -100, max: 100, step: 1, def: 0 },
];

let activeId = null;
let tool = "brush";
const brushSt = { size: 80, hardness: 50, flow: 100, penFeather: 3 };
let combineMode = "replace";
let shown = false;
const masks = new Map();          // layer id → {data: Uint8Array N², ver, saveTimer}
let slots = [];                   // engine slot i → "id:ver"
let loadedPath = null;
let depthCache = null;            // {path, data}
let objSession = null;            // {id, base: Uint8Array, pts: []}

const enc = encodeURIComponent;
const emit = () => bus.emit("dev:layers");
const clone = (v) => JSON.parse(JSON.stringify(v));

// ------------------------------------------------------------------ list
export function list() { const l = dev.get("layers"); return Array.isArray(l) ? l : []; }
function find(id) { return list().find((l) => l.id === id) || null; }
function write(next, commit) { dev.set({ layers: next }, commit); }

export function active() { return activeId && find(activeId) ? activeId : null; }
/** Active layer; `keep` leaves the multiple selection as it is (Cmd/Ctrl-click, Shift-click in the list). */
export function setActive(id, keep = false) {
  activeId = id || null;
  objSession = null;
  gradSel = -1;
  if (!keep) picked.clear();
  if (activeId) picked.add(activeId);
  if (shown) dev.setShowMask(activeId);
  emit();
}

// ------------------------------------------------------------------ multiple selection (Cmd/Ctrl+I inverts them all)
const picked = new Set();
let gradSel = -1;                 // selected gradient of the active layer (handles in the viewer)

/** Selected layers in list order (the active one is always among them). */
export function selectedIds() {
  const a = active();
  return list().map((l) => l.id).filter((id) => picked.has(id) || id === a);
}
export function isSelected(id) { return picked.has(id) || id === active(); }

/** Click in the Layers list: plain = only this one, toggle = Cmd/Ctrl, range = Shift (from the active layer). */
export function pick(id, how = "") {
  if (!find(id)) return;
  if (how === "toggle") {
    if (isSelected(id) && selectedIds().length > 1) {
      picked.delete(id);
      if (active() === id) { const rest = selectedIds().filter((x) => x !== id); setActive(rest[rest.length - 1], true); return; }
      emit();
      return;
    }
    setActive(id, true);
    return;
  }
  if (how === "range" && active()) {
    const ids = list().map((l) => l.id), a = ids.indexOf(active()), b = ids.indexOf(id);
    const [i, j] = a < b ? [a, b] : [b, a];
    picked.clear();
    ids.slice(i, j + 1).forEach((x) => picked.add(x));
    setActive(id, true);
    return;
  }
  setActive(id);
}

/** Invert the masks of the given layers in one undo step (Cmd/Ctrl+I). */
export function invertMasks(ids) {
  const set = new Set(ids);
  if (!set.size) return;
  write(list().map((l) => (set.has(l.id) ? { ...l, inverted: !l.inverted } : l)), true);
  emit();
}

const newId = () => `lyr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function add(extra = {}) {
  const cur = list();
  if (cur.length >= MAX) { toast(t("lay.max", { n: MAX }), "info"); return null; }
  const id = newId();
  const layer = { id, name: t("lay.newName", { n: cur.length + 1 }), kind: "adjust", visible: true, opacity: 100, inverted: false,
    fill: false, raster: false, maskFile: "", gradients: [], settings: {}, ...extra };
  masks.set(id, { data: new Uint8Array(N * N), ver: 0, saveTimer: 0 });
  write([...cur, layer], true);
  setActive(id);
  return id;
}

export function remove(id) {
  const l = find(id);
  if (!l) return;
  const d = dev.current();
  if (l.maskFile && d) api("/api/develop/mask/delete", { path: d.path, file: l.maskFile }).catch(() => {});
  masks.delete(id);
  write(list().filter((x) => x.id !== id), true);
  if (activeId === id) setActive(null); else emit();
}

export const LUMA_DEF = { enabled: true, min: 0, max: 100, feather: 18 };
export const LUMA_PRESETS = { shadows: { min: 0, max: 30, feather: 15 }, midtones: { min: 30, max: 70, feather: 15 },
  highlights: { min: 70, max: 100, feather: 15 } };

/** New layer limited to a luminosity range (phase 9): shadows, midtones or highlights. */
export function addLumaLayer(preset) {
  return add({ name: t("lay.luma." + preset), lumaRange: { ...LUMA_DEF, ...LUMA_PRESETS[preset] } });
}

/** Film simulation on its own layer (phase 9): a full mask to paint away from, the film at 100 %. */
export function addFilmLayer(preset) {
  const id = add({ name: t("dev.film." + preset), film: { preset, intensity: 100 } });
  if (id) maskFill(id);
  return id;
}

/** Change the film of a layer: patch {preset?, intensity?}; preset "none" removes it. */
export function setFilm(id, patch, commit) {
  const l = find(id);
  if (!l) return;
  const film = { preset: "none", intensity: 100, ...(l.film || {}), ...patch };
  update(id, { film: film.preset === "none" ? null : film }, commit);
}

export function duplicate(id) {
  const l = find(id);
  if (!l || list().length >= MAX) return null;
  const nid = newId();
  const copy = { ...clone(l), id: nid, name: `${l.name} 2`, maskFile: "" };
  const src = masks.get(id);
  masks.set(nid, { data: src ? new Uint8Array(src.data) : new Uint8Array(N * N), ver: 0, saveTimer: 0 });
  const cur = list(), i = cur.findIndex((x) => x.id === id);
  write([...cur.slice(0, i + 1), copy, ...cur.slice(i + 1)], true);
  if (copy.raster || l.maskFile) scheduleSave(nid, 10);
  setActive(nid);
  return nid;
}

export function rename(id, name) { update(id, { name: String(name).slice(0, 80) }, true); }

export function move(id, delta) {
  const cur = list().slice(), i = cur.findIndex((x) => x.id === id), j = i + delta;
  if (i < 0 || j < 0 || j >= cur.length) return;
  [cur[i], cur[j]] = [cur[j], cur[i]];
  write(cur, true);
  emit();
}

export function update(id, patch, commit) {
  write(list().map((l) => (l.id === id ? { ...l, ...patch } : l)), commit);
  if (commit) emit();
}

export function getAdjust(id, key) {
  const l = find(id), v = l && l.settings ? Number(l.settings[key]) : 0;
  return Number.isFinite(v) ? v : 0;
}
export function setAdjust(id, key, value, commit) {
  const l = find(id);
  if (l) update(id, { settings: { ...(l.settings || {}), [key]: value } }, commit);
}

// ------------------------------------------------------------------ tools state
export function maskTool() { return tool; }
export function setMaskTool(name) { tool = name; objSession = null; emit(); bus.emit("cursor:set", "brush"); }
export function brush() { return { ...brushSt }; }
export function setBrush(p) { Object.assign(brushSt, p); bus.emit("dev:brush", brush()); }
export function combine() { return combineMode; }
export function setCombine(v) { combineMode = v; }
export function maskShown() { return shown; }
export function showMask(on) { shown = !!on; dev.setShowMask(shown ? active() : null); emit(); }

// ------------------------------------------------------------------ raster masks
function maskOf(id) {
  let m = masks.get(id);
  if (!m) { m = { data: new Uint8Array(N * N), ver: 0, saveTimer: 0 }; masks.set(id, m); }
  // a filled layer without a painted mask (style layers, "Fill"): painting starts from white, so the eraser removes
  // the effect only where it passes
  const l = find(id);
  if (l && l.fill && !l.raster && !m.filled) { m.data.fill(255); m.filled = true; }
  return m;
}

/** Upload changed masks to the engine slots (slot = position in the list). */
function syncEngine(force = false) {
  const d = dev.current();
  if (!d) return;
  const eng = dev.getEngine(), cur = list().slice(0, MAX);
  let changed = false;
  cur.forEach((l, i) => {
    const m = masks.get(l.id), key = `${l.id}:${m ? m.ver : "none"}`;
    if (force || slots[i] !== key) { eng.setMask(i, m ? m.data : null); slots[i] = key; changed = true; }
  });
  if (changed) { dev.rerender(); dev.rehistogram(); }
}

let pending = null, raf = 0;
/** Part of a mask changed (painting): upload just that rectangle on the next frame. */
function touched(id, rect) {
  const m = maskOf(id);
  m.ver++;
  const i = list().findIndex((l) => l.id === id);
  if (i < 0 || i >= MAX) return;
  slots[i] = `${id}:${m.ver}`;
  pending = pending && pending.i === i
    ? { i, id, r: [Math.min(pending.r[0], rect[0]), Math.min(pending.r[1], rect[1]), Math.max(pending.r[2], rect[2]), Math.max(pending.r[3], rect[3])] }
    : { i, id, r: rect };
  if (!raf) raf = requestAnimationFrame(flushUpload);
}
function flushUpload() {
  raf = 0;
  if (!pending) return;
  const { i, id, r } = pending;
  pending = null;
  dev.getEngine().setMask(i, maskOf(id).data, r);
  dev.rerender();
}

function scheduleSave(id, delay = 600) {
  const m = maskOf(id);
  clearTimeout(m.saveTimer);
  m.saveTimer = setTimeout(() => save(id), delay);
}

async function save(id) {
  const d = dev.current(), m = masks.get(id);
  if (!d || !m || !find(id)) return;
  const c = document.createElement("canvas");
  c.width = N; c.height = N;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(N, N);
  for (let k = 0, j = 0; k < m.data.length; k++, j += 4) { const v = m.data[k]; img.data[j] = v; img.data[j + 1] = v; img.data[j + 2] = v; img.data[j + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  const png = c.toDataURL("image/png");
  try {
    const r = await api("/api/develop/mask", { path: d.path, layerId: id, png });
    const l = find(id);
    if (l && (l.maskFile !== r.maskFile || !l.raster)) update(id, { maskFile: r.maskFile, raster: true }, true);
  } catch (e) {
    toast(e.message, "error");
  }
}

async function decodePng(src) {
  const im = new Image();
  im.src = src;
  await im.decode();
  const c = document.createElement("canvas");
  c.width = N; c.height = N;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(im, 0, 0, N, N);
  const px = ctx.getImageData(0, 0, N, N).data, out = new Uint8Array(N * N);
  for (let k = 0, j = 0; k < out.length; k++, j += 4) out[k] = px[j];
  return out;
}

async function loadMasks() {
  const d = dev.current();
  if (!d) return;
  const path = d.path;
  for (const l of list()) {
    if (masks.has(l.id) || !l.maskFile) continue;
    try {
      const data = await decodePng(`/api/develop/mask?path=${enc(path)}&file=${enc(l.maskFile)}&t=${Date.now()}`);
      if (!dev.current() || dev.current().path !== path) return;
      masks.set(l.id, { data, ver: 1, saveTimer: 0 });
    } catch {
      /* missing mask file: the layer works with its gradients only */
    }
  }
  syncEngine(true);
}

function setData(id, data) {
  const m = maskOf(id);
  m.data = data;
  m.ver++;
  const l = find(id);
  if (l && !l.raster) update(id, { raster: true, fill: false }, false);
  syncEngine();
  scheduleSave(id, 50);
  emit();                          // thumbnails in the Layers list (phase 9)
}

function combineInto(base, add, mode) {
  const out = new Uint8Array(N * N);
  for (let k = 0; k < out.length; k++) {
    const a = add[k], b = base[k];
    out[k] = mode === "add" ? Math.max(a, b) : mode === "subtract" ? Math.min(b, 255 - a) : mode === "intersect" ? Math.min(a, b) : a;
  }
  return out;
}

export function maskFill(id) { setData(id, new Uint8Array(N * N).fill(255)); }

/** A shape rasterised elsewhere (pen tool, phase 9): N² 8-bit, combined with the layer's mask (replace/add/subtract). */
export function applyShape(id, data, how = combineMode) {
  if (find(id) && data && data.length === N * N) setData(id, combineInto(maskOf(id).data, data, how));
}

export const MASK_N = N;

// ------------------------------------------------------------------ effective masks (phase 9): previews, refine, combine
const ss = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };

/** Weight of the layer's gradients at a source-normalised point (same formulas as the engine's mask pass). */
function gradientsAt(gs, u, v, W, H) {
  let m = 0;
  for (const g of gs) {
    let w;
    if (g.type === "radial") {
      const c = Math.cos(Number(g.angle) || 0), sn = Math.sin(Number(g.angle) || 0);
      const qx = (u - g.cx) * W, qy = (v - g.cy) * H;
      const x = (c * qx + sn * qy) / Math.max(1e-3, g.rx * W), y = (-sn * qx + c * qy) / Math.max(1e-3, g.ry * H);
      w = 1 - ss(1 - Math.max(Number(g.feather ?? 0.5), 0.01), 1, Math.hypot(x, y));
    } else {
      const dx = (g.x1 - g.x0) * W, dy = (g.y1 - g.y0) * H, px = (u - g.x0) * W, py = (v - g.y0) * H;
      w = 1 - ss(0, 1, (px * dx + py * dy) / Math.max(dx * dx + dy * dy, 1e-6));
    }
    if (w > m) m = w;
  }
  return m;
}

/**
 * The layer's mask as an S × S 8-bit image (S = N for edits): raster (brush, pen, AI) ∪ gradients, fill, and the
 * inversion when `withInvert`. The colour range is evaluated by the engine on the developed pixels and is not part
 * of it (shown as a badge on the thumbnail).
 */
export function effectiveMask(id, S = N, withInvert = true) {
  const l = find(id), d = dev.current();
  const out = new Uint8Array(S * S);
  if (!l || !d) return out;
  const [W, H] = d.meta.fullSize;
  const m = masks.get(id), gs = Array.isArray(l.gradients) ? l.gradients : [];
  const cr = (l.colorRange && l.colorRange.on) || (l.lumaRange && l.lumaRange.enabled);
  const fill = l.fill || (cr && !(l.maskFile || l.raster) && !gs.length);
  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S, my = Math.min(N - 1, Math.floor(v * N));
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      let w = fill ? 1 : 0;
      if (!fill) {
        if (m && (l.maskFile || l.raster)) w = m.data[my * N + Math.min(N - 1, Math.floor(u * N))] / 255;
        if (gs.length) w = Math.max(w, gradientsAt(gs, u, v, W, H));
      }
      if (withInvert && l.inverted) w = 1 - w;
      out[y * S + x] = Math.round(w * 255);
    }
  }
  return out;
}

async function pngOf(data) {
  const c = document.createElement("canvas");
  c.width = N; c.height = N;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(N, N);
  for (let k = 0, j = 0; k < data.length; k++, j += 4) { const v = data[k]; img.data[j] = v; img.data[j + 1] = v; img.data[j + 2] = v; img.data[j + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}

/** Refine the layer's mask on the server (expand, contract, feather, smooth, contrast, refine): gradients are baked in. */
export async function refineMask(id, op, amount) {
  const d = dev.current();
  if (!d || !find(id)) return;
  const base = effectiveMask(id, N, false);
  const r = await api("/api/develop/mask/refine", { path: d.path, png: await pngOf(base), op, amount });
  const data = await decodePng("data:image/png;base64," + r.png);
  if (!find(id)) return;
  update(id, { gradients: [], fill: false }, false);
  setData(id, data);
}

/** Combine another layer's mask into this one (add / subtract / intersect); gradients of this layer are baked in. */
export function combineWith(id, otherId, mode) {
  if (!find(id) || !find(otherId) || id === otherId) return;
  const base = effectiveMask(id, N, false), other = effectiveMask(otherId, N, true);
  update(id, { gradients: [], fill: false }, false);
  setData(id, combineInto(base, other, mode));
}

export function maskClear(id) {
  const l = find(id), d = dev.current();
  if (l && l.maskFile && d) api("/api/develop/mask/delete", { path: d.path, file: l.maskFile }).catch(() => {});
  const m = maskOf(id);
  clearTimeout(m.saveTimer);
  m.data = new Uint8Array(N * N);
  m.ver++;
  update(id, { maskFile: "", raster: false, fill: false, gradients: [] }, true);
  syncEngine();
}

export function clearGradients(id) { gradSel = -1; update(id, { gradients: [] }, true); }

/** Selected gradient of the active layer (-1 = none). */
export function selectedGradient() {
  const l = find(active());
  const n = l && Array.isArray(l.gradients) ? l.gradients.length : 0;
  return gradSel >= 0 && gradSel < n ? gradSel : -1;
}
export function selectGradient(i) { if (gradSel !== i) { gradSel = i; emit(); } }

export function gradients(id) { const l = find(id); return l && Array.isArray(l.gradients) ? l.gradients : []; }

export function removeGradient(id, index) {
  const gs = gradients(id).slice();
  if (index < 0 || index >= gs.length) return;
  gs.splice(index, 1);
  gradSel = -1;
  update(id, { gradients: gs }, true);
}

/** Change one parameter of a gradient (feather of a radial from the panel…). */
export function patchGradient(id, index, patch, commit) {
  const gs = gradients(id).slice();
  if (index < 0 || index >= gs.length) return;
  gs[index] = { ...gs[index], ...patch };
  update(id, { gradients: gs }, commit);
}

/**
 * Rasterise (Capture One "Rasterize mask"): the gradients become part of the pixel mask, which can then be painted,
 * erased or refined; the layer keeps its inversion (it is applied on top, as before).
 */
export function rasterize(id) {
  const l = find(id);
  if (!l || !gradients(id).length) return;
  const data = effectiveMask(id, N, false);
  gradSel = -1;
  update(id, { gradients: [], fill: false }, false);
  setData(id, data);
  dev.set({}, true);
}

// ------------------------------------------------------------------ painting (used by mask-tool.js)
/** Before the first dab of a stroke: the layer gets a raster mask. */
export function beginStroke(id) {
  maskOf(id);
  const l = find(id);
  if (l && !l.raster) update(id, { raster: true }, false);
  syncEngine();
}

/** One brush dab at source px (sx, sy) with radius r (source px). */
export function dab(id, sx, sy, r, erase) {
  const d = dev.current();
  if (!d) return;
  const [W, H] = d.meta.fullSize;
  const m = maskOf(id).data;
  const cx = (sx / W) * N, cy = (sy / H) * N, rx = Math.max(0.5, (r / W) * N), ry = Math.max(0.5, (r / H) * N);
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(N, Math.ceil(cx + rx) + 1);
  const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(N, Math.ceil(cy + ry) + 1);
  if (x1 <= x0 || y1 <= y0) return;
  const h = Math.min(0.99, brushSt.hardness / 100), f = Math.max(0.01, brushSt.flow / 100);
  for (let y = y0; y < y1; y++) {
    const dy = (y + 0.5 - cy) / ry, row = y * N;
    for (let x = x0; x < x1; x++) {
      const dx = (x + 0.5 - cx) / rx, dd = Math.sqrt(dx * dx + dy * dy);
      if (dd >= 1) continue;
      const tt = dd <= h ? 0 : (dd - h) / (1 - h);
      const a = (1 - tt * tt * (3 - 2 * tt)) * f;
      const k = row + x, v = m[k];
      m[k] = erase ? Math.round(v * (1 - a)) : Math.round(v + (255 - v) * a);
    }
  }
  touched(id, [x0, y0, x1, y1]);
}

export function endStroke(id) { scheduleSave(id); dev.rehistogram(); emit(); }

/** Gradients: add one (returns its index) or replace one while dragging. */
export function setGradient(id, index, g, commit) {
  const l = find(id);
  if (!l) return -1;
  const gs = Array.isArray(l.gradients) ? l.gradients.slice() : [];
  if (index < 0 || index >= gs.length) { gs.push(g); index = gs.length - 1; } else gs[index] = g;
  update(id, { gradients: gs }, commit);
  return index;
}

// ------------------------------------------------------------------ AI
async function aiPng(url, body) {
  try {
    const r = await api(url, body);
    return await decodePng("data:image/png;base64," + r.png);
  } catch (e) {
    if (e && e.status === 503) throw new Error(t("lay.aiMissing"));
    throw e;
  }
}

/** AI mask into a layer. Returns the number of people / faces found (1 for the other modes), 0 = nothing found. */
export async function aiMask(id, mode, how = combineMode) {
  const d = dev.current();
  if (!d) return 0;
  toast(t("lay.aiBusy"), "info");
  let r;
  try { r = await api("/api/ai/mask", { path: d.path, mode }); } catch (e) {
    if (e && e.status === 503) throw new Error(t("lay.aiMissing"));
    throw e;
  }
  if (!r.png) { toast(t("lay.ai.none." + mode), "info"); return 0; }
  const m = await decodePng("data:image/png;base64," + r.png);
  if (find(id)) setData(id, combineInto(maskOf(id).data, m, how));
  if (mode === "person" || mode === "face") toast(t("lay.ai.found." + mode, { n: r.count }), "info");
  return r.count || 1;
}

/** New layer masked by an AI selection (Capture One style); removed again when nothing is found. */
export async function newAiLayer(mode) {
  if (!dev.current()) return null;
  const id = add({ name: t("lay.ai." + mode) });
  if (!id) return null;
  try {
    if (!(await aiMask(id, mode, "replace"))) { remove(id); return null; }
  } catch (e) {
    remove(id);
    throw e;
  }
  return id;
}

export async function depthMask(id, near, far, how = combineMode) {
  const d = dev.current();
  if (!d) return;
  if (!depthCache || depthCache.path !== d.path) depthCache = { path: d.path, data: await aiPng("/api/ai/mask", { path: d.path, mode: "depth" }) };
  const lo = Math.min(near, far) / 100, hi = Math.max(near, far) / 100, fe = 0.04;
  const ss = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  const src = depthCache.data, out = new Uint8Array(N * N);
  for (let k = 0; k < out.length; k++) {
    const dd = 1 - src[k] / 255;                       // 0 = nearest
    const v = (lo <= 0 ? 1 : ss(lo - fe, lo, dd)) * (hi >= 1 ? 1 : 1 - ss(hi, hi + fe, dd));
    out[k] = Math.round(v * 255);
  }
  if (find(id)) setData(id, combineInto(maskOf(id).data, out, how));
}

/** Object selection (SAM): clicks accumulate until the tool, layer or image changes; label 0 excludes. */
export async function objectAt(id, x, y, label) {
  const d = dev.current();
  if (!d) return;
  if (!objSession || objSession.id !== id) objSession = { id, base: new Uint8Array(maskOf(id).data), pts: [] };
  objSession.pts.push([x, y, label ? 1 : 0]);
  if (!objSession.pts.some((p) => p[2])) return;
  const s = objSession;
  const m = await aiPng("/api/ai/object", { path: d.path, points: s.pts });
  if (objSession === s && find(id)) setData(id, combineInto(s.base, m, combineMode));
}

// ------------------------------------------------------------------ session events
bus.on("dev:loaded", (cur) => {
  const path = cur ? cur.path : null;
  if (path !== loadedPath) {
    for (const m of masks.values()) clearTimeout(m.saveTimer);
    masks.clear();
    slots = [];
    objSession = null;
    activeId = null;
    loadedPath = path;
  }
  if (cur) loadMasks();
  emit();
});

bus.on("dev:settings", ({ patch }) => {
  if (!dev.current()) return;
  if (!patch || "layers" in patch) {
    if (activeId && !find(activeId)) activeId = null;
    syncEngine();
    if (!patch) loadMasks();
  }
});
