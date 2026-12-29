// BagBridge 3 — colour picker on the developed image (phase 9, Claude). pick() puts the viewer in picking mode (cross
// cursor, Esc cancels); a click samples a 5×5 average of the developed image (engine snapshot, sRGB) and returns it
// as sRGB 0..255 and OKLab / OKLCh, the space used by the engine's colour-range masks.
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, toast } from "/js/ui-kit.js";
import * as dev from "/js/dev/session.js";
import { viewerRoot } from "/js/lib/viewer.js";

let lastView = null;
let layer = null;
let snap = null, snapKey = "";
bus.on("view:changed", (r) => { lastView = r; });
bus.on("dev:settings", () => { snap = null; });
bus.on("dev:loaded", () => { snap = null; });

const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };

/** sRGB 0..255 → OKLab (Björn Ottosson's matrices for linear sRGB). */
export function srgbToOklab(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(A, Bb);
  let h = Math.atan2(Bb, A) * 180 / Math.PI;
  if (h < 0) h += 360;
  return { L, a: A, b: Bb, C, h };
}

function snapshot() {
  const eng = dev.getEngine && dev.getEngine();
  if (!eng || !eng.p) return null;
  const key = dev.current() ? dev.current().path : "";
  if (!snap || snapKey !== key) { snap = eng.snapshot(1200); snapKey = key; }
  return snap;
}

/** Sample the developed image at a viewer point (client coordinates) → colour or null. */
export function sampleAt(clientX, clientY) {
  const root = viewerRoot();
  if (!root || !lastView || !dev.current()) return null;
  const b = root.getBoundingClientRect();
  const fx = (clientX - b.left - lastView.x) / lastView.w, fy = (clientY - b.top - lastView.y) / lastView.h;
  if (fx < 0 || fy < 0 || fx > 1 || fy > 1) return null;
  const s = snapshot();
  if (!s) return null;
  const cx = Math.round(fx * (s.w - 1)), cy = Math.round(fy * (s.h - 1));
  let r = 0, g = 0, bl = 0, n = 0;
  for (let y = Math.max(0, cy - 2); y <= Math.min(s.h - 1, cy + 2); y++) {
    for (let x = Math.max(0, cx - 2); x <= Math.min(s.w - 1, cx + 2); x++) {
      const k = (y * s.w + x) * 4;
      r += s.data[k]; g += s.data[k + 1]; bl += s.data[k + 2]; n++;
    }
  }
  r /= n; g /= n; bl /= n;
  return { r, g, b: bl, fx, fy, ...srgbToOklab(r, g, bl) };
}

/** One click on the image → Promise<colour|null> (null when cancelled with Esc, by cancel() or a click outside the image). */
export function pick(hint = "") {
  cancel();
  const root = viewerRoot();
  if (!root || !dev.current()) { toast(t("pick.noImage"), "info"); return Promise.resolve(null); }
  return new Promise((resolve) => {
    layer = el("div", { class: "pick-layer" }, el("div", { class: "crop-hint" }, hint || t("pick.hint")));
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); } };
    layer.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      finish(sampleAt(e.clientX, e.clientY));
    });
    document.addEventListener("keydown", onKey, true);
    root.appendChild(layer);
    pending = { resolve, onKey };
  });
}

let pending = null;
function finish(v) {
  const p = pending;
  pending = null;
  if (p) document.removeEventListener("keydown", p.onKey, true);
  cancel();
  if (p) p.resolve(v);
}

/** End picking mode; a pending pick() resolves to null. */
export function cancel() {
  if (layer) { layer.remove(); layer = null; }
  if (pending) {
    const p = pending;
    pending = null;
    document.removeEventListener("keydown", p.onKey, true);
    p.resolve(null);
  }
}

/** Is a pick in progress? */
export function picking() { return !!pending; }
