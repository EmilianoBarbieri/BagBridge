// BagBridge 3 — export: full resolution rendered by the GPU in tiles (with a margin for the detail blurs and the
// source region given by the geometry), assembled at 16 bit by the server (phase 5, tiles with geometry phase 6b; Claude).
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { toFloat } from "/js/dev/engine.js";
import { srcBBox, retouchRegion } from "/js/dev/geom.js";
import { current, getEngine, flush, exportParams } from "/js/dev/session.js";

function toBase64(u16) {
  const bytes = new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

let running = null;

export function isRunning() { return !!running; }

export function cancel() {
  if (running) running.cancelled = true;
}

/**
 * opts: {format, colorSpace, quality, longSide, folder, name}. onProgress(0..1).
 * Resolves to the written file path. Uses the current developed image and its settings.
 */
export async function exportCurrent(opts, onProgress = () => {}) {
  const d = current();
  if (!d) throw new Error("No image");
  if (running) throw new Error("Busy");
  flush();
  const engine = getEngine();
  const P = exportParams();
  const G = P.geo;
  running = { cancelled: false };
  let job = null;
  try {
    const b = await api("/api/develop/export/begin", { path: d.path, ...opts, outWidth: G.outW, outHeight: G.outH });
    job = b.job;
    const enc = encodeURIComponent(d.path);
    const M = engine.margin(P);
    // work area = tile + margin on every side, within the GPU texture limit (8192 on some GPUs, 16384 on most);
    // tiles start on multiples of 4 so the quarter-rate clarity grid is the same in every tile (no seams)
    const maxTex = Math.min(engine.gl.getParameter(engine.gl.MAX_TEXTURE_SIZE), 16384);
    const bandH = Math.max(4, Math.floor(Math.min(b.band, maxTex - 2 * M) / 4) * 4);
    let tileW = Math.max(64, Math.floor(Math.min(b.width, maxTex - 2 * M) / 4) * 4);
    for (let y0 = 0; y0 < b.height; y0 += bandH) {
      if (running.cancelled) throw new Error("cancelled");
      const y1 = Math.min(b.height, y0 + bandH), rows = y1 - y0;
      const band = new Uint16Array(b.width * rows * 3);
      for (let x0 = 0; x0 < b.width;) {
        let x1 = Math.min(b.width, x0 + tileW);
        let reg = retouchRegion(srcBBox(G, [x0 - M, y0 - M, x1 + M, y1 + M]), P.retouch, G.W, G.H);
        // rotated/keystoned tiles can need a taller source region than the GPU accepts: narrow the tile
        while ((reg[2] - reg[0] > maxTex || reg[3] - reg[1] > maxTex) && x1 - x0 > 64) {
          tileW = Math.max(64, Math.floor((x1 - x0) / 2 / 4) * 4);
          x1 = Math.min(b.width, x0 + tileW);
          reg = retouchRegion(srcBBox(G, [x0 - M, y0 - M, x1 + M, y1 + M]), P.retouch, G.W, G.H);
        }
        const tw = x1 - x0;
        const res = await fetch(`/api/develop/pixels?path=${enc}&res=full&x0=${reg[0]}&y0=${reg[1]}&x1=${reg[2]}&y1=${reg[3]}`, { credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const got = (res.headers.get("X-BBC-Region") || "").split(",").map(Number);
        const tile = engine.renderTile(toFloat(await res.arrayBuffer()), got.length === 4 ? got : reg, [x0, y0, x1, y1], b.transform, P);
        if (tw === b.width) band.set(tile);
        else for (let y = 0; y < rows; y++) band.set(tile.subarray(y * tw * 3, (y + 1) * tw * 3), (y * b.width + x0) * 3);
        x0 = x1;
        if (running.cancelled) throw new Error("cancelled");
      }
      await api("/api/develop/export/band", { job, y0, data: toBase64(band) });
      onProgress(y1 / b.height);
    }
    const r = await api("/api/develop/export/finish", { job });
    job = null;
    bus.emit("dev:exported", r.file);
    return r.file;
  } finally {
    if (job) api("/api/develop/export/cancel", { job }).catch(() => {});
    engine.releaseTargets("e:");
    running = null;
  }
}
