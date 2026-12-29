// BagBridge 3 — tone curves: monotone cubic interpolation (Fritsch–Carlson, no overshoot) and the 256-entry table the
// GPU samples. Settings use the 2.x keys: rgbCurve (master), rCurve, gCurve, bCurve, lumaCurve = [[x, y], ...] in 0..1.
// (Phase 6, written by Claude.)

export const CURVE_KEYS = ["rgbCurve", "rCurve", "gCurve", "bCurve", "lumaCurve"];
const IDENTITY = [[0, 0], [1, 1]];

export function isIdentity(pts) {
  return !Array.isArray(pts) || pts.length < 2 || pts.every(([x, y]) => Math.abs(x - y) < 1e-4);
}

function clean(pts) {
  const p = (Array.isArray(pts) && pts.length >= 2 ? pts : IDENTITY)
    .map(([x, y]) => [Math.min(1, Math.max(0, Number(x) || 0)), Math.min(1, Math.max(0, Number(y) || 0))])
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const q of p) if (!out.length || q[0] - out[out.length - 1][0] > 1e-4) out.push(q);
  return out.length >= 2 ? out : IDENTITY;
}

/** Returns f(x) for a curve given by control points. */
export function curveFn(points) {
  const p = clean(points);
  const n = p.length;
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/** 256×RGBA table: rgb = channel curve applied after the master curve, a = luma curve. null when all identity. */
/** pre: base curve applied first (the "As the camera" profile), or null. */
export function curveTable(s, pre = null) {
  if (!pre && CURVE_KEYS.every((k) => isIdentity(s[k]))) return null;
  const master = curveFn(s.rgbCurve), r = curveFn(s.rCurve), g = curveFn(s.gCurve), b = curveFn(s.bCurve), l = curveFn(s.lumaCurve);
  const out = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const x = i / 255, mx = master(pre ? pre(x) : x);
    out[i * 4] = r(mx);
    out[i * 4 + 1] = g(mx);
    out[i * 4 + 2] = b(mx);
    out[i * 4 + 3] = l(x);
  }
  return out;
}
