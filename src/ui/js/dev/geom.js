// BagBridge 3 — geometry of the developed image (phase 6b, written by Claude).
//
// Forward order (what the user sees): source → lens correction (Lensfun poly3 distortion, vignetting, lateral CA) →
// 90° rotation (crop.rot90, clockwise steps) → keystone (geometry.vertical/horizontal/aspect) → zoom
// (geometry.scale × automatic fill) and offset → straightening (crop.angle + geometry.rotate, clockwise degrees) →
// crop (crop.x/y/w/h, normalised to the rotated frame Wr × Hr).
// The engine evaluates the INVERSE chain per output pixel (output px → source px); `outToSrc` below is the same math
// as `mapToSrc` in the shader (engine.js) and must stay identical to it.
// Lensfun conventions: radius normalised to half the shorter side; poly3 Rd = Ru·(1 − k1 + k1·Ru²);
// lensfun_db.json stores distortion = k1·1000, vignette = edge fall-off in %, ca = (vr − vb)/2 · 50000.

const D2R = Math.PI / 180;
const num = (v, d = 0) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const KEYSTONE = 0.6;          // strength of ±100 keystone
export const ASPECT = 0.25;           // ±100 aspect → ×2^(±0.25)

/** Aspect presets: id → width/height of the crop (null = free, "original" = frame ratio). */
export const ASPECTS = ["free", "original", "1:1", "3:2", "2:3", "4:3", "3:4", "4:5", "5:4", "5:7", "7:5", "16:9", "9:16", "65:24"];

export function aspectRatio(id, frameW, frameH) {
  if (!id || id === "free") return null;
  if (id === "original") return frameW / frameH;
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(id));
  return m ? Number(m[1]) / Number(m[2]) : null;
}

function cropOf(s) {
  const c = s.crop || {};
  let x = clamp(num(c.x), 0, 0.98), y = clamp(num(c.y), 0, 0.98);
  let w = clamp(num(c.w, 1), 0.02, 1 - x), h = clamp(num(c.h, 1), 0.02, 1 - y);
  return { x, y, w, h };
}

/**
 * Settings + source size → geometry parameters G (plain numbers, also uploaded to the shader).
 * opts.editCrop: ignore the crop rectangle (the crop tool shows the whole frame).
 */
export function geometry(s, fullSize, opts = {}) {
  const [W, H] = fullSize;
  const c = s.crop || {}, g = s.geometry || {}, l = s.lens || {};
  const rot = ((Math.round(num(c.rot90)) % 4) + 4) % 4;
  const Wr = rot % 2 ? H : W, Hr = rot % 2 ? W : H;
  const angle = (num(c.angle) + num(g.rotate)) * D2R;
  const lensOn = !!l.enabled;
  const G = {
    W, H, rot, Wr, Hr,
    cos: Math.cos(angle), sin: Math.sin(angle), angle,
    kv: clamp(num(g.vertical), -100, 100) / 100 * KEYSTONE,
    kh: clamp(num(g.horizontal), -100, 100) / 100 * KEYSTONE,
    ax: Math.pow(2, clamp(num(g.aspect), -100, 100) / 100 * ASPECT),
    ay: Math.pow(2, -clamp(num(g.aspect), -100, 100) / 100 * ASPECT),
    Rf: 0.5 * Math.max(Wr, Hr),
    offX: clamp(num(g.offsetX), -100, 100) / 100 * 0.5 * Wr,
    offY: clamp(num(g.offsetY), -100, 100) / 100 * 0.5 * Hr,
    k1: lensOn ? clamp(num(l.distortion), -150, 150) / 1000 : 0,
    R: 0.5 * Math.min(W, H),
    vig: lensOn ? clamp(num(l.vignette), 0, 90) / 100 : 0,
    ca: lensOn ? clamp(num(l.ca), -100, 100) / 50000 : 0,
    zoom: 1,
  };
  const manual = clamp(num(g.scale, 100), 50, 400) / 100;
  const auto = g.autoScale === false ? 1 : autoFill(G);
  G.zoom = manual * auto;
  G.autoZoom = auto;
  const cr = opts.editCrop ? { x: 0, y: 0, w: 1, h: 1 } : cropOf(s);
  G.crop = cr;
  G.cx0 = cr.x * Wr;
  G.cy0 = cr.y * Hr;
  G.outW = Math.max(1, Math.round(cr.w * Wr));
  G.outH = Math.max(1, Math.round(cr.h * Hr));
  G.identity = !rot && !angle && !G.kv && !G.kh && G.ax === 1 && !G.offX && !G.offY && !G.k1 && !G.ca && G.zoom === 1 &&
    G.outW === W && G.outH === H;
  return G;
}

