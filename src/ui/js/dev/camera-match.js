// BagBridge 3 — "As the camera" base profile (written by Claude, 2026-12-29).
// The thumbnails and the first picture in the viewer are the JPEG the camera saved inside the RAW; BagBridge's own
// development is more neutral (and darker), so the photo seemed to "change profile" a moment after opening. This
// profile measures the camera JPEG against BagBridge's standard rendering of the same RAW and stores a tone curve
// (17 points, encoded sRGB) + a saturation change in settings.cameraProfile.match, so the development starts where
// the camera preview was. Histogram matching of the luminance: no alignment needed (camera previews may be cropped
// a little differently), two rounds (curve → measure again → correct the curve and the saturation).
// 2026-12-29 (second version): the curve alone left hue shifts (warmer D810 JPEG, Fuji greens), per-colour
// saturation and the lens vignetting the camera corrects in its JPEG. After the curve, the JPEG is aligned on the
// rendering (scale + shift: in-camera distortion correction, slightly different framing) and two more things are
// fitted on the aligned pixels of the smooth areas:
//  - vig: radial gain in EV (a·r² + b·r⁴, r = distance from the centre / half diagonal), applied in the linear
//         development (base pass) only while no Lensfun vignetting correction is on;
//  - lut: residual colour table, 9×9×9 nodes on encoded sRGB, applied just before the tone curve (smoothness of first
//         and second differences + a pull towards zero: colours missing in the photo stay as they were).
// Local tone mapping of the cameras (Sony DRO, Nikon Active D-Lighting, Fuji D-Range) cannot be matched by a global
// profile: only its average effect is.

const N = 17;
const SIDE = 256;

/** Monotone function from the 17 points (linear between them). */
export function matchFn(pts, strength = 1) {
  if (!Array.isArray(pts) || pts.length !== N) return null;
  const k = Math.max(0, Math.min(1, strength));
  return (x) => {
    const c = Math.max(0, Math.min(1, x)) * (N - 1), i = Math.min(N - 2, Math.floor(c)), f = c - i;
    const y = pts[i] + (pts[i + 1] - pts[i]) * f;
    return x + (y - x) * k;
  };
}

function lumHist(data) {
  const h = new Float64Array(256);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    h[Math.min(255, Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]))]++;
    n++;
  }
  const cdf = new Float64Array(256);
  let acc = 0;
  for (let i = 0; i < 256; i++) { acc += h[i]; cdf[i] = acc / Math.max(1, n); }
  return { h, cdf };
}

/** Value of `ref` at quantile q (interpolated between bins). */
function quantile(cdf, q) {
  if (q <= cdf[0]) return 0;
  for (let i = 1; i < 256; i++) {
    if (cdf[i] >= q) {
      const a = cdf[i - 1], b = cdf[i];
      return (i - 1 + (b > a ? (q - a) / (b - a) : 0)) / 255;
    }
  }
  return 1;
}

/** Curve (17 points) that maps the luminance distribution of `src` onto the one of `ref`. */
function histMatch(src, ref) {
  const S = lumHist(src), R = lumHist(ref);
  // range where the source has data: outside it, go back to the identity smoothly
  let lo = 0, hi = 255;
  while (lo < 255 && S.cdf[lo] < 0.002) lo++;
  while (hi > 0 && S.cdf[hi - 1] > 0.998) hi--;
  const pts = new Array(N);
  for (let i = 0; i < N; i++) {
    const x = i / (N - 1), b = Math.round(x * 255);
    let y;
    if (b < lo) y = null;
    else if (b > hi) y = null;
    else y = quantile(R.cdf, (S.cdf[Math.max(0, b - 1)] + S.cdf[b]) / 2);
    pts[i] = y;
  }
  // fill the ends: towards (0, 0) and (1, 1)
  const first = pts.findIndex((v) => v != null), last = N - 1 - pts.slice().reverse().findIndex((v) => v != null);
  if (first < 0) return null;
  for (let i = 0; i < first; i++) pts[i] = pts[first] * (i / Math.max(1, first));
  for (let i = last + 1; i < N; i++) { const x0 = last / (N - 1), x = i / (N - 1); pts[i] = pts[last] + (1 - pts[last]) * (x - x0) / Math.max(1e-6, 1 - x0); }
  // smooth a little, keep it monotone, limit the slopes (a preview is never so different from the RAW)
  const sm = pts.map((v, i) => (i === 0 || i === N - 1 ? v : 0.25 * pts[i - 1] + 0.5 * v + 0.25 * pts[i + 1]));
  sm[0] = Math.max(0, Math.min(0.12, sm[0]));
  sm[N - 1] = Math.max(0.85, Math.min(1, sm[N - 1]));
  const step = 1 / (N - 1);
  for (let i = 1; i < N; i++) sm[i] = Math.max(sm[i - 1] + step * 0.15, Math.min(sm[i - 1] + step * 4, sm[i]));
  return sm.map((v) => Math.max(0, Math.min(1, +v.toFixed(4))));
}

