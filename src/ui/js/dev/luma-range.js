// BagBridge 3 — luminosity range controls (phase 9, Claude): a grey bar with the selected range (min / max handles)
// and its soft edges (feather handles), plus the sliders. Range object (2.x `lumaRange`): {enabled, min, max,
// feather} in 0..100 of the displayed lightness.
import { t, registerStrings } from "/js/i18n.js";
import { el, slider } from "/js/ui-kit.js";

registerStrings("it", {
  "lr.min": "Minimo", "lr.max": "Massimo", "lr.feather": "Sfumatura",
  "lr.hint": "Trascina i triangoli bianchi per il minimo e il massimo, quelli grigi per la sfumatura. Premi M per vedere la maschera.",
});
registerStrings("en", {
  "lr.min": "Minimum", "lr.max": "Maximum", "lr.feather": "Feather",
  "lr.hint": "Drag the white triangles for minimum and maximum, the grey ones for the feather. Press M to see the mask.",
});

export const LR_DEF = { enabled: true, min: 0, max: 100, feather: 18 };

/** get() → current range, put(range, commit). Returns {el, refresh()}. */
export function lumaControls(get, put) {
  const cur = () => ({ ...LR_DEF, ...(get() || {}) });
  const W = 360, H = 46, BAR = 22, dpr = Math.min(2, window.devicePixelRatio || 1);
  const cv = el("canvas", { class: "lr-bar", width: W * dpr, height: H * dpr });
  const mk = (key, label, min, max) => slider({ label: t(label), min, max, step: 1, value: cur()[key], defaultValue: LR_DEF[key],
    format: (v) => String(Math.round(v)),
    onInput: (v) => { put(fix({ ...cur(), [key]: v }, key), false); draw(); }, onChange: (v) => { put(fix({ ...cur(), [key]: v }, key), true); draw(); } });
  const S = { min: mk("min", "lr.min", 0, 100), max: mk("max", "lr.max", 0, 100), feather: mk("feather", "lr.feather", 0, 50) };
  function fix(r, key) {                 // min ≤ max
    if (r.min > r.max) { if (key === "min") r.max = r.min; else r.min = r.max; }
    return r;
  }
  const X = (v) => (6 + (v / 100) * (W - 12)) * dpr;
  function draw() {
    const r = cur(), g = cv.getContext("2d");
    g.clearRect(0, 0, cv.width, cv.height);
    const y0 = 4 * dpr, h = BAR * dpr;
    const grad = g.createLinearGradient(X(0), 0, X(100), 0);
    grad.addColorStop(0, "#000"); grad.addColorStop(1, "#fff");
    g.fillStyle = grad;
    g.fillRect(X(0), y0, X(100) - X(0), h);
    // veil outside the range, half veil in the feather zones
    const f = r.feather;
    for (let i = 0; i <= 200; i++) {
      const v = i / 2;
      const lo = r.min <= 0 ? 1 : Math.min(1, Math.max(0, (v - (r.min - f)) / Math.max(0.5, 2 * f)));
      const hi = r.max >= 100 ? 1 : Math.min(1, Math.max(0, ((r.max + f) - v) / Math.max(0.5, 2 * f)));
      const w = lo * hi;
      g.fillStyle = `rgba(20,20,24,${(0.8 * (1 - w)).toFixed(3)})`;
      g.fillRect(X(v), y0, X(v + 0.5) - X(v) + 1, h);
    }
    g.strokeStyle = "rgba(255,255,255,0.9)";
    g.lineWidth = 1.5 * dpr;
    g.strokeRect(X(r.min), y0, X(r.max) - X(r.min), h);
    const tri = (v, fill, up) => {
      const x = X(v), yb = up ? y0 + h + 2 * dpr : y0 - 2 * dpr, s = 6 * dpr;
      g.beginPath(); g.moveTo(x, yb); g.lineTo(x - s, yb + (up ? s * 1.4 : -s * 1.4)); g.lineTo(x + s, yb + (up ? s * 1.4 : -s * 1.4)); g.closePath();
      g.fillStyle = fill; g.fill(); g.strokeStyle = "rgba(0,0,0,0.7)"; g.lineWidth = 1 * dpr; g.stroke();
    };
    if (r.min > 0) tri(Math.max(0, r.min - f), "#888", true);
    if (r.max < 100) tri(Math.min(100, r.max + f), "#888", true);
    tri(r.min, "#fff", true); tri(r.max, "#fff", true);
  }
  // dragging: nearest handle (min, max, feather marks); click elsewhere on the bar moves the nearest of min / max
  let drag = null;
  const val = (e) => { const b = cv.getBoundingClientRect(); return Math.max(0, Math.min(100, ((e.clientX - b.left) / b.width * W - 6) / (W - 12) * 100)); };
  cv.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const v = val(e), r = cur();
    const cands = [["min", r.min], ["max", r.max]];
    if (r.min > 0) cands.push(["fLo", r.min - r.feather]);
    if (r.max < 100) cands.push(["fHi", r.max + r.feather]);
    cands.sort((a, b) => Math.abs(a[1] - v) - Math.abs(b[1] - v));
    drag = cands[0][0];
    try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    move(e);
  });
  function move(e) {
    if (!drag) return;
    const v = Math.round(val(e)), r = cur();
    if (drag === "min") r.min = Math.min(v, r.max);
    else if (drag === "max") r.max = Math.max(v, r.min);
    else if (drag === "fLo") r.feather = Math.max(0, Math.min(50, r.min - v));
    else r.feather = Math.max(0, Math.min(50, v - r.max));
    put(r, false);
    for (const k of ["min", "max", "feather"]) S[k].set(r[k]);
    draw();
  }
  cv.addEventListener("pointermove", move);
  const end = () => { if (drag) { drag = null; put(cur(), true); } };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
  function refresh() { const r = cur(); for (const k of ["min", "max", "feather"]) S[k].set(r[k]); draw(); }
  refresh();
  return { el: el("div", { class: "lr" }, cv, el("div", { class: "dev-note muted" }, t("lr.hint")), S.min.el, S.max.el, S.feather.el), refresh };
}
