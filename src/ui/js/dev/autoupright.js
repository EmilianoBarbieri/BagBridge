// BagBridge 3 — automatic upright (phase 9, Claude): Auto, Level, Vertical, Full, as in Lightroom / Capture One.
// 1. straight segments are found on the develop preview (≈1000 px): gradient of the log luminance, regions of pixels
//    whose level lines share the same direction (grown from the strongest gradients, like LSD), a segment fitted by
//    PCA when the region is long and thin;
// 2. in the frame without perspective, segments within ±25° of vertical / horizontal become weighted guides;
// 3. the guide solver (upright.solve) finds rotation and keystone with a robust cost (lines that are not vertical or
//    horizontal in the scene do not drag the result). Level: rotation only; Vertical: vertical keystone + rotation;
//    Full: both keystones + rotation; Auto: vertical keystone + rotation, limited (a natural look, like Lightroom Auto).
import { geometry } from "/js/dev/geom.js";
import { solve, srcToOut } from "/js/dev/upright.js";
import * as dev from "/js/dev/session.js";

const WORK = 1000;

/** Straight segments of the preview → [{x0, y0, x1, y1, len}] in normalised source coordinates, len in work px. */
export function detectSegments(eng, work = WORK) {
  const m = eng && eng.meta, f = eng && eng.srcData;
  if (!m || !f) return { segs: [], size: 0 };
  const k = Math.max(1, Math.ceil(Math.max(m.width, m.height) / work));
  const w = Math.floor(m.width / k), h = Math.floor(m.height / k);
  const L = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let yy = 0; yy < k; yy++) for (let xx = 0; xx < k; xx++) {
        const i = ((y * k + yy) * m.width + x * k + xx) * 3;
        s += 0.3 * f[i] + 0.59 * f[i + 1] + 0.11 * f[i + 2];
      }
      L[y * w + x] = Math.log(s / (k * k) + 1e-3);
    }
  }
  // light 3×3 smoothing, then gradient (central differences)
  const S = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += L[(y + dy) * w + x + dx];
    S[y * w + x] = s / 9;
  }
  const mag = new Float32Array(w * h), ang = new Float32Array(w * h);
  const all = [];
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    const gx = S[i + 1] - S[i - 1], gy = S[i + w] - S[i - w];
    const g = Math.hypot(gx, gy);
    mag[i] = g;
    ang[i] = Math.atan2(gx, -gy);            // direction of the level line (perpendicular to the gradient)
    if (g > 0.02) all.push(i);
  }
  if (!all.length) return { segs: [], size: Math.max(w, h) };
  all.sort((a, b) => mag[b] - mag[a]);
  const thr = Math.max(0.03, mag[all[Math.min(all.length - 1, Math.floor(all.length * 0.35))]]);
  const used = new Uint8Array(w * h);
  const tol = Math.PI / 8;                   // 22.5°, as LSD
  const adiff = (a, b) => { let d = Math.abs(a - b) % Math.PI; return d > Math.PI / 2 ? Math.PI - d : d; };
  const minLen = 0.05 * Math.max(w, h);
  const segs = [];
  const stack = new Int32Array(w * h);
  for (const seed of all) {
    if (used[seed] || mag[seed] < thr) continue;
    // grow a region of aligned pixels
    let n = 0, top = 0;
    stack[top++] = seed; used[seed] = 1;
    let cx = 0, cy = 0, sxx = 0, syy = 0, sxy = 0, ca = Math.cos(2 * ang[seed]), sa = Math.sin(2 * ang[seed]);
    const pts = [];
    while (top) {
      const i = stack[--top];
      const x = i % w, y = (i - x) / w;
      pts.push(i); n++;
      const a = 0.5 * Math.atan2(sa, ca);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = i + dy * w + dx;
        if (!dx && !dy || used[j] || mag[j] < thr * 0.6) continue;
        const xj = x + dx, yj = y + dy;
        if (xj < 2 || yj < 2 || xj >= w - 2 || yj >= h - 2) continue;
        if (adiff(ang[j], a) > tol) continue;
        used[j] = 1;
        stack[top++] = j;
        ca += Math.cos(2 * ang[j]); sa += Math.sin(2 * ang[j]);
      }
      if (n > 20000) break;
    }
    if (n < minLen * 0.8) continue;
    for (const i of pts) { const x = i % w, y = (i - x) / w; cx += x; cy += y; }
    cx /= n; cy /= n;
    for (const i of pts) { const x = i % w - cx, y = (i - (i % w)) / w - cy; sxx += x * x; syy += y * y; sxy += x * y; }
    const tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
    if (l1 / l2 < 60) continue;               // not thin enough
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
    let lo = Infinity, hi = -Infinity;
    for (const i of pts) { const x = i % w - cx, y = (i - (i % w)) / w - cy; const p = x * ux + y * uy; lo = Math.min(lo, p); hi = Math.max(hi, p); }
    const len = hi - lo;
    if (len < minLen) continue;
    const toN = (px, py) => [((px + 0.5) * k) / m.width, ((py + 0.5) * k) / m.height];
    const [x0, y0] = toN(cx + ux * lo, cy + uy * lo), [x1, y1] = toN(cx + ux * hi, cy + uy * hi);
    segs.push({ x0, y0, x1, y1, len });
  }
  return { segs, size: Math.max(w, h) };
}