/** Frame-centred point (px, rotated frame, before straightening) → source px. Shared by outToSrc and autoFill. */
function frameToSrc(G, x, y) {
  // zoom and offset
  x = x / G.zoom - G.offX;
  y = y / G.zoom - G.offY;
  // keystone (projective) and aspect, in units of half the long side of the frame
  let nx = x / G.Rf, ny = y / G.Rf;
  const w = 1 - (G.kv * ny + G.kh * nx);
  const ww = w < 0.05 ? 0.05 : w;
  nx = (nx / ww) * G.ax;
  ny = (ny / ww) * G.ay;
  x = nx * G.Rf;
  y = ny * G.Rf;
  // undo the 90° clockwise steps: (x, y) → (y, −x) per step
  for (let i = 0; i < G.rot; i++) { const t = x; x = y; y = -t; }
  // lens distortion (undistorted → distorted sensor position)
  if (G.k1) {
    const r2 = (x * x + y * y) / (G.R * G.R);
    const f = 1 - G.k1 + G.k1 * r2;
    x *= f; y *= f;
  }
  return [x + G.W / 2, y + G.H / 2];
}

/** Output px (continuous, 0..outW × 0..outH) → source px (continuous, 0..W × 0..H). */
export function outToSrc(G, ox, oy) {
  const qx = G.cx0 + ox - G.Wr / 2, qy = G.cy0 + oy - G.Hr / 2;
  // undo the clockwise straightening: input = Rᵀ · output
  const x = G.cos * qx + G.sin * qy, y = -G.sin * qx + G.cos * qy;
  return frameToSrc(G, x, y);
}

const inside = (G, p, tol = 0.75) => p[0] >= -tol && p[1] >= -tol && p[0] <= G.W + tol && p[1] <= G.H + tol;

function* border(x0, y0, x1, y1, n = 24) {
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    yield [x0 + (x1 - x0) * t, y0];
    yield [x0 + (x1 - x0) * t, y1];
    yield [x0, y0 + (y1 - y0) * t];
    yield [x1, y0 + (y1 - y0) * t];
  }
}

/** Smallest zoom ≥ 1 that keeps the whole (unstraightened) frame inside the source after lens and keystone. */
function autoFill(G) {
  if (!G.kv && !G.kh && G.ax === 1 && !G.k1) return 1;
  const ok = (z) => {
    const T = { ...G, zoom: z, offX: 0, offY: 0 };
    for (const [x, y] of border(-G.Wr / 2, -G.Hr / 2, G.Wr / 2, G.Hr / 2)) if (!inside(T, frameToSrc(T, x, y))) return false;
    return true;
  };
  if (ok(1)) return 1;
  let lo = 1, hi = 4;
  if (!ok(hi)) return hi;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
  return hi;
}

/** Source bounding box (integer px, clamped) needed to render the output rect [x0, y0, x1, y1] (output px). */
export function srcBBox(G, rect, pad = 3) {
  const [x0, y0, x1, y1] = rect;
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of border(x0, y0, x1, y1, 32)) {
    const [sx, sy] = outToSrc(G, x, y);
    a = Math.min(a, sx); b = Math.min(b, sy); c = Math.max(c, sx); d = Math.max(d, sy);
  }
  // lateral CA samples red/blue slightly further out
  const ca = Math.abs(G.ca) * Math.hypot(G.W, G.H) / 2 + pad;
  return [Math.max(0, Math.floor(a - ca)), Math.max(0, Math.floor(b - ca)), Math.min(G.W, Math.ceil(c + ca)), Math.min(G.H, Math.ceil(d + ca))];
}

/** Is the crop rect (normalised to the frame) entirely on valid image data? */
export function cropValid(G, crop) {
  const T = { ...G, cx0: crop.x * G.Wr, cy0: crop.y * G.Hr };
  for (const [x, y] of border(0, 0, crop.w * G.Wr, crop.h * G.Hr, 16)) if (!inside(T, outToSrc(T, x, y), 1.5)) return false;
  return true;
}

/**
 * Largest crop with the given aspect (w/h in px; null keeps the current one) centred on the current crop's centre
 * (moved towards the frame centre if needed) that contains only valid image data. G: geometry(s, size, {editCrop:true}).
 */
