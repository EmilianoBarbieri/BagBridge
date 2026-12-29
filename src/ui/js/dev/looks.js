// BagBridge 3 — base profiles, film simulations and user .cube LUTs (phase 6, written by Claude).
//
// Film simulations keep the parameters of BagBridge 2.x (g: per-channel gamma, sh/hi: shadow/highlight tints,
// t: [contrast, saturation, black lift, mono], bw: mono channel weights) under our OWN names: no film or camera
// trademarks. 2.x presets are mapped automatically (LEGACY_FILMS). A look is baked into a 33³ 3D table for the GPU,
// the same path used by user .cube files.

export const PROFILES = ["camera", "standard", "neutral", "vivid", "portrait", "landscape", "mono"];

/** Base profile → modifiers of the base look (scaled by strength 0..1). */
export function profileMods(id, strength = 1) {
  const k = Math.max(0, Math.min(1, strength));
  const m = {
    standard: { contrast: 0, saturation: 0 },
    neutral: { contrast: -0.12, saturation: -0.12 },
    vivid: { contrast: 0.08, saturation: 0.2 },
    portrait: { contrast: -0.04, saturation: -0.05, ce: { orange: [0, -12, 4], red: [0, -6, 0] } },
    landscape: { contrast: 0.06, saturation: 0.08, ce: { green: [0, 18, 0], blue: [0, 14, -4], cyan: [0, 10, 0] } },
    mono: { contrast: 0.06, saturation: 0, mono: true },
  }[id] || { contrast: 0, saturation: 0 };
  const ce = {};
  for (const [band, v] of Object.entries(m.ce || {})) ce[band] = v.map((x) => x * k);
  return { contrast: m.contrast * k, saturation: m.saturation * k, mono: !!m.mono && k > 0, ce };
}

export const FILM_GROUPS = {
  negative: ["portrait160", "portrait400", "portrait800", "gold200", "color200", "everyday400", "saturated100", "negative100",
    "neg_classic", "neg_pastel400", "neg_common400"],
  slide: ["slide_std100", "slide_vivid50", "slide_vivid100", "slide_soft", "slide_e6_100", "slide_classic64", "chrome_doc"],
  cinema: ["cine_day250", "cine_tungsten500", "cine_night800", "cine_soft"],
  mono: ["mono_fine100", "mono_classic400", "mono_modern100", "mono_medium125", "mono_slow50", "mono_reportage400",
    "mono_tabular400", "mono_euro100"],
  creative: ["instant_integral", "lomo400"],
};