const MODES = {
  level: { free: { vertical: false, horizontal: false, rotate: true } },
  vertical: { free: { vertical: true, horizontal: false, rotate: true } },
  full: { free: { vertical: true, horizontal: true, rotate: true } },
  auto: { free: { vertical: true, horizontal: false, rotate: true }, limits: { vertical: [-45, 45], rotate: [-10, 10] } },
};

/**
 * Compute the automatic upright for the photo being developed → {vertical, horizontal, rotate, guides, nV, nH} or
 * null when no usable lines were found. mode: auto | level | vertical | full.
 */
export function computeUpright(mode = "auto") {
  const c = dev.current(), eng = dev.getEngine();
  if (!c || !eng) return null;
  // two scales: at half size the soft edges of out-of-focus backgrounds (horizon, poles) become detectable too
  const a = detectSegments(eng), b = detectSegments(eng, WORK / 2);
  const size = a.size || b.size;
  const segs = [...a.segs, ...b.segs.map((s) => ({ ...s, len: s.len * (a.size / Math.max(1, b.size)) }))];
  const zero = { ...(c.settings.geometry || {}), vertical: 0, horizontal: 0, rotate: 0, guides: [] };
  const st = { ...c.settings, geometry: zero };
  const G = geometry(st, c.meta.fullSize, { editCrop: true });
  const sin25 = Math.sin(25 * Math.PI / 180);
  const guides = [];
  let nV = 0, nH = 0;
  for (const s of segs) {
    const [ax, ay] = srcToOut(G, s.x0 * G.W, s.y0 * G.H), [bx, by] = srcToOut(G, s.x1 * G.W, s.y1 * G.H);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const vert = Math.abs(bx - ax) / len < sin25, hor = Math.abs(by - ay) / len < sin25;
    if (!vert && !hor) continue;
    if (vert) nV++; else nH++;
    guides.push({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, w: s.len / size });
  }
  if (!guides.length) return null;
  const level = () => robustLevel(st, c.meta.fullSize, G, guides, size);
  const run = (M) => {
    const r = solve(st, c.meta.fullSize, guides, { free: M.free, limits: M.limits, start: { vertical: 0, horizontal: 0, rotate: 0 },
      robust: Math.sin(6 * Math.PI / 180) ** 2 });
    if (!r) return null;
    const res = { vertical: M.free.vertical ? r.vertical : 0, horizontal: M.free.horizontal ? r.horizontal : 0, rotate: r.rotate, guides, nV, nH };
    res.inliers = inlierShare(st, c.meta.fullSize, guides, res);
    return res;
  };
  // reliability: after the correction a good share of the lines (by length) must really be straight; on scenes
  // without architecture (wood grain, foliage, people) the lines disagree and nothing is changed
  const ok = (r) => r && r.inliers.share >= MIN_SHARE && r.inliers.n >= 3;
  if (mode === "auto") {
    const full = run(MODES.auto);
    if (ok(full)) return full;
    const lev = run(MODES.level);
    if (ok(lev)) return { ...lev, fallback: "level" };
    const rl = level();
    return rl ? { ...rl, nV, nH, fallback: "level" } : null;
  }
  if (mode === "level") {
    const r = run(MODES.level);
    if (ok(r)) return r;
    const rl = level();
    return rl ? { ...rl, nV, nH } : null;
  }
  const r = run(MODES[mode] || MODES.auto);
  if (ok(r)) return r;
  // no consistent verticals: at least level the photo (the toast says so)
  const rl = level();
  return rl ? { ...rl, nV, nH, fallback: "level" } : null;
}

