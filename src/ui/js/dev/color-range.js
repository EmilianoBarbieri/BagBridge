// BagBridge 3 — colour range controls (phase 9, Claude), Capture One style advanced colour selection: a picked hue,
// width and smoothness on the hue wheel, saturation and lightness windows, inversion. Used by the Colour Editor
// (advanced mode, "create masked layer from colour") and by the Layers tool to refine a colour-range layer.
// Range object: {on, hue (0..360), range (°, full width), feather (°), satMin, satMax, lumMin, lumMax (0..100), invert}.
import { t, registerStrings } from "/js/i18n.js";
import { el, slider, toggle } from "/js/ui-kit.js";
import { pick } from "/js/dev/picker.js";

registerStrings("it", {
  "cr.pick": "Scegli il colore nell'immagine", "cr.hue": "Tonalità", "cr.range": "Ampiezza", "cr.feather": "Sfumatura",
  "cr.satMin": "Saturazione min", "cr.satMax": "Saturazione max", "cr.lumMin": "Luminosità min", "cr.lumMax": "Luminosità max",
  "cr.invert": "Inverti (tutto tranne questo colore)", "cr.hint": "Clic sul colore da selezionare nell'immagine (Esc annulla)",
  "pick.hint": "Clic su un punto dell'immagine (Esc annulla)", "pick.noImage": "Apri prima una foto in Sviluppo",
  "cr.wheelHint": "Trascina il pallino colorato per la tonalità, i pallini bianchi sui bordi per l'ampiezza, quelli esterni per la sfumatura, quelli piccoli per la saturazione min/max; clic sulla ruota per scegliere la tonalità.",
});
registerStrings("en", {
  "cr.pick": "Pick the colour in the image", "cr.hue": "Hue", "cr.range": "Width", "cr.feather": "Smoothness",
  "cr.satMin": "Saturation min", "cr.satMax": "Saturation max", "cr.lumMin": "Lightness min", "cr.lumMax": "Lightness max",
  "cr.invert": "Invert (everything but this colour)", "cr.hint": "Click the colour to select in the image (Esc cancels)",
  "pick.hint": "Click a point of the image (Esc cancels)", "pick.noImage": "Open a photo in Develop first",
  "cr.wheelHint": "Drag the coloured dot for the hue, the white dots on the edges for the width, the outer ones for the smoothness, the small ones for saturation min/max; click the wheel to choose the hue.",
});

export const RANGE_DEF = { on: true, hue: 0, range: 40, feather: 30, satMin: 8, satMax: 100, lumMin: 0, lumMax: 100, invert: false };

/** Map a picked colour (picker.js) to a range around it. OKLCh chroma 0..0.37 ↔ 0..100. */
export function rangeFromColor(c, prev = RANGE_DEF) {
  const sat = Math.min(100, (c.C / 0.37) * 100), lum = c.L * 100;
  return { ...RANGE_DEF, ...prev, on: true, hue: Math.round(c.h),
    satMin: Math.max(0, Math.round(Math.min(sat * 0.4, sat - 10))), satMax: 100,
    lumMin: Math.max(0, Math.round(lum - 35)), lumMax: Math.min(100, Math.round(lum + 35)) };
}

/**
 * Build the controls. get() returns the current range, put(range, commit) stores it.
 * Returns {el, refresh()} — refresh() re-reads get() (after undo, layer change…).
 */
export function rangeControls(get, put) {
  const pickBtn = el("button", { class: "btn cr-pick" }, "⌖ " + t("cr.pick"));
  pickBtn.addEventListener("click", async () => {
    const c = await pick(t("cr.hint"));
    if (c) { put(rangeFromColor(c, get()), true); refresh(); }
  });
  const cur = () => ({ ...RANGE_DEF, ...(get() || {}) });
  const mk = (key, label, min, max, unit) => slider({ label: t(label), min, max, step: 1, value: cur()[key], defaultValue: RANGE_DEF[key],
    format: (v) => `${Math.round(v)}${unit}`,
    onInput: (v) => { put({ ...cur(), [key]: v }, false); wheel.draw(); },
    onChange: (v) => { put({ ...cur(), [key]: v }, true); wheel.draw(); } });
  const S = {
    hue: mk("hue", "cr.hue", 0, 360, "°"), range: mk("range", "cr.range", 2, 180, "°"), feather: mk("feather", "cr.feather", 0, 120, "°"),
    satMin: mk("satMin", "cr.satMin", 0, 100, ""), satMax: mk("satMax", "cr.satMax", 0, 100, ""),
    lumMin: mk("lumMin", "cr.lumMin", 0, 100, ""), lumMax: mk("lumMax", "cr.lumMax", 0, 100, ""),
  };
  const inv = toggle({ label: t("cr.invert"), value: cur().invert, onChange: (v) => { put({ ...cur(), invert: v }, true); wheel.draw(); } });
  const wheel = hueWheel(cur, (r, commit) => {
    put(r, commit);
    for (const k of ["hue", "range", "feather", "satMin", "satMax"]) S[k].set(r[k]);
  });
  function refresh() {
    const r = cur();
    for (const [k, s] of Object.entries(S)) s.set(r[k]);
    inv.set(!!r.invert);
    wheel.draw();
  }
  const root = el("div", { class: "cr" }, pickBtn, wheel.el, el("div", { class: "cr-wheel-hint muted" }, t("cr.wheelHint")),
    S.hue.el, S.range.el, S.feather.el, S.satMin.el, S.satMax.el, S.lumMin.el, S.lumMax.el, inv.el);
  refresh();
  return { el: root, refresh };
}