export function fitCrop(G, crop, ratio = null) {
  const r = ratio || (crop.w * G.Wr) / (crop.h * G.Hr);
  let cx = crop.x + crop.w / 2, cy = crop.y + crop.h / 2;
  const rectAt = (k, px, py) => {
    // k: fraction of the largest rect of ratio r that fits the frame
    let w = G.Wr, h = G.Wr / r;
    if (h > G.Hr) { h = G.Hr; w = G.Hr * r; }
    w = (w * k) / G.Wr; h = (h * k) / G.Hr;
    const x = clamp(px - w / 2, 0, 1 - w), y = clamp(py - h / 2, 0, 1 - h);
    return { x, y, w, h };
  };
  const best = (px, py) => {
    if (cropValid(G, rectAt(0.02, px, py)) === false) return 0;
    let lo = 0.02, hi = 1;
    if (cropValid(G, rectAt(1, px, py))) return 1;
    for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (cropValid(G, rectAt(m, px, py))) lo = m; else hi = m; }
    return lo;
  };
  // the requested size, if it fits where it is, wins
  const wantK = Math.min(1, Math.max((crop.w * G.Wr) / Math.min(G.Wr, G.Hr * r), (crop.h * G.Hr) / Math.min(G.Hr, G.Wr / r)));
  const here = best(cx, cy);
  if (here >= wantK * 0.999 && ratio === null) return rectAt(wantK, cx, cy);
  const centre = best(0.5, 0.5);
  if (here >= centre * 0.98) return rectAt(Math.min(here, ratio === null ? wantK : 1), cx, cy);
  return rectAt(ratio === null ? Math.min(centre, wantK) : centre, 0.5, 0.5);
}

/** Lensfun profile point list [[focal, distortion, vignette, ca], ...] evaluated at a focal length (linear). */
export function lensAt(points, focal) {
  const p = (points && points.length ? points : [[50, 0, 0, 0]]).slice().sort((a, b) => a[0] - b[0]);
  const f = num(focal);
  if (p.length === 1 || f <= p[0][0]) return { distortion: p[0][1], vignette: p[0][2], ca: p[0][3] };
  const last = p[p.length - 1];
  if (f >= last[0]) return { distortion: last[1], vignette: last[2], ca: last[3] };
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i], b = p[i + 1];
    if (f >= a[0] && f <= b[0]) {
      const t = (f - a[0]) / Math.max(1e-6, b[0] - a[0]);
      const lerp = (j) => Math.round((a[j] + (b[j] - a[j]) * t) * 100) / 100;
      return { distortion: lerp(1), vignette: lerp(2), ca: lerp(3) };
    }
  }
  return { distortion: p[0][1], vignette: p[0][2], ca: p[0][3] };
}

/** Values uploaded to the shader (see mapToSrc in engine.js). */
export function shaderGeo(G) {
  return {
    g0: [G.cx0, G.cy0, G.Wr, G.Hr],
    g1: [G.zoom, G.offX, G.offY, G.cos],
    g2: [G.sin, G.kv, G.kh, G.Rf],
    g3: [G.ax, G.ay, G.rot, G.k1],
    g4: [G.W, G.H, G.R, G.ca],
    vig: G.vig,
  };
}

/**
 * Retouch (phase 9): a source region [x0, y0, x1, y1] (source px) grown to also contain the source patch of every
 * spot whose destination falls inside it, so clones taken from far away are read at full resolution too.
 * spots: 2.x `retouch` list (normalised, r in width / 1200 units).
 */
export function retouchRegion(reg, spots, W, H) {
  if (!Array.isArray(spots) || !spots.length) return reg;
  let [a, b, c, d] = reg;
  for (const s of spots) {
    const r = Math.max(3, (Number(s.r) || 20) * (W / 1200)) + 2;
    const dx = Number(s.x) * W, dy = Number(s.y) * H;
    if (dx + r < reg[0] || dx - r > reg[2] || dy + r < reg[1] || dy - r > reg[3]) continue;
    const sx = Number(s.sx) * W, sy = Number(s.sy) * H;
    a = Math.min(a, sx - r); b = Math.min(b, sy - r); c = Math.max(c, sx + r); d = Math.max(d, sy + r);
  }
  return [Math.max(0, Math.floor(a)), Math.max(0, Math.floor(b)), Math.min(W, Math.ceil(c)), Math.min(H, Math.ceil(d))];
}