/**
 * Rotation only, robust to scenes without architecture (reeds, branches, people, soft backgrounds): the tilt of each
 * near-horizontal / near-vertical line, folded to ±45°, votes with its length (horizon-like lines count more); the
 * densest cluster of votes wins and only the lines of that cluster are given to the solver. Null when no cluster holds
 * enough line length (then there is really nothing to level on).
 */
function robustLevel(st, fullSize, G, guides, size) {
  const items = guides.map((g) => {
    const [ax, ay] = srcToOut(G, g.x0 * G.W, g.y0 * G.H), [bx, by] = srcToOut(G, g.x1 * G.W, g.y1 * G.H);
    const a = Math.atan2(by - ay, bx - ax) * 180 / Math.PI;
    const d = ((((a + 45) % 90) + 90) % 90) - 45;                 // tilt from the nearest axis, −45…45
    const hor = Math.abs(bx - ax) > Math.abs(by - ay);
    return { g, d, w: g.w * (hor ? 1.5 : 1) };
  }).filter((x) => Math.abs(x.d) <= 12);
  if (!items.length) return null;
  const total = items.reduce((s, x) => s + x.w, 0);
  const score = (c) => items.reduce((s, x) => s + x.w * Math.exp(-(((x.d - c) / 0.4) ** 2)), 0);
  let best = items[0].d, bs = -1;
  for (const x of items) { const sc = score(x.d); if (sc > bs) { bs = sc; best = x.d; } }
  const ins = items.filter((x) => Math.abs(x.d - best) < 0.8);
  const wIn = ins.reduce((s, x) => s + x.w, 0), lenIn = ins.reduce((s, x) => s + x.g.w, 0);
  // enough evidence: a fifth of the votes and line length worth a third of the image side (one long horizon is enough)
  if (wIn < 0.2 * total || lenIn < 0.33) return null;
  const r = solve(st, fullSize, ins.map((x) => x.g), { free: MODES.level.free, start: { vertical: 0, horizontal: 0, rotate: 0 },
    robust: Math.sin(3 * Math.PI / 180) ** 2 });
  if (!r || Math.abs(r.rotate) > 12) return null;
  const res = { vertical: 0, horizontal: 0, rotate: r.rotate, guides: ins.map((x) => x.g), robust: true };
  res.inliers = inlierShare(st, fullSize, res.guides, res);
  return res;
}

const MIN_SHARE = 0.45;
const INLIER = Math.sin(1.5 * Math.PI / 180);

/** Share (by weight) and number of guides that end within 1.5° of vertical / horizontal with the given correction. */
function inlierShare(st, fullSize, guides, v) {
  const G = geometry({ ...st, geometry: { ...st.geometry, vertical: v.vertical, horizontal: v.horizontal, rotate: v.rotate } }, fullSize, { editCrop: true });
  let wIn = 0, wAll = 0, n = 0;
  for (const g of guides) {
    const [ax, ay] = srcToOut(G, g.x0 * G.W, g.y0 * G.H), [bx, by] = srcToOut(G, g.x1 * G.W, g.y1 * G.H);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const d = Math.min(Math.abs(bx - ax), Math.abs(by - ay)) / len;
    wAll += g.w;
    if (d < INLIER) { wIn += g.w; n++; }
  }
  return { share: +(wIn / Math.max(wAll, 1e-9)).toFixed(3), n };
}

/** Apply an automatic upright (one history step). Returns the result or null. "off" resets the three values. */
export function applyUpright(mode) {
  const c = dev.current();
  if (!c) return null;
  const geo = { ...(c.settings.geometry || {}) };
  if (mode === "off") {
    dev.set({ geometry: { ...geo, vertical: 0, horizontal: 0, rotate: 0, upright: "off" } }, true);
    return { vertical: 0, horizontal: 0, rotate: 0 };
  }
  const r = computeUpright(mode);
  if (!r) return null;
  dev.set({ geometry: { ...geo, vertical: r.vertical, horizontal: r.horizontal, rotate: r.rotate, guides: [], upright: mode } }, true);
  return r;
}
