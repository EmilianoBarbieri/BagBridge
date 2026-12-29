// BagBridge 3 — white balance: temperature (K) and tint ↔ camera channel multipliers (phase 5, Claude).
// The illuminant chromaticity comes from the Planckian locus (Kim et al. cubic fit); tint moves it perpendicular to
// the locus in CIE 1960 uv (+ = the light was greener → the picture gets more magenta). Multipliers are
// 1 / (XYZ→camera · illuminant), normalised to green = 1, exactly what the sensor needs to render that light neutral.

const TINT_DUV = 0.0004;          // Δuv per tint unit (±100 → ±0.04)

export function planckXY(T) {
  T = Math.max(1667, Math.min(25000, T));
  const t1 = 1e3 / T, t2 = t1 * t1, t3 = t2 * t1;
  const x = T <= 4000 ? -0.2661239 * t3 - 0.2343589 * t2 + 0.8776956 * t1 + 0.179910
    : -3.0258469 * t3 + 2.1070379 * t2 + 0.2226347 * t1 + 0.240390;
  const x2 = x * x, x3 = x2 * x;
  const y = T <= 2222 ? -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683
    : T <= 4000 ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
      : 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

const xyToUv = ([x, y]) => { const d = -2 * x + 12 * y + 3; return [4 * x / d, 6 * y / d]; };
const uvToXy = ([u, v]) => { const d = 2 * u - 8 * v + 4; return [3 * u / d, 2 * v / d]; };

/** Chromaticity of temperature T with tint. */
export function illuminantXY(T, tint) {
  const uv = xyToUv(planckXY(T));
  const uv2 = xyToUv(planckXY(T * 1.01));
  let nu = -(uv2[1] - uv[1]), nv = uv2[0] - uv[0];          // normal to the locus
  const len = Math.hypot(nu, nv) || 1;
  nu /= len; nv /= len;
  if (nv < 0) { nu = -nu; nv = -nv; }                       // + points towards green (higher v)
  const d = tint * TINT_DUV;
  return uvToXy([uv[0] + nu * d, uv[1] + nv * d]);
}

/** Camera multipliers [r, 1, b] for an illuminant; xyzToCam is a row-major 3×3 matrix. */
export function multipliers(xyzToCam, T, tint) {
  const [x, y] = illuminantXY(T, tint);
  const X = x / y, Z = (1 - x - y) / y;
  const cam = xyzToCam.map((r) => r[0] * X + r[1] + r[2] * Z);
  const g = 1 / cam[1];
  return [g === 0 ? 1 : (1 / cam[0]) / g, 1, (1 / cam[2]) / g];
}

/** Temperature and tint that reproduce the given multipliers (search on a mired grid, then refined). */
export function estimate(xyzToCam, mult) {
  const err = (T, tint) => {
    const m = multipliers(xyzToCam, T, tint);
    return Math.log(m[0] / mult[0]) ** 2 + Math.log(m[2] / mult[2]) ** 2;
  };
  let best = { T: 5500, tint: 0, e: Infinity };
  for (let mired = 40; mired <= 500; mired += 5) {
    for (let tint = -100; tint <= 100; tint += 5) {
      const e = err(1e6 / mired, tint);
      if (e < best.e) best = { T: 1e6 / mired, tint, e };
    }
  }
  let stepM = 2.5, stepT = 2.5;
  for (let i = 0; i < 40; i++) {
    const m0 = 1e6 / best.T;
    for (const [dm, dt] of [[stepM, 0], [-stepM, 0], [0, stepT], [0, -stepT]]) {
      const T = 1e6 / Math.max(30, m0 + dm), tint = Math.max(-150, Math.min(150, best.tint + dt));
      const e = err(T, tint);
      if (e < best.e) best = { T, tint, e };
    }
    stepM *= 0.75; stepT *= 0.75;
  }
  return { kelvin: Math.round(best.T), tint: Math.round(best.tint * 10) / 10 };
}