// ------------------------------------------------------------------ hue wheel with the selection pie
// Angle = OKLCh hue (0° on the right, counter-clockwise, as in the engine), radius = chroma (satMax 100 = edge).
// The selected slice is bright, the feather zone half veiled, the rest dark. Handles: hue (middle of the slice),
// width (slice edges), smoothness (outer marks), saturation min / max (arcs). Click elsewhere = hue there.
const deg = Math.PI / 180;
const angDiff = (a, b) => ((a - b + 540) % 360) - 180;

function oklchToSrgb(L, C, hDeg) {
  const a = C * Math.cos(hDeg * deg), b = C * Math.sin(hDeg * deg);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
  return lin.map((v) => { v = Math.max(0, Math.min(1, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); });
}

let wheelCache = null;          // {size, img}
function wheelImage(size) {
  if (wheelCache && wheelCache.size === size) return wheelCache.img;
  const img = new ImageData(size, size), c = size / 2, R = size / 2 - 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c, dy = c - (y + 0.5), r = Math.hypot(dx, dy);
      if (r > R + 1) continue;
      const h = (Math.atan2(dy, dx) / deg + 360) % 360, k = Math.min(1, r / R);
      // the wheel shows the hue at a moderate chroma that stays inside sRGB; the radius is drawn as saturation
      const rgb = oklchToSrgb(0.72 - 0.08 * k, 0.03 + 0.12 * k, h);
      const j = (y * size + x) * 4;
      img.data[j] = rgb[0]; img.data[j + 1] = rgb[1]; img.data[j + 2] = rgb[2];
      img.data[j + 3] = 255 * Math.max(0, Math.min(1, R + 1 - r));
    }
  }
  wheelCache = { size, img };
  return img;
}