function compose(a, b) {           // b ∘ a
  const fa = matchFn(a), fb = matchFn(b);
  return a.map((_, i) => +fb(fa(i / (N - 1))).toFixed(4));
}

function chroma(data) {
  let t = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const mx = Math.max(data[i], data[i + 1], data[i + 2]), mn = Math.min(data[i], data[i + 1], data[i + 2]);
    if (mx < 12 || mn > 245) continue;      // near black / white: no reliable colour
    t += mx - mn; n++;
  }
  return n ? t / n : 0;
}

function imageOf(url) {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  return img.decode().then(() => img);
}

function pixelsOf(img, w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

function previewPixels(img) {
  const k = Math.min(1, SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  return pixelsOf(img, Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)));
}

// ------------------------------------------------------------------ alignment, weights, vignetting, colour table
const FIT_SIDE = 400;
export const LUT_N = 9;
const LUT_Q = 4096;                 // stored residuals: int16 / LUT_Q
const LUT_MAX = 0.35;               // residuals are limited to ±LUT_MAX
/** Version of the measurement: photos measured with an older one are measured again when the profile is chosen. */
export const MATCH_VERSION = 2;
const MIN_CORR = 0.6;               // gradient correlation needed to trust the alignment
const REG = { l1: 3e-5, l2: 1e-3, mu: 3e-4 };   // tuned on the test RAWs (fit on one half, check on the other)

const dec8 = (v) => { const e = v / 255; return e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4); };
const DEC8 = Float32Array.from({ length: 256 }, (_, i) => dec8(i));

