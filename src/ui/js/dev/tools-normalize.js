// BagBridge 3 — white balance picker (cursor W) and Normalize (Capture One style), phase 9. Written by Claude.
//
// Both solve on the GPU rendering itself, so every step of the pipeline is accounted for: the WB multipliers (and,
// for Normalize, the exposure) are corrected iteratively until the sampled spot has the wanted colour, then turned
// into kelvin / tint with the camera matrix (wb.estimate).
// - WB picker: the spot must become neutral grey, measured on the base look only (curves, films, colour edits do not
//   bias the white balance).
// - Normalize: pick a reference colour on any photo (it is kept when you change photo), then click the matching spot
//   on another photo: colour (WB) and/or lightness (exposure) are changed so that the spot matches the reference in
//   the developed image. Amount blends towards the solution (in mired for the temperature).
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, slider, toggle, toast } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import { getState, setState } from "/js/state.js";
import { getSpace } from "/js/layout.js";
import * as dev from "/js/dev/session.js";
import { body } from "/js/dev/tools.js";
import { estimate } from "/js/dev/wb.js";
import { pick, cancel as cancelPick } from "/js/dev/picker.js";

registerStrings("it", {
  "dev.normalize": "Normalizza", "norm.ref": "Riferimento", "norm.sampled": "Campionato", "norm.pickRef": "Campiona riferimento",
  "norm.pickRefHint": "Clic su un tono di riferimento (pelle, grigio, fondale) in una foto qualsiasi: resta valido anche cambiando foto",
  "norm.apply": "Normalizza un punto", "norm.applyHint": "Clic sul punto corrispondente di questa foto: colore e luminosità vengono portati al riferimento",
  "norm.color": "Colore (bilanciamento)", "norm.light": "Luminosità (esposizione)", "norm.amount": "Quantità",
  "norm.pickRefPrompt": "Clic sul colore di riferimento (Esc annulla)", "norm.applyPrompt": "Clic sul punto da normalizzare (Esc annulla)",
  "norm.done": "Normalizzato: {k} K, tinta {tint}, esposizione {ev}", "norm.none": "Scegli almeno Colore o Luminosità",
  "norm.manual": "Clic sul campione per scegliere il colore a mano",
  "wb.pick": "Contagocce (W)", "wb.pickPrompt": "Clic su un punto che deve essere grigio neutro (Esc o un altro strumento per finire)",
  "wb.clipped": "Punto troppo chiaro: un canale è bruciato, il bilanciamento può essere impreciso",
  "wb.dark": "Punto troppo scuro per misurare il colore",
  "wb.picked": "Bilanciamento: {k} K, tinta {tint}",
});
registerStrings("en", {
  "dev.normalize": "Normalize", "norm.ref": "Reference", "norm.sampled": "Sampled", "norm.pickRef": "Pick reference",
  "norm.pickRefHint": "Click a reference tone (skin, grey, backdrop) on any photo: it stays valid when you change photo",
  "norm.apply": "Normalize a point", "norm.applyHint": "Click the matching spot on this photo: colour and lightness are brought to the reference",
  "norm.color": "Colour (white balance)", "norm.light": "Lightness (exposure)", "norm.amount": "Amount",
  "norm.pickRefPrompt": "Click the reference colour (Esc cancels)", "norm.applyPrompt": "Click the spot to normalize (Esc cancels)",
  "norm.done": "Normalized: {k} K, tint {tint}, exposure {ev}", "norm.none": "Choose Colour or Lightness",
  "norm.manual": "Click the swatch to choose the colour by hand",
  "wb.pick": "Picker (W)", "wb.pickPrompt": "Click a spot that should be neutral grey (Esc or another tool to finish)",
  "wb.clipped": "Spot too bright: a channel is clipped, the white balance may be off",
  "wb.dark": "Spot too dark to measure its colour",
  "wb.picked": "White balance: {k} K, tint {tint}",
});

const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const LUMA = [0.2126, 0.7152, 0.0722];
const luma = (c) => LUMA[0] * c[0] + LUMA[1] * c[1] + LUMA[2] * c[2];
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Solve A·x = b (small dense system, partial pivoting); null if singular. */
function linSolve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-9) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/**
 * Match of the spot fx, fy (output 0..1) by damped Newton on the real rendering. Unknowns: log of the red and blue
 * multipliers (color) and the exposure in EV (light); residuals: log chromaticity ratios and log2 luminance against
 * the target (linear sRGB; null = neutral grey). The pipeline is strongly non-linear (camera matrix, base look), so
 * the Jacobian is measured by finite differences and each step is halved until the error drops.
 * → {mult, exposure, sample, start, err} or null.
 */