export const FILMS = {
  portrait160: { g: [0.985, 0.995, 1.018], sh: [0.018, 0.012, 0.006], hi: [0.012, 0.008, -0.004], t: [0.96, 0.91, 0.020, 0] },
  portrait400: { g: [0.965, 0.990, 1.035], sh: [0.028, 0.018, 0.008], hi: [0.018, 0.010, -0.008], t: [0.98, 0.94, 0.026, 0] },
  portrait800: { g: [0.950, 0.985, 1.045], sh: [0.032, 0.020, 0.006], hi: [0.024, 0.014, -0.010], t: [1.04, 1.05, 0.024, 0] },
  gold200: { g: [0.940, 0.985, 1.085], sh: [0.024, 0.014, -0.012], hi: [0.030, 0.018, -0.018], t: [1.10, 1.10, 0.012, 0] },
  color200: { g: [0.955, 0.980, 1.090], sh: [0.026, 0.022, -0.006], hi: [0.026, 0.018, -0.016], t: [1.05, 1.02, 0.025, 0] },
  everyday400: { g: [0.960, 1.005, 0.985], sh: [0.005, 0.008, 0.022], hi: [0.022, 0.012, -0.012], t: [1.14, 1.14, 0.010, 0] },
  saturated100: { g: [0.950, 1.015, 0.990], sh: [0.008, -0.004, 0.012], hi: [0.016, 0.004, -0.006], t: [1.18, 1.24, 0.004, 0] },
  negative100: { g: [0.970, 0.992, 1.030], sh: [0.018, 0.012, 0.004], hi: [0.018, 0.012, -0.008], t: [1.04, 1.02, 0.014, 0] },
  slide_e6_100: { g: [1.015, 0.998, 0.960], sh: [-0.012, 0.004, 0.028], hi: [-0.004, 0.004, 0.012], t: [1.15, 1.08, 0.000, 0] },
  slide_classic64: { g: [0.945, 0.995, 1.055], sh: [0.012, -0.006, 0.008], hi: [0.024, 0.014, -0.016], t: [1.22, 1.12, -0.006, 0] },
  cine_day250: { g: [0.980, 0.995, 1.020], sh: [-0.014, 0.010, 0.022], hi: [0.020, 0.010, -0.010], t: [1.02, 0.95, 0.022, 0] },
  cine_tungsten500: { g: [1.025, 0.995, 0.945], sh: [-0.022, 0.016, 0.044], hi: [0.026, 0.010, -0.012], t: [1.06, 0.96, 0.018, 0] },
  cine_night800: { g: [1.010, 0.995, 0.940], sh: [-0.024, 0.024, 0.056], hi: [0.052, 0.018, -0.024], t: [1.12, 1.06, 0.014, 0] },
  slide_std100: { g: [0.995, 0.995, 0.990], sh: [-0.004, 0.002, 0.010], hi: [0.006, 0.006, 0.004], t: [1.08, 1.06, 0.004, 0] },
  slide_vivid50: { g: [0.975, 0.965, 0.965], sh: [0.008, 0.004, 0.014], hi: [0.012, 0.008, 0.006], t: [1.22, 1.32, 0.000, 0] },
  slide_vivid100: { g: [0.960, 0.975, 0.985], sh: [0.012, 0.002, 0.010], hi: [0.018, 0.008, -0.004], t: [1.18, 1.26, 0.002, 0] },
  chrome_doc: { g: [0.985, 1.010, 1.020], sh: [-0.010, 0.006, 0.020], hi: [0.014, 0.006, -0.012], t: [1.10, 0.80, 0.012, 0] },
  neg_classic: { g: [0.955, 1.015, 1.010], sh: [-0.022, 0.018, 0.016], hi: [0.026, 0.008, -0.014], t: [1.20, 0.92, 0.008, 0] },
  neg_pastel400: { g: [1.015, 0.980, 0.985], sh: [-0.006, 0.024, 0.022], hi: [0.010, 0.012, 0.006], t: [0.94, 0.92, 0.032, 0] },
  neg_common400: { g: [1.005, 0.972, 1.010], sh: [-0.014, 0.024, 0.012], hi: [0.016, 0.010, -0.008], t: [1.08, 1.06, 0.016, 0] },
  cine_soft: { g: [0.995, 1.000, 1.005], sh: [-0.008, 0.010, 0.016], hi: [0.008, 0.006, -0.006], t: [0.86, 0.72, 0.038, 0] },
  slide_soft: { g: [0.985, 0.995, 1.010], sh: [0.012, 0.008, 0.008], hi: [0.010, 0.006, 0.000], t: [0.95, 1.04, 0.018, 0] },
  mono_fine100: { t: [1.18, 0, 0.004, 1], bw: [0.28, 0.62, 0.10] },
  mono_classic400: { t: [0.96, 0, 0.036, 1], bw: [0.32, 0.54, 0.14] },
  mono_modern100: { t: [1.12, 0, 0.008, 1], bw: [0.30, 0.58, 0.12] },
  mono_medium125: { t: [1.04, 0, 0.018, 1], bw: [0.34, 0.54, 0.12] },
  mono_slow50: { t: [1.26, 0, -0.005, 1], bw: [0.26, 0.60, 0.14] },
  mono_reportage400: { t: [1.30, 0, 0.006, 1], bw: [0.36, 0.50, 0.14] },
  mono_tabular400: { t: [1.08, 0, 0.012, 1], bw: [0.30, 0.59, 0.11] },
  mono_euro100: { t: [1.14, 0, 0.016, 1], bw: [0.38, 0.48, 0.14] },
  instant_integral: { g: [0.975, 0.965, 1.060], sh: [0.014, 0.036, 0.018], hi: [0.036, 0.022, -0.018], t: [0.92, 0.88, 0.045, 0] },
  lomo400: { g: [0.940, 0.985, 0.965], sh: [0.018, -0.006, 0.024], hi: [0.028, 0.014, -0.014], t: [1.24, 1.28, 0.006, 0] },
};