function grayOf(d, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 765;
  return g;
}
function blur121(g, w, h) {           // separable [1 2 1] / 4, twice (≈ Gaussian σ 1)
  let a = g, b = new Float32Array(w * h);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, l = x > 0 ? i - 1 : i, r = x < w - 1 ? i + 1 : i;
      b[i] = (a[l] + 2 * a[i] + a[r]) / 4;
    }
    const c = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, u = y > 0 ? i - w : i, dn = y < h - 1 ? i + w : i;
      c[i] = (b[u] + 2 * b[i] + b[dn]) / 4;
    }
    a = c;
  }
  return a;
}
function gradMag(g, w, h) {
  const o = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    o[i] = Math.hypot((g[i + 1] - g[i - 1]) / 2, (g[i + w] - g[i - w]) / 2);
  }
  return o;
}
function bil(a, w, h, x, y) {
  x = Math.max(0, Math.min(w - 1.001, x)); y = Math.max(0, Math.min(h - 1.001, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (a[i] * (1 - fx) + a[i + 1] * fx) * (1 - fy) + (a[i + w] * (1 - fx) + a[i + w + 1] * fx) * fy;
}

/** Scale + shift that maps the rendering's pixels onto the JPEG's: x_jpeg = (x − cx)·s + cx + dx. */
function align(dJ, dC, w, h) {
  const gJ = gradMag(blur121(grayOf(dJ, w, h), w, h), w, h), gC = gradMag(blur121(grayOf(dC, w, h), w, h), w, h);
  const cx = (w - 1) / 2, cy = (h - 1) / 2, m = Math.round(0.03 * Math.max(w, h)) + 2;
  const err = (s, dx, dy, step) => {
    let e = 0, n = 0;
    for (let y = m; y < h - m; y += step) for (let x = m; x < w - m; x += step) {
      e += Math.abs(bil(gJ, w, h, (x - cx) * s + cx + dx, (y - cy) * s + cy + dy) - gC[y * w + x]); n++;
    }
    return e / Math.max(1, n);
  };
  let best = { s: 1, dx: 0, dy: 0, e: err(1, 0, 0, 3) };
  const e0 = best.e;
  for (let s = 0.96; s <= 1.0401; s += 0.01) for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
    const e = err(s, dx, dy, 3);
    if (e < best.e) best = { s, dx, dy, e };
  }
  const c = { ...best };
  best.e = err(c.s, c.dx, c.dy, 2);
  for (let s = c.s - 0.0075; s <= c.s + 0.0076; s += 0.0025) for (let dy = c.dy - 1; dy <= c.dy + 1.001; dy += 0.25)
    for (let dx = c.dx - 1; dx <= c.dx + 1.001; dx += 0.25) {
      const e = err(s, dx, dy, 2);
      if (e < best.e) best = { s, dx, dy, e };
    }
  // correlation of the two gradient images at the best alignment: a JPEG of another framing or picture scores low
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, k = 0;
  for (let y = m; y < h - m; y += 2) for (let x = m; x < w - m; x += 2) {
    const a = bil(gJ, w, h, (x - cx) * best.s + cx + best.dx, (y - cy) * best.s + cy + best.dy), b = gC[y * w + x];
    sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b; k++;
  }
  const cov = sab / k - (sa / k) * (sb / k), va = saa / k - (sa / k) ** 2, vb = sbb / k - (sb / k) ** 2;
  return { ...best, e0, corr: va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0 };
}

/** JPEG resampled onto the rendering (linear-light RGB 0..1 in encoded sRGB), + the weights of reliable pixels. */
function alignedRef(dJ, dC, w, h, A) {
  const n = w * h, J = new Float32Array(n * 3), W = new Float32Array(n);
  const cx = (w - 1) / 2, cy = (h - 1) / 2, m = Math.round(0.03 * Math.max(w, h)) + 2;
  const ch = [0, 1, 2].map((c) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = dJ[i * 4 + c] / 255; return a; });
  const g = gradMag(blur121(grayOf(dC, w, h), w, h), w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, xs = (x - cx) * A.s + cx + A.dx, ys = (y - cy) * A.s + cy + A.dy;
    let mx = 0;
    for (let c = 0; c < 3; c++) { const v = bil(ch[c], w, h, xs, ys); J[i * 3 + c] = v; mx = Math.max(mx, v); }
    const inside = x >= m && y >= m && x < w - m && y < h - m && xs >= 1 && ys >= 1 && xs < w - 2 && ys < h - 2;
    const mc = Math.max(dC[i * 4], dC[i * 4 + 1], dC[i * 4 + 2]) / 255;
    W[i] = inside && mx < 0.985 && mc < 0.985 ? Math.exp(-((g[i] / 0.03) ** 2)) : 0;
  }
  return { J, W };
}

