// BagBridge 3 — crop operations shared by the Crop panel and the crop tool in the viewer (phase 6b, written by Claude).
// The crop rectangle (crop.x/y/w/h) is normalised to the rotated frame; `crop.auto` is true while the user has not
// drawn a crop, so the rectangle follows the straightening angle (largest valid rectangle) like in Capture One.
import { bus } from "/js/bus.js";
import * as dev from "/js/dev/session.js";
import { geometry, fitCrop, cropValid, aspectRatio } from "/js/dev/geom.js";

const DEF = { x: 0, y: 0, w: 1, h: 1, angle: 0, rot90: 0, aspect: "free", dpi: 300, auto: true };

function cropNow() {
  const c = { ...DEF, ...(dev.get("crop") || {}) };
  if (dev.get("crop") && dev.get("crop").auto === undefined) {
    c.auto = c.x <= 1e-4 && c.y <= 1e-4 && c.w >= 0.9999 && c.h >= 0.9999;
  }
  return c;
}

function frameG(crop) {
  const d = dev.current();
  return d ? geometry({ ...d.settings, crop }, d.meta.fullSize, { editCrop: true }) : null;
}

/** Largest valid crop for the aspect preset (or the frame ratio), centred. */
function autoRect(G, aspect) {
  const r = aspectRatio(aspect, G.Wr, G.Hr) || G.Wr / G.Hr;
  return fitCrop(G, { x: 0, y: 0, w: 1, h: 1 }, r);
}

const rectOf = (c) => ({ x: c.x, y: c.y, w: c.w, h: c.h });

export function setAspect(id) {
  const c = cropNow();
  const G = frameG({ ...c, aspect: id });
  if (!G) return;
  const r = aspectRatio(id, G.Wr, G.Hr);
  let rect = rectOf(c);
  if (c.auto) rect = autoRect(G, id);
  else if (r) rect = fitCrop(G, c, r);
  dev.set({ crop: { ...c, aspect: id, ...rect } }, true);
}

/** Straightening angle (degrees, −45..45); the crop is fitted to valid image data. */
export function setAngle(deg, commit = true) {
  const c = { ...cropNow(), angle: Math.max(-45, Math.min(45, Number(deg) || 0)) };
  const G = frameG(c);
  if (!G) return;
  let rect = rectOf(c);
  if (c.auto) rect = autoRect(G, c.aspect);
  else if (!cropValid(G, c)) rect = fitCrop(G, c, null);
  lastAngle = c.angle;
  dev.set({ crop: { ...c, ...rect } }, commit);
}

/** 90° rotation: dir 1 clockwise, −1 counter-clockwise. The crop rectangle turns with the image. */
export function rotate90(dir) {
  const c = cropNow();
  const n = { ...c, rot90: (((c.rot90 || 0) + (dir > 0 ? 1 : 3)) % 4) };
  if (dir > 0) Object.assign(n, { x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w });
  else Object.assign(n, { x: c.y, y: 1 - (c.x + c.w), w: c.h, h: c.w });
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(c.aspect));
  if (m) n.aspect = `${m[2]}:${m[1]}`;
  dev.set({ crop: n }, true);
}

/** Remove crop and straightening (the 90° rotation stays). */
export function resetCrop() {
  const c = cropNow();
  lastAngle = 0;
  dev.set({ crop: { ...DEF, rot90: c.rot90 || 0 } }, true);
}

/** After a drag in the viewer: keep the crop on valid image data; the crop is now the user's. */
export function constrainCrop(commit = true) {
  const c = { ...cropNow(), auto: false };
  const G = frameG(c);
  if (!G) return;
  const rect = cropValid(G, c) ? rectOf(c) : fitCrop(G, c, null);
  dev.set({ crop: { ...c, ...rect } }, commit);
}

export function outputSize() { return dev.outputSize(); }

/**
 * Crop to an exact size in pixels (phase 9): the aspect becomes W:H, then the rectangle is shrunk around its centre to
 * W × H frame pixels. Cropping never enlarges: if the image cannot give W × H with valid data, the largest crop with
 * that ratio is kept. Returns the size obtained {w, h} or null.
 */
export function setPixelSize(W, H) {
  W = Math.round(Number(W)); H = Math.round(Number(H));
  if (!(W > 0 && H > 0) || !dev.current()) return null;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a), k = gcd(W, H);
  setAspect(`${W / k}:${H / k}`);                       // 6000 × 4000 → 3:2
  const c = cropNow(), F = dev.frameSize();
  if (!F) return null;
  const wf = W / F.w, hf = H / F.h;
  if (wf < c.w - 1e-6 && hf < c.h - 1e-6) {
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const x = Math.min(Math.max(cx - wf / 2, 0), 1 - wf), y = Math.min(Math.max(cy - hf / 2, 0), 1 - hf);
    dev.set({ crop: { ...c, auto: false, x, y, w: wf, h: hf } }, true);
  }
  const o = dev.outputSize();
  return o ? { w: o.w, h: o.h } : null;
}

/** Swap the orientation of the current ratio (3:2 ↔ 2:3); "original" becomes the frame's other orientation. */
export function swapAspect() {
  const c = cropNow(), F = dev.frameSize();
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(c.aspect));
  if (m) setAspect(`${m[2]}:${m[1]}`);
  else if (F) setAspect(c.aspect === "original" || c.aspect === "free"
    ? `${Math.round(c.h * F.h)}:${Math.round(c.w * F.w)}` : c.aspect);
}

// the Crop panel's angle slider writes crop.angle directly: fit the crop whenever the angle changes
let lastAngle = null;
bus.on("dev:loaded", () => { lastAngle = dev.current() ? cropNow().angle : null; });
bus.on("dev:settings", ({ patch, commit }) => {
  if (!patch || !patch.crop || !dev.current()) { if (dev.current()) lastAngle = cropNow().angle; return; }
  const a = cropNow().angle;
  if (a !== lastAngle) setAngle(a, commit);           // also while dragging, so the preview is never empty-cornered
});
