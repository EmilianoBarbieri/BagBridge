// BagBridge 3 — scopes of the Histogram tool (phase 9, restored from 2.x): luma waveform, RGB parade and
// vectorscope, computed on the small sRGB snapshot of the developed image. Written by Claude.

const LUMA = [0.2126, 0.7152, 0.0722];          // BT.709 on the encoded values, as video scopes do

/** Density grid: cols × 256 bins of channel c (0..2, or 3 = luma) for each snapshot column. */
function waveGrid(snap, c) {
  const { data, w, h } = snap;
  const g = new Uint32Array(w * 256);
  for (let y = 0; y < h; y++) {
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const v = c < 3 ? data[i + c] : Math.round(LUMA[0] * data[i] + LUMA[1] * data[i + 1] + LUMA[2] * data[i + 2]);
      g[(255 - v) * w + x]++;
    }
  }
  return g;
}

/** Paint a density grid into an ImageData at column offset ox, tinted with rgb (0..255). */
function paintGrid(img, ox, g, w, h, rgb) {
  const k = 60 / h;                               // a column spread evenly over ~60 bins reads as mid-grey
  const W = img.width;
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < w; x++) {
      const n = g[y * w + x];
      if (!n) continue;
      const v = 1 - Math.exp(-n * k);
      const j = (y * W + ox + x) * 4;
      img.data[j] = Math.min(255, img.data[j] + rgb[0] * v);
      img.data[j + 1] = Math.min(255, img.data[j + 1] + rgb[1] * v);
      img.data[j + 2] = Math.min(255, img.data[j + 2] + rgb[2] * v);
      img.data[j + 3] = 255;
    }
  }
}

function graticuleIRE(ctx, W, H) {
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.13)";
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.font = `${Math.round(H / 14)}px system-ui, sans-serif`;
  ctx.lineWidth = 1;
  for (const p of [0, 25, 50, 75, 100]) {
    const y = Math.round((1 - p / 100) * (H - 1)) + 0.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    if (p > 0 && p < 100) ctx.fillText(String(p), 3, y - 2);
  }
  ctx.restore();
}

/** Luma waveform. */
export function drawWaveform(cv, snap) {
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const img = new ImageData(snap.w, 256);
  paintGrid(img, 0, waveGrid(snap, 3), snap.w, snap.h, [215, 235, 215]);
  blit(ctx, img, 0, 0, W, H);
  graticuleIRE(ctx, W, H);
}

/** RGB parade: red, green and blue waveforms side by side. */
export function drawParade(cv, snap) {
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const gap = 4, cw = (W - 2 * gap) / 3;
  const tint = [[255, 70, 70], [70, 230, 90], [90, 130, 255]];
  for (let c = 0; c < 3; c++) {
    const img = new ImageData(snap.w, 256);
    paintGrid(img, 0, waveGrid(snap, c), snap.w, snap.h, tint[c]);
    blit(ctx, img, c * (cw + gap), 0, cw, H);
  }
  graticuleIRE(ctx, W, H);
}

function blit(ctx, img, x, y, w, h) {
  const tmp = document.createElement("canvas");
  tmp.width = img.width; tmp.height = img.height;
  tmp.getContext("2d").putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(tmp, x, y, w, h);
  ctx.restore();
}

/** BT.709 colour difference of encoded 0..1 values → [Cb, Cr], each in −0.5…0.5. */
export function cbcr(r, g, b) {
  return [-0.1146 * r - 0.3854 * g + 0.5 * b, 0.5 * r - 0.4542 * g - 0.0458 * b];
}

/** Angle of the skin-tone (I) line, degrees counter-clockwise from +Cb: the usual 123°. */
export const SKIN_ANGLE = 123;