/** BagBridge 2.x preset ids → own ids (so old sessions keep their look). */
export const LEGACY_FILMS = {
  portra160: "portrait160", portra400: "portrait400", portra800: "portrait800", gold200: "gold200", colorplus200: "color200",
  ultramax400: "everyday400", ektar100: "saturated100", proimage100: "negative100", ektachrome100: "slide_e6_100",
  kodachrome64: "slide_classic64", vision250d: "cine_day250", vision500t: "cine_tungsten500", cinestill800: "cine_night800",
  provia100f: "slide_std100", velvia50: "slide_vivid50", velvia100: "slide_vivid100", classic_chrome: "chrome_doc",
  classic_neg: "neg_classic", pro400h: "neg_pastel400", superia400: "neg_common400", eterna: "cine_soft", astia: "slide_soft",
  acros100: "mono_fine100", hp5: "mono_classic400", delta100: "mono_modern100", fp4: "mono_medium125", panf50: "mono_slow50",
  trix400: "mono_reportage400", tmax400: "mono_tabular400", apx100: "mono_euro100", polaroid_sx70: "instant_integral",
  lomo400: "lomo400",
};

export function filmId(preset) {
  if (!preset || preset === "none") return null;
  if (FILMS[preset]) return preset;
  return LEGACY_FILMS[preset] || null;
}

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sCurve = (x, k) => {                // contrast k around 0.5 without clipping the ends
  x = Math.min(1, Math.max(0, x));
  return x < 0.5 ? 0.5 * Math.pow(2 * x, k) : 1 - 0.5 * Math.pow(2 * (1 - x), k);
};
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Film transform on display-encoded RGB in 0..1. */
export function filmTransform(f, r, g, b) {
  const [k, sat, lift, mono] = f.t;
  if (mono) {
    let y = r * f.bw[0] + g * f.bw[1] + b * f.bw[2];
    y = sCurve(y, k);
    y = y * (1 - lift) + lift;
    return [y, y, y];
  }
  let o = [Math.pow(Math.max(r, 0), f.g[0]), Math.pow(Math.max(g, 0), f.g[1]), Math.pow(Math.max(b, 0), f.g[2])];
  const y = luma(...o);
  const ws = 1 - smooth(0, 0.58, y), wh = smooth(0.45, 1, y);
  o = o.map((v, i) => v + f.sh[i] * ws + f.hi[i] * wh);
  o = o.map((v) => sCurve(v, k));
  o = o.map((v) => v * (1 - lift) + lift);
  const yo = luma(...o);
  return o.map((v) => Math.min(1, Math.max(0, yo + (v - yo) * sat)));
}

/** 3D table {size, data: Float32Array RGB, r fastest} for a film id. */
export function filmLut(id, size = 33) {
  const f = FILMS[id];
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const o = filmTransform(f, r / (size - 1), g / (size - 1), b / (size - 1));
        data[i++] = o[0]; data[i++] = o[1]; data[i++] = o[2];
      }
    }
  }
  return { size, data };
}

/** Parse an Adobe/Resolve .cube 3D LUT → {size, data, title}. Throws Error with a short message. */
export function parseCube(text) {
  let size = 0, title = "", dmin = [0, 0, 0], dmax = [1, 1, 1];
  const vals = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const up = line.toUpperCase();
    if (up.startsWith("TITLE")) { title = line.replace(/^TITLE\s*/i, "").replace(/^"|"$/g, ""); continue; }
    if (up.startsWith("LUT_1D_SIZE")) throw new Error("1D LUTs are not supported");
    if (up.startsWith("LUT_3D_SIZE")) { size = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up.startsWith("DOMAIN_MIN")) { dmin = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (up.startsWith("DOMAIN_MAX")) { dmax = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]/.test(up)) continue;                         // other keywords
    const p = line.split(/\s+/).map(Number);
    if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) vals.push(p[0], p[1], p[2]);
  }
  if (!size || size < 2 || size > 129) throw new Error("Missing or invalid LUT_3D_SIZE");
  if (vals.length !== size * size * size * 3) throw new Error("Wrong number of LUT entries");
  if (dmin.some((v) => v !== 0) || dmax.some((v) => v !== 1)) throw new Error("Only LUTs with input domain 0–1 are supported");
  return { size, data: new Float32Array(vals), title };
}