export function solveSpot(fx, fy, { target = null, color = true, light = false, neutral = false } = {}) {
  const c = dev.current();
  if (!c) return null;
  const T = target || [1, 1, 1];
  const L = (v) => Math.log(Math.max(v, 1e-4));
  const m0 = dev.currentMult(), ev0 = num(dev.get("exposure"));
  const useL = light && !!target;
  const toParams = (x) => {
    let k = 0;
    const mult = color ? [Math.exp(x[k++]), 1, Math.exp(x[k++])] : m0;
    const exposure = useL ? x[k] : ev0;
    return { mult, exposure };
  };
  const evalX = (x) => {
    const { mult, exposure } = toParams(x);
    const smp = dev.sampleRendered(fx, fy, { mult, patch: useL ? { exposure } : {}, neutral });
    if (!smp) return null;
    const f = [];
    if (color) f.push(L(smp[0]) - L(smp[1]) - (L(T[0]) - L(T[1])), L(smp[2]) - L(smp[1]) - (L(T[2]) - L(T[1])));
    if (useL) f.push(Math.log2(Math.max(luma(smp), 1e-5) / Math.max(luma(T), 1e-5)));
    return { f, smp, n: Math.hypot(...f) };
  };
  const lo = [Math.log(1 / 16), Math.log(1 / 16), -5], hi = [Math.log(16), Math.log(16), 5];
  const clampX = (x) => x.map((v, i) => { const j = color ? i : 2; return Math.min(hi[j], Math.max(lo[j], v)); });
  let x = [];
  if (color) x.push(Math.log(m0[0]), Math.log(m0[2]));
  if (useL) x.push(ev0);
  if (!x.length) return null;
  let cur = evalX(x);
  if (!cur) return null;
  const start = cur.smp;
  const H = 0.02;
  for (let it = 0; it < 12 && cur.n > 0.004; it++) {
    const J = cur.f.map(() => new Array(x.length).fill(0));
    for (let j = 0; j < x.length; j++) {
      const xh = x.slice(); xh[j] += H;
      const e = evalX(xh);
      if (!e) return null;
      for (let i = 0; i < cur.f.length; i++) J[i][j] = (e.f[i] - cur.f[i]) / H;
    }
    const step = linSolve(J, cur.f.map((v) => -v));
    if (!step) break;
    // at most one stop of change per step, then halve until the error drops
    const big = Math.max(...step.map(Math.abs));
    let k = big > 1 ? 1 / big : 1, improved = false;
    for (let tries = 0; tries < 6; tries++, k /= 2) {
      const xn = clampX(x.map((v, i) => v + k * step[i]));
      const e = evalX(xn);
      if (e && e.n < cur.n) { x = xn; cur = e; improved = true; break; }
    }
    if (!improved) break;
  }
  const { mult, exposure } = toParams(x);
  return { mult, exposure, sample: cur.smp, start, err: cur.n };
}

// ------------------------------------------------------------------ WB picker (cursor W)
/** Set the white balance so that the spot fx, fy becomes neutral. Returns {kelvin, tint} or null. */
export function wbAt(fx, fy) {
  const c = dev.current();
  if (!c) return null;
  const r = solveSpot(fx, fy, { neutral: true });
  if (!r) return null;
  if (Math.max(...r.start) < 0.004) { toast(t("wb.dark"), "info"); return null; }
  if (Math.max(...r.start) > 0.97) toast(t("wb.clipped"), "info");
  const e = estimate(c.meta.xyzToCam, r.mult);
  const kelvin = Math.round(e.kelvin), tint = Math.round(e.tint * 10) / 10;
  dev.set({ wbMode: "custom", wbKelvin: kelvin, wbTintC: tint }, true);
  toast(t("wb.picked", { k: kelvin, tint: tint > 0 ? "+" + tint : String(tint) }), "info");
  return { kelvin, tint };
}

let looping = false, restart = false;
async function pickerLoop() {
  if (looping) return;
  looping = true;
  try {
    while (getState("cursorTool", "pan") === "picker" && getSpace() === "develop" && dev.current()) {
      const p = await pick(t("wb.pickPrompt"));
      if (!p) {
        if (restart) { restart = false; continue; }
        break;
      }
      wbAt(p.fx, p.fy);
    }
  } finally {
    looping = false;
  }
  // Esc ends the picker like any viewer tool: back to the hand
  if (getState("cursorTool", "pan") === "picker" && getSpace() === "develop" && !restart) bus.emit("cursor:set", "pan");
}

function initPickerCursor() {
  bus.on("cursor", (name) => {
    if (name === "picker") { if (dev.current() && getSpace() === "develop") pickerLoop(); }
    else if (looping) cancelPick();
  });
  // a new photo or a change of work space: keep picking on the new photo / stop outside Develop
  bus.on("dev:loaded", () => {
    if (getState("cursorTool", "pan") !== "picker" || getSpace() !== "develop") return;
    if (looping) { restart = true; cancelPick(); } else pickerLoop();
  });
  bus.on("space", () => { if (looping && getSpace() !== "develop") cancelPick(); });
}

