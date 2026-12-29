// BagBridge 3 — Live View in the viewer (phase 7, written by Claude). Shown over the viewer while the tether state
// says liveView: frames are fetched one after the other (next request when the previous image has decoded).
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el } from "/js/ui-kit.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { focusMaskOn, focusSettings } from "/js/dev/focus-mask.js";

// focus mask on the live view (2.x "tetherFocusMask", F): Laplacian of each frame, painted on a canvas over it
let peak = null, work = null;
function drawPeaking() {
  if (!peak || !img || !img.naturalWidth) return;
  peak.hidden = !focusMaskOn();
  if (peak.hidden) return;
  const w = img.naturalWidth, h = img.naturalHeight;
  if (peak.width !== w || peak.height !== h) { peak.width = w; peak.height = h; }
  if (!work) work = document.createElement("canvas");
  if (work.width !== w || work.height !== h) { work.width = w; work.height = h; }
  const wc = work.getContext("2d", { willReadFrequently: true });
  wc.drawImage(img, 0, 0);
  const d = wc.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) g[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const { thr, color } = focusSettings(), lim = 8 + thr * 0.5;
  const [cr, cg, cb] = color.map((v) => Math.round(v * 255));
  const out = new ImageData(w, h), od = out.data;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, lap = Math.abs(4 * g[p] - g[p - 1] - g[p + 1] - g[p - w] - g[p + w]);
    if (lap > lim) { const o = p * 4; od[o] = cr; od[o + 1] = cg; od[o + 2] = cb; od[o + 3] = Math.min(220, Math.round((lap - lim) * 4.5)); }
  }
  peak.getContext("2d").putImageData(out, 0, 0);
}

let box = null, img = null, running = false, lastSeq = -1;

async function loop() {
  while (running) {
    try {
      const r = await fetch("/api/tether/live.jpg?t=" + Date.now(), { credentials: "same-origin" });
      if (r.ok) {
        const seq = Number(r.headers.get("X-BBC-Seq") || 0);
        const blob = await r.blob();
        if (seq !== lastSeq && running && img) {
          lastSeq = seq;
          const url = URL.createObjectURL(blob);
          await new Promise((res) => { img.onload = img.onerror = res; img.src = url; });
          URL.revokeObjectURL(url);
          if (focusMaskOn()) drawPeaking();
        }
      }
    } catch { /* keep trying while live view is on */ }
    await new Promise((res) => setTimeout(res, 40));
  }
}

function show(on) {
  if (on && !running) {
    const root = viewerRoot();
    if (!root) return;
    img = el("img", { alt: "" });
    peak = el("canvas", { class: "live-peak" });
    peak.hidden = true;
    box = el("div", { class: "live-view" }, img, peak, el("div", { class: "live-badge" }, t("cap.liveView")));
    root.appendChild(box);
    running = true;
    lastSeq = -1;
    loop();
  } else if (!on && running) {
    running = false;
    if (box) box.remove();
    box = img = peak = null;
  }
}

export function initLiveView() {
  bus.on("tether:state", (st) => show(!!(st && st.connected && st.liveView)));
  bus.on("view:focus", () => { if (peak) { peak.hidden = !focusMaskOn(); if (!peak.hidden) drawPeaking(); } });
}