function hueWheel(cur, put) {
  const CSS = 210;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const N = Math.round(CSS * dpr);
  const cv = el("canvas", { class: "cr-wheel", width: N, height: N });
  const base = document.createElement("canvas");
  base.width = N; base.height = N;
  base.getContext("2d").putImageData(wheelImage(N), 0, 0);
  const C = N / 2, R = N / 2 - 2 * dpr - 1;
  const rad = (sat) => (Math.max(0, Math.min(100, sat)) / 100) * R;
  const pt = (hDeg, r) => [C + r * Math.cos(hDeg * deg), C - r * Math.sin(hDeg * deg)];

  function handles(r) {
    const half = r.range / 2, fe = half + r.feather / 2;
    const r0 = rad(r.satMin), r1 = rad(r.satMax), mid = (r0 + r1) / 2 || R * 0.5;
    return {
      hue: pt(r.hue, mid),
      edgeA: pt(r.hue + half, Math.max(r1 - 10 * dpr, mid)), edgeB: pt(r.hue - half, Math.max(r1 - 10 * dpr, mid)),
      featA: pt(r.hue + fe, R - 4 * dpr), featB: pt(r.hue - fe, R - 4 * dpr),
      satMin: pt(r.hue + half * 0.5, r0), satMax: pt(r.hue + half * 0.5, r1),
    };
  }

  function draw() {
    const r = cur(), ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, N, N);
    ctx.drawImage(base, 0, 0);
    // veil: everything dark, then the feather zone half and the slice clear (inverted: the opposite)
    const half = r.range / 2, fe = half + r.feather / 2, r0 = rad(r.satMin), r1 = rad(r.satMax);
    const veil = document.createElement("canvas");
    veil.width = N; veil.height = N;
    const v = veil.getContext("2d");
    v.fillStyle = "rgba(10,10,12,0.72)";
    v.beginPath(); v.arc(C, C, R + 1, 0, Math.PI * 2); v.fill();
    v.globalCompositeOperation = "destination-out";
    const slice = (a0, a1, alpha) => {
      v.fillStyle = `rgba(0,0,0,${alpha})`;
      v.beginPath();
      v.arc(C, C, r1, -a1 * deg, -a0 * deg);
      v.arc(C, C, r0, -a0 * deg, -a1 * deg, true);
      v.closePath();
      v.fill();
    };
    if (r.feather > 0) { slice(r.hue + half, r.hue + fe, 0.5); slice(r.hue - fe, r.hue - half, 0.5); }
    slice(r.hue - half, r.hue + half, 1);
    if (r.invert) {
      // show the complement: swap veiled and clear
      const tmp = document.createElement("canvas");
      tmp.width = N; tmp.height = N;
      const tc = tmp.getContext("2d");
      tc.fillStyle = "rgba(10,10,12,0.72)";
      tc.beginPath(); tc.arc(C, C, R + 1, 0, Math.PI * 2); tc.fill();
      tc.globalCompositeOperation = "destination-out";
      tc.drawImage(veil, 0, 0);
      ctx.drawImage(tmp, 0, 0);
    } else ctx.drawImage(veil, 0, 0);
    // slice outline
    ctx.save();
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.arc(C, C, r1, -(r.hue + half) * deg, -(r.hue - half) * deg);
    ctx.arc(C, C, r0, -(r.hue - half) * deg, -(r.hue + half) * deg, true);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([3 * dpr, 3 * dpr]);
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    for (const a of [r.hue + fe, r.hue - fe]) { const [x0, y0] = pt(a, r0), [x1, y1] = pt(a, R); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); }
    ctx.setLineDash([]);
    const [hx, hy] = pt(r.hue, R);
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath(); ctx.moveTo(C, C); ctx.lineTo(hx, hy); ctx.stroke();
    // handles
    const H = handles(r);
    for (const [name, [x, y]] of Object.entries(H)) {
      ctx.beginPath();
      ctx.arc(x, y, (name === "hue" ? 6 : name.startsWith("sat") ? 4.5 : 5) * dpr, 0, Math.PI * 2);
      ctx.fillStyle = name === "hue" ? `rgb(${oklchToSrgb(0.7, 0.15, r.hue).map(Math.round).join(",")})` : name.startsWith("feat") ? "rgba(255,255,255,0.55)" : "#fff";
      ctx.fill();
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeStyle = "rgba(0,0,0,0.75)";
      ctx.stroke();
    }
    ctx.restore();
  }

  let drag = null;
  const toCanvas = (e) => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * N / b.width, (e.clientY - b.top) * N / b.height]; };
  const polar = ([x, y]) => [(Math.atan2(C - y, x - C) / deg + 360) % 360, Math.hypot(x - C, y - C)];
  cv.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const p = toCanvas(e), H = handles(cur());
    let best = null, bd = 12 * dpr;
    for (const [name, [x, y]] of Object.entries(H)) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = name; } }
    const [a, r] = polar(p);
    if (!best) {
      if (r > R + 2) return;
      best = "hue";
      put({ ...cur(), hue: Math.round(a) }, false);
      draw();
    }
    drag = best;
    try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  });
  cv.addEventListener("pointermove", (e) => {
    if (!drag) { cv.style.cursor = "crosshair"; return; }
    const r = cur(), [a, d] = polar(toCanvas(e)), off = Math.abs(angDiff(a, r.hue));
    const sat = Math.round(Math.max(0, Math.min(100, d / R * 100)));
    const n = { ...r };
    if (drag === "hue") n.hue = Math.round(a);
    else if (drag.startsWith("edge")) n.range = Math.round(Math.max(2, Math.min(180, 2 * off)));
    else if (drag.startsWith("feat")) n.feather = Math.round(Math.max(0, Math.min(120, 2 * (off - r.range / 2))));
    else if (drag === "satMin") n.satMin = Math.min(sat, r.satMax - 2);
    else if (drag === "satMax") n.satMax = Math.max(sat, r.satMin + 2);
    put(n, false);
    draw();
  });
  const end = () => { if (drag) { drag = null; put(cur(), true); } };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
  return { el: el("div", { class: "cr-wheel-wrap" }, cv), draw };
}