// ------------------------------------------------------------------ Normalize tool
const NORM_DEF = { ref: [200, 162, 138], color: true, light: true, amount: 100 };
const normState = () => ({ ...NORM_DEF, ...(getState("dev.normalize", {}) || {}) });
const saveNorm = (patch) => setState("dev.normalize", { ...normState(), ...patch });
const hex = (c) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");

/** Normalize the spot fx, fy of the current photo to the stored reference. */
export function normalizeAt(fx, fy) {
  const st = normState(), c = dev.current();
  if (!c) return null;
  if (!st.color && !st.light) { toast(t("norm.none"), "info"); return null; }
  const target = st.ref.map(lin);
  const r = solveSpot(fx, fy, { target, color: st.color, light: st.light });
  if (!r) return null;
  const a = Math.max(0, Math.min(1, num(st.amount) / 100));
  const w0 = dev.currentWB(), ev0 = num(dev.get("exposure"));
  const patch = {};
  let k = w0.kelvin, tint = w0.tint;
  if (st.color) {
    const e = estimate(c.meta.xyzToCam, r.mult);
    const k1 = e.kelvin, t1 = e.tint;
    k = Math.round(1e6 / (1e6 / w0.kelvin + (1e6 / k1 - 1e6 / w0.kelvin) * a));
    tint = Math.round((w0.tint + (t1 - w0.tint) * a) * 10) / 10;
    Object.assign(patch, { wbMode: "custom", wbKelvin: k, wbTintC: tint });
  }
  if (st.light) patch.exposure = Math.round((ev0 + (r.exposure - ev0) * a) * 100) / 100;
  dev.set(patch, true);
  const ev = patch.exposure ?? ev0;
  toast(t("norm.done", { k, tint: tint > 0 ? "+" + tint : String(tint), ev: (ev > 0 ? "+" : "") + ev.toFixed(2) }), "info");
  return { kelvin: k, tint, exposure: ev, sample: r.start };
}

function normalizeTool(container) {
  const st = normState();
  const refIn = el("input", { type: "color", class: "norm-color-inp", value: hex(st.ref), title: t("norm.manual") });
  const refTxt = el("div", { class: "norm-rgb muted" });
  const srcDot = el("span", { class: "norm-dot" });
  const srcTxt = el("div", { class: "norm-rgb muted" }, "—");
  const showRef = () => { const s = normState(); refIn.value = hex(s.ref); refTxt.textContent = s.ref.map((v) => Math.round(v)).join(", "); };
  refIn.addEventListener("input", () => {
    const v = refIn.value;
    saveNorm({ ref: [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) });
    showRef();
  });
  const showSrc = (rgb) => { srcDot.style.background = hex(rgb); srcTxt.textContent = rgb.map((v) => Math.round(v)).join(", "); };
  const pickRef = el("button", { class: "btn", title: t("norm.pickRefHint"), onclick: async () => {
    const p = await pick(t("norm.pickRefPrompt"));
    if (p) { saveNorm({ ref: [p.r, p.g, p.b] }); showRef(); }
  } }, t("norm.pickRef"));
  const apply = el("button", { class: "btn primary", title: t("norm.applyHint"), onclick: async () => {
    const p = await pick(t("norm.applyPrompt"));
    if (!p) return;
    showSrc([p.r, p.g, p.b]);
    normalizeAt(p.fx, p.fy);
  } }, t("norm.apply"));
  const color = toggle({ label: t("norm.color"), value: st.color, onChange: (v) => saveNorm({ color: v }) });
  const light = toggle({ label: t("norm.light"), value: st.light, onChange: (v) => saveNorm({ light: v }) });
  const amount = slider({ label: t("norm.amount"), min: 10, max: 100, step: 1, value: st.amount, defaultValue: 100,
    format: (v) => Math.round(v) + " %", onChange: (v) => saveNorm({ amount: Math.round(v) }) });
  showRef();
  body(container, (b) => b.append(
    el("div", { class: "norm-swatches" },
      el("div", { class: "norm-box", title: t("norm.pickRefHint") }, refIn, el("div", {}, el("div", { class: "norm-lab" }, t("norm.ref")), refTxt)),
      el("div", { class: "norm-box" }, srcDot, el("div", {}, el("div", { class: "norm-lab" }, t("norm.sampled")), srcTxt))),
    el("div", { class: "dev-row dev-buttons" }, pickRef, apply),
    color.el, light.el, amount.el));
}

export function registerNormalizeTools() {
  registerTool({ id: "dev.normalize", tab: "color", title: "dev.normalize", order: 8, render: normalizeTool });
  initPickerCursor();
}