/** Radial gain (EV) that takes the rendering's luminance to the JPEG's: [a, b] for a·r² + b·r⁴, or null. */
function fitVignette(J, W, dC, w, h) {
  const cx = (w - 1) / 2, cy = (h - 1) / 2, R2 = cx * cx + cy * cy;
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0], v = [0, 0, 0];
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, wt = W[i];
    if (wt < 0.3) continue;
    const lJ = 0.2126 * dec8(J[i * 3] * 255) + 0.7152 * dec8(J[i * 3 + 1] * 255) + 0.0722 * dec8(J[i * 3 + 2] * 255);
    const lC = 0.2126 * DEC8[dC[i * 4]] + 0.7152 * DEC8[dC[i * 4 + 1]] + 0.0722 * DEC8[dC[i * 4 + 2]];
    if (lJ < 0.01 || lC < 0.01) continue;
    const r2 = ((x - cx) ** 2 + (y - cy) ** 2) / R2, f = [1, r2, r2 * r2], t = Math.log2(lJ / lC);
    for (let a = 0; a < 3; a++) { v[a] += wt * f[a] * t; for (let b = 0; b < 3; b++) M[a * 3 + b] += wt * f[a] * f[b]; }
    n++;
  }
  if (n < 500) return null;
  const s = solve3(M, v);
  if (!s) return null;
  const a = Math.max(-1.5, Math.min(1.5, s[1])), b = Math.max(-1.5, Math.min(1.5, s[2]));
  // keep it only when the corners really differ (> 0.08 EV) and the shape is a fall-off, not a bump in the middle
  const mid = a * 0.25 + b * 0.0625, corner = a + b;
  if (Math.abs(corner) < 0.08 || Math.abs(mid) > Math.abs(corner) * 0.8) return null;
  return [a, b];
}
function solve3(M, v) {
  const a = M.slice(), b = v.slice();
  for (let i = 0; i < 3; i++) {
    let p = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(a[r * 3 + i]) > Math.abs(a[p * 3 + i])) p = r;
    if (Math.abs(a[p * 3 + i]) < 1e-12) return null;
    for (let c = 0; c < 3; c++) [a[i * 3 + c], a[p * 3 + c]] = [a[p * 3 + c], a[i * 3 + c]];
    [b[i], b[p]] = [b[p], b[i]];
    for (let r = 0; r < 3; r++) if (r !== i) {
      const f = a[r * 3 + i] / a[i * 3 + i];
      for (let c = 0; c < 3; c++) a[r * 3 + c] -= f * a[i * 3 + c];
      b[r] -= f * b[i];
    }
  }
  return [b[0] / a[0], b[1] / a[4], b[2] / a[8]];
}

/** Inverse of the monotone 17-point curve, as a function. */
function inverseFn(pts) {
  const f = matchFn(pts), T = 2048, xs = new Float32Array(T + 1);
  for (let i = 0; i <= T; i++) xs[i] = f(i / T);
  return (y) => {
    if (y <= xs[0]) return 0;
    if (y >= xs[T]) return 1;
    let lo = 0, hi = T;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= y) lo = mid; else hi = mid; }
    const d = xs[hi] - xs[lo];
    return (lo + (d > 0 ? (y - xs[lo]) / d : 0)) / T;
  };
}

/**
 * Residual colour table: X (rendering without the curve, encoded sRGB) + R(X) ≈ Y. Weighted least squares with
 * smoothness; returns Float32Array(N³·3) in texture order (red fastest) or null.
 */