/** Vectorscope; zoom 1 = 100 % saturation at the edge, 2 = twice as large (low-saturation pictures). */
export function drawVectorscope(cv, snap, zoom = 1) {
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const S = 256, R = (S / 2 - 6) * 2 * zoom;     // pixels per unit of Cb/Cr (0.5 → radius)
  const cnt = new Uint32Array(S * S), sr = new Float32Array(S * S), sg = new Float32Array(S * S), sb = new Float32Array(S * S);
  const { data } = snap;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const [u, v] = cbcr(r, g, b);
    const x = Math.round(S / 2 + u * R), y = Math.round(S / 2 - v * R);
    if (x < 0 || y < 0 || x >= S || y >= S) continue;
    const k = y * S + x;
    cnt[k]++; sr[k] += r; sg[k] += g; sb[k] += b;
  }
  const img = new ImageData(S, S), kk = 600 / (snap.w * snap.h);
  for (let k = 0; k < cnt.length; k++) {
    const n = cnt[k];
    if (!n) continue;
    const a = 1 - Math.exp(-n * kk * 40);
    // trace in the pixels' own hue, brightened so dark colours stay visible
    let r = sr[k] / n, g = sg[k] / n, b = sb[k] / n;
    const m = Math.max(r, g, b, 1e-3);
    r = 0.35 + 0.65 * r / m; g = 0.35 + 0.65 * g / m; b = 0.35 + 0.65 * b / m;
    const j = k * 4;
    img.data[j] = 255 * r * a; img.data[j + 1] = 255 * g * a; img.data[j + 2] = 255 * b * a; img.data[j + 3] = 255;
  }
  const side = Math.min(W, H), ox = (W - side) / 2, oy = (H - side) / 2, sc = side / S;
  // graticule
  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(sc, sc);
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 1 / sc;
  for (const f of [0.25, 0.5, 0.75, 1]) {
    const rad = f * 0.5 * R;
    if (rad > S / 2) continue;
    ctx.beginPath(); ctx.arc(S / 2, S / 2, rad, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(S / 2, 4); ctx.lineTo(S / 2, S - 4); ctx.moveTo(4, S / 2); ctx.lineTo(S - 4, S / 2); ctx.stroke();
  // skin-tone line
  const a = SKIN_ANGLE * Math.PI / 180;
  ctx.strokeStyle = "rgba(255,190,150,0.45)";
  ctx.beginPath(); ctx.moveTo(S / 2, S / 2); ctx.lineTo(S / 2 + Math.cos(a) * (S / 2 - 4), S / 2 - Math.sin(a) * (S / 2 - 4)); ctx.stroke();
  // 75 % colour targets
  ctx.font = `${10 / sc * Math.max(1, sc * 0.9)}px system-ui, sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const T = [["R", [0.75, 0, 0]], ["Yl", [0.75, 0.75, 0]], ["G", [0, 0.75, 0]], ["Cy", [0, 0.75, 0.75]], ["B", [0, 0, 0.75]], ["Mg", [0.75, 0, 0.75]]];
  for (const [lab, rgb] of T) {
    const [u, v] = cbcr(...rgb);
    const x = S / 2 + u * R, y = S / 2 - v * R, d = 5;
    if (Math.hypot(x - S / 2, y - S / 2) > S / 2 - 4) continue;
    ctx.strokeStyle = `rgba(${rgb.map((c) => Math.round(80 + c * 230)).join(",")},0.7)`;
    ctx.strokeRect(x - d, y - d, 2 * d, 2 * d);
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    const len = Math.hypot(x - S / 2, y - S / 2) || 1;
    ctx.fillText(lab, x + (x - S / 2) / len * 13, y + (y - S / 2) / len * 13);
  }
  ctx.restore();
  // trace above the graticule
  const tmp = document.createElement("canvas");
  tmp.width = S; tmp.height = S;
  tmp.getContext("2d").putImageData(img, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(tmp, ox, oy, side, side);
  ctx.restore();
  if (zoom !== 1) {
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.font = `${Math.round(side / 16)}px system-ui, sans-serif`;
    ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillText(`×${zoom}`, ox + 4, oy + 4);
  }
}