function fitLut(dX, Y, W, n) {
  const N = LUT_N, K = N * N * N, M = new Float64Array(K * K), rhs = [new Float64Array(K), new Float64Array(K), new Float64Array(K)];
  const id = (r, g, b) => (b * N + g) * N + r;         // texture order: red fastest
  let sw = 0;
  const ci = new Int32Array(8), cw = new Float64Array(8);
  for (let i = 0; i < n; i++) {
    const wt = W[i];
    if (wt < 0.05) continue;
    const x = [dX[i * 4] / 255, dX[i * 4 + 1] / 255, dX[i * 4 + 2] / 255];
    const q = x.map((v) => Math.max(0, Math.min(1, v)) * (N - 1)), i0 = q.map((v) => Math.min(N - 2, Math.floor(v))), f = q.map((v, k) => v - i0[k]);
    let k = 0;
    for (let db = 0; db < 2; db++) for (let dg = 0; dg < 2; dg++) for (let dr = 0; dr < 2; dr++) {
      ci[k] = id(i0[0] + dr, i0[1] + dg, i0[2] + db);
      cw[k] = (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]);
      k++;
    }
    for (let a = 0; a < 8; a++) {
      const wa = wt * cw[a], ra = ci[a] * K;
      if (wa === 0) continue;
      for (let b = 0; b < 8; b++) M[ra + ci[b]] += wa * cw[b];
      for (let c = 0; c < 3; c++) rhs[c][ci[a]] += wa * (Y[i * 3 + c] - x[c]);
    }
    sw += wt;
  }
  if (sw < 200) return null;
  for (let i = 0; i < K * K; i++) M[i] /= sw;
  for (let c = 0; c < 3; c++) for (let i = 0; i < K; i++) rhs[c][i] /= sw;
  const addStencil = (idx, co, lam) => {
    for (let a = 0; a < idx.length; a++) for (let b = 0; b < idx.length; b++) M[idx[a] * K + idx[b]] += lam * co[a] * co[b];
  };
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (const [ur, ug, ub] of axes) {
      if (r + ur < N && g + ug < N && b + ub < N) addStencil([id(r, g, b), id(r + ur, g + ug, b + ub)], [1, -1], REG.l1);
      if (r + 2 * ur < N && g + 2 * ug < N && b + 2 * ub < N)
        addStencil([id(r, g, b), id(r + ur, g + ug, b + ub), id(r + 2 * ur, g + 2 * ug, b + 2 * ub)], [1, -2, 1], REG.l2);
    }
    M[id(r, g, b) * (K + 1)] += REG.mu;
  }
  // Cholesky (M is symmetric positive definite thanks to mu)
  for (let j = 0; j < K; j++) {
    let d = M[j * K + j];
    for (let k = 0; k < j; k++) d -= M[j * K + k] * M[j * K + k];
    if (d <= 0) return null;
    d = Math.sqrt(d);
    M[j * K + j] = d;
    for (let i = j + 1; i < K; i++) {
      let s = M[i * K + j];
      for (let k = 0; k < j; k++) s -= M[i * K + k] * M[j * K + k];
      M[i * K + j] = s / d;
    }
  }
  const out = new Float32Array(K * 3);
  for (let c = 0; c < 3; c++) {
    const z = rhs[c];
    for (let i = 0; i < K; i++) { let s = z[i]; for (let k = 0; k < i; k++) s -= M[i * K + k] * z[k]; z[i] = s / M[i * K + i]; }
    for (let i = K - 1; i >= 0; i--) { let s = z[i]; for (let k = i + 1; k < K; k++) s -= M[k * K + i] * z[k]; z[i] = s / M[i * K + i]; }
    for (let i = 0; i < K; i++) out[i * 3 + c] = Math.max(-LUT_MAX, Math.min(LUT_MAX, z[i]));
  }
  return out;
}

/** Residual table ⇄ compact string for the settings (int16 little endian, base64). */
export function encodeLut(r) {
  const q = new Int16Array(r.length);
  for (let i = 0; i < r.length; i++) q[i] = Math.round(r[i] * LUT_Q);
  const b = new Uint8Array(q.buffer);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
const lutCache = new Map();
/** {size, data} for the engine's 3D texture (residuals), or null. */
export function decodeLut(lut) {
  if (!lut || typeof lut.d !== "string" || (lut.n || LUT_N) !== LUT_N) return null;
  if (lutCache.has(lut.d)) return lutCache.get(lut.d);
  let res = null;
  try {
    const s = atob(lut.d), b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    const K3 = LUT_N ** 3 * 3;
    if (b.length === K3 * 2) {
      const q = new Int16Array(b.buffer), data = new Float32Array(K3);
      for (let i = 0; i < K3; i++) data[i] = q[i] / LUT_Q;
      res = { size: LUT_N, data };
    }
  } catch { res = null; }
  if (lutCache.size > 32) lutCache.clear();
  lutCache.set(lut.d, res);
  return res;
}

/** Mean OKLab distance ×100 between the aligned JPEG and a rendering, on the reliable pixels (for the tests). */
function deltaE(J, W, d, n) {
  const lab = (r, g, b) => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  let t = 0, sw = 0;
  for (let i = 0; i < n; i++) {
    if (W[i] < 0.5) continue;
    const a = lab(dec8(J[i * 3] * 255), dec8(J[i * 3 + 1] * 255), dec8(J[i * 3 + 2] * 255)), b = lab(DEC8[d[i * 4]], DEC8[d[i * 4 + 1]], DEC8[d[i * 4 + 2]]);
    t += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 100; sw++;
  }
  return sw ? +(t / sw).toFixed(2) : null;
}

const IDENT = Array.from({ length: N }, (_, i) => +(i / (N - 1)).toFixed(4));

/**
 * Measure the match. render(settings, side) must set the engine parameters for `settings` and return
 * engine.snapshot(side). Returns {pts, sat, vig?, lut?, err?} or null when the preview cannot be read.
 */
export async function measureMatch(previewUrl, settings, render) {
  let img, ref;
  try { img = await imageOf(previewUrl); ref = previewPixels(img); } catch { return null; }
  const base = { ...settings, cameraProfile: { profile: "standard", strength: 100 } };
  const prof = (match) => ({ ...base, cameraProfile: { profile: "camera", strength: 100, match } });
  const s0 = render(base, SIDE).data;
  const c1 = histMatch(s0, ref);
  if (!c1) return null;
  const cRef = chroma(ref);
  let sat = 0;
  const try1 = render(prof({ pts: c1, sat: 0 }), SIDE).data;
  const cr1 = chroma(try1);
  sat = cr1 > 1 ? Math.max(-0.4, Math.min(0.8, cRef / cr1 - 1)) : 0;
  // second round: residual luminance difference and saturation
  const try2 = render(prof({ pts: c1, sat }), SIDE).data;
  const c2 = histMatch(try2, ref);
  const pts = c2 ? compose(c1, c2) : c1;
  const cr2 = chroma(try2);
  if (cr2 > 1) sat = Math.max(-0.4, Math.min(0.8, (1 + sat) * (cRef / cr2) - 1));
  sat = +sat.toFixed(3);
  const res = { v: MATCH_VERSION, pts, sat };

  // aligned fit: vignetting and residual colour table
  try {
    const C1 = render(prof(res), FIT_SIDE), w = C1.w, h = C1.h, n = w * h;
    const dJ = pixelsOf(img, w, h);
    // the camera JPEG must show the same picture: same shape (a 1:1 or 16:9 in-camera crop is not) and good alignment
    if (Math.abs(Math.log((img.naturalWidth / img.naturalHeight) / (w / h))) > 0.03) throw new Error("preview of another shape");
    const A = align(dJ, C1.data, w, h);
    if (!(A.corr >= MIN_CORR)) throw new Error(`preview not aligned (${A.corr.toFixed(2)})`);
    const { J, W } = alignedRef(dJ, C1.data, w, h, A);
    const inv = inverseFn(pts), Y = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) Y[i] = inv(J[i]);
    const err = { curve: deltaE(J, W, C1.data, n) };
    let vig = fitVignette(J, W, C1.data, w, h);
    const fitWith = (v) => {
      const X = render(prof({ pts: IDENT, sat, ...(v ? { vig: v } : {}) }), FIT_SIDE).data;
      return fitLut(X, Y, W, n);
    };
    let lut = fitWith(vig);
    if (lut) {
      // vignetting again with the colour table in place (the table removes tone differences that looked radial)
      const C2 = render(prof({ pts, sat, ...(vig ? { vig } : {}), lut: { n: LUT_N, d: encodeLut(lut) } }), FIT_SIDE).data;
      const dv = fitVignette(J, W, C2, w, h);
      if (dv) {
        vig = vig ? [vig[0] + dv[0], vig[1] + dv[1]] : dv;
        vig = vig.map((v) => Math.max(-1.5, Math.min(1.5, v)));
        lut = fitWith(vig) || lut;
      }
    }
    if (vig) res.vig = vig.map((v) => +v.toFixed(3));
    if (lut) res.lut = { n: LUT_N, d: encodeLut(lut) };
    const fin = render(prof(res), FIT_SIDE).data;
    err.final = deltaE(J, W, fin, n);
    // never worse than the curve alone
    if (err.final != null && err.curve != null && err.final > err.curve) { delete res.lut; delete res.vig; err.final = err.curve; }
    res.err = err;
    res.align = [+A.s.toFixed(4), +A.dx.toFixed(2), +A.dy.toFixed(2), +A.corr.toFixed(3)];
  } catch (e) { console.info("camera match: curve only —", e && e.message); }
  return res;
}
