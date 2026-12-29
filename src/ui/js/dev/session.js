// BagBridge 3 — develop session: the image being developed, its settings, history, saving, thumbnails,
// histogram, before/after and clipping warnings (phase 5, written by Claude).
import { api, reportError } from "/js/api.js";
import { bus } from "/js/bus.js";
import { toast } from "/js/ui-kit.js";
import { t } from "/js/i18n.js";
import { Engine, params, toFloat } from "/js/dev/engine.js";
import { geometry } from "/js/dev/geom.js";
import { multipliers, estimate } from "/js/dev/wb.js";
import { patchItem } from "/js/lib/store.js";

const enc = encodeURIComponent;
let engine = null;
let canvas = null;
let cur = null;          // {path, item, meta, settings, history, hi, asShot:{kelvin,tint}}
let loadSeq = 0;
let saveTimer = 0;
let histTimer = 0;
let neutral = false;
let split = null;           // split before / after (phase 9): line position 0..1 of the viewer width, or null
let renderView = null;
let editCrop = false;
let skinView = false;     // skin tone tool: only the selected skin in colour (phase 9)
let showMaskId = null;    // layer whose mask is shown in red (phase 6c)     // crop tool active: the whole frame is shown
let lastOut = "";

export function available() {
  const gl = document.createElement("canvas").getContext("webgl2");
  return !!gl && !!gl.getExtension("EXT_color_buffer_float");
}

export function getCanvas() {
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "lib-view-gl";
    const p3 = window.matchMedia && window.matchMedia("(color-gamut: p3)").matches;
    engine = new Engine(canvas, { p3 });
    engine.setFocus(focusCfg);
  }
  return canvas;
}

export function getEngine() { getCanvas(); return engine; }
export function current() { return cur; }
export function isActive(path) { return !!cur && cur.path === path && cur.ready; }

// white balance presets (2026-12-29, as Capture One / Lightroom): illuminant temperature and tint (+ = greener light)
export const WB_PRESETS = { cloudy: [6500, 0], shade: [7500, 0], tungsten: [2850, 0], fluorescent: [4000, 10], flash: [5500, 0] };

/**
 * Automatic white balance from the camera-RGB preview of the source: shades-of-grey (p = 6) on the pixels that are
 * neither clipped nor nearly black, cached on the meta object. → multipliers [r, 1, b] or null.
 */
function autoMult(meta, eng) {
  if (meta.autoWB) return meta.autoWB;
  const f = eng && eng.meta === meta ? eng.srcData : null;
  if (!f || !f.length) return null;
  let mx = 0;
  for (let i = 0; i < f.length; i += 3) mx = Math.max(mx, f[i], f[i + 1], f[i + 2]);
  const hi = mx * 0.95, lo = mx * 0.01, P = 6, acc = [0, 0, 0];
  let n = 0;
  const stride = Math.max(1, Math.floor(f.length / 3 / 200000)) * 3;
  for (let i = 0; i < f.length; i += stride) {
    const r = f[i], g = f[i + 1], b = f[i + 2];
    if (r >= hi || g >= hi || b >= hi || g <= lo) continue;
    acc[0] += r ** P; acc[1] += g ** P; acc[2] += b ** P; n++;
  }
  if (n < 100) return null;
  const m = acc.map((v) => Math.pow(v / n, 1 / P));
  if (!(m[0] > 0 && m[2] > 0)) return null;
  meta.autoWB = [m[1] / m[0], 1, m[1] / m[2]].map((v) => Math.max(0.1, Math.min(10, v)));
  return meta.autoWB;
}

function wbMult(s, meta, eng = engine) {
  if (s.wbMode === "daylight") return meta.daylight;
  if (s.wbMode === "custom") return multipliers(meta.xyzToCam, Number(s.wbKelvin) || 5500, Number(s.wbTintC) || 0);
  const pr = WB_PRESETS[s.wbMode];
  if (pr && meta.kind === "raw" && meta.xyzToCam) return multipliers(meta.xyzToCam, pr[0], pr[1]);
  if (s.wbMode === "auto" && meta.kind === "raw") return autoMult(meta, eng) || meta.asShot;
  return meta.asShot;
}

/** White balance of other settings of the same photo (style layers: the style may change it). */
const wbFor = (meta, eng = engine) => (x) => wbMult(x, meta, eng);

/** Load an item (path may be a variant "<file>::vcN"). Resolves to true when ready, false if superseded. */
export async function load(item) {
  const seq = ++loadSeq;
  hover = null;
  flush();
  const path = item.path;
  const [meta, settingsRes] = await Promise.all([
    api(`/api/develop/source?path=${enc(path)}`),
    api(`/api/develop/settings?path=${enc(path)}`),
  ]);
  if (seq !== loadSeq) return false;
  const res = await fetch(`/api/develop/pixels?path=${enc(path)}&res=preview`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (seq !== loadSeq) return false;
  const asShot = meta.kind === "raw" ? estimate(meta.xyzToCam, meta.asShot) : { kelvin: 6500, tint: 0 };
  const settings = { ...settingsRes.settings };
  if (settingsRes.legacy && (Number(settings.wbTemp) || Number(settings.wbTint)) && settings.wbMode === "asShot") {
    // BagBridge 2.x relative WB sliders → an equivalent custom temperature/tint (approximation)
    settings.wbMode = "custom";
    settings.wbKelvin = Math.round(asShot.kelvin * (1 + (Number(settings.wbTemp) || 0) / 100 * 0.6));
    settings.wbTintC = Math.round(asShot.tint + (Number(settings.wbTint) || 0) * 0.5);
  }
  getEngine().setSource(meta, toFloat(buf));
  // "As the camera" (2026-12-29): an untouched RAW starts from the look of the camera JPEG shown as its thumbnail
  if (meta.kind === "raw" && !settingsRes.exists && (await rawBaseProfile()) === "camera") {
    const m = await cameraMatchFor(path, settings, meta);
    if (seq !== loadSeq) return false;
    if (m) settings.cameraProfile = { ...(settings.cameraProfile || {}), profile: "camera", strength: 100, match: m };
  }
  cur = { path, item, meta, settings, history: [JSON.stringify(settings)], hi: 0, asShot, ready: true, dirty: false };
  apply();
  bus.emit("dev:loaded", cur);
  return true;
}

let baseProfilePref = null;
/** Preference for untouched RAWs: "camera" (default) or "standard". */
export async function rawBaseProfile() {
  if (baseProfilePref == null) {
    try { baseProfilePref = (await api("/api/prefs")).prefs.rawBaseProfile || "camera"; } catch { baseProfilePref = "camera"; }
  }
  return baseProfilePref;
}
export async function setRawBaseProfile(v) {
  baseProfilePref = v === "standard" ? "standard" : "camera";
  await api("/api/prefs", { updates: { rawBaseProfile: baseProfilePref } });
}

/** Measure the camera match of a photo (engine source already set). */
async function cameraMatchFor(path, settings, meta) {
  const { measureMatch } = await import("/js/dev/camera-match.js");
  const eng = getEngine();
  const render = (s, side = 256) => { eng.setParams(params(s, wbMult(s, meta), false, meta, { noStyles: true })); return eng.snapshot(side); };
  try {
    return await measureMatch(`/api/preview?path=${enc(path.split("::")[0])}`, settings, render);
  } catch { return null; }
}

/** The current photo with the "As the camera" profile (chosen in the Base tool). */
export async function applyCameraMatch() {
  if (!cur) return false;
  const c = cur;
  const m = await cameraMatchFor(c.path, c.settings, c.meta);
  if (c !== cur) return false;
  apply();
  if (!m) { toast(t("dev.profile.cameraFail"), "info"); return false; }
  set({ cameraProfile: { ...(cur.settings.cameraProfile || {}), profile: "camera", strength: cur.settings.cameraProfile?.strength ?? 100, match: m } }, true);
  return true;
}

export function unload() {
  flush();
  loadSeq++;
  hover = null;
  cur = null;
  if (engine) engine.dispose();
  bus.emit("dev:loaded", null);
}

const lutCache = new Map();            // name -> {name, size, data}

const lutLoading = new Map();          // name -> Promise<lut | null>
/** Loads a LUT by name (user LUT, or "@hash" of an imported style) → {name, size, data} or null. */
export function loadLut(name) {
  if (!name) return Promise.resolve(null);
  if (lutCache.get(name)) return Promise.resolve(lutCache.get(name));
  if (!lutLoading.has(name)) {
    lutLoading.set(name, api(`/api/develop/luts/get?name=${enc(name)}`).then(async (r) => {
      const { parseCube } = await import("/js/dev/looks.js");
      const lut = { name, ...parseCube(r.text) };
      lutCache.set(name, lut);
      return lut;
    }).catch((e) => { toast(e.message, "error"); return null; }).finally(() => lutLoading.delete(name)));
  }
  return lutLoading.get(name);
}

/** Make sure the user LUT named in the settings is loaded into the engine (async, re-renders when ready). */
function ensureLut(settings) {
  const name = settings && settings.lut && settings.lut.name;
  if (!name) return;
  if (lutCache.get(name)) { engine.setLutData(lutCache.get(name)); return; }
  loadLut(name).then((lut) => { if (lut && cur) apply(); });
}

// style preview (phase 9): a temporary patch shown over the settings while the pointer is on a style; never saved
let hover = null;
export function setHover(patch) {
  hover = patch || null;
  if (cur) apply();
}
const effective = () => (hover ? { ...cur.settings, ...hover } : cur.settings);

function apply() {
  if (!cur) return;
  const eff = effective();
  ensureLut(eff);
  engine.setParams(params(eff, wbMult(eff, cur.meta), neutral, cur.meta, { editCrop, showMask: showMaskId, skinView, wbFor: wbFor(cur.meta) }));
  // split before / after (phase 9): the "before" is the base look with the same geometry, as the full Before view
  engine.setSplit(split != null && !neutral && !editCrop ? params(cur.settings, wbMult(cur.settings, cur.meta), true, cur.meta, { editCrop }) : null, split);
  const o = engine.outputSize(), key = `${cur.path}|${o.w}x${o.h}`;
  if (key !== lastOut) { lastOut = key; bus.emit("dev:geometry", o); }    // the viewer refits (and re-renders)
  else if (renderView) engine.render(renderView);
  clearTimeout(histTimer);
  histTimer = setTimeout(histogram, 120);
}

/** Called by the viewer with the image rect (CSS px relative to the canvas). */
export function render(view) {
  renderView = view;
  if (cur && engine) engine.render(view);
}

export function get(key) { return cur ? cur.settings[key] : undefined; }
export function settings() { return cur ? cur.settings : null; }

/** Change settings. commit=false while dragging (no history/save), true when the gesture ends. */
export function set(patch, commit = true) {
  if (!cur) return;
  Object.assign(cur.settings, patch);
  apply();
  bus.emit("dev:settings", { patch, commit });
  if (commit) commitHistory();
}

function commitHistory() {
  const snap = JSON.stringify(cur.settings);
  if (snap === cur.history[cur.hi]) return;
  cur.history = cur.history.slice(0, cur.hi + 1);
  cur.history.push(snap);
  if (cur.history.length > 200) cur.history.shift();
  cur.hi = cur.history.length - 1;
  scheduleSave();
  bus.emit("dev:history");
}

function restore(i) {
  if (!cur || i < 0 || i >= cur.history.length) return;
  cur.hi = i;
  cur.settings = JSON.parse(cur.history[i]);
  apply();
  bus.emit("dev:settings", { patch: null, commit: true });
  scheduleSave();
  bus.emit("dev:history");
}

/** History (phase 9): the stored states (JSON strings, oldest first) and the current index. */
export function historyInfo() { return cur ? { list: cur.history, hi: cur.hi } : { list: [], hi: -1 }; }
/** Go back / forward to state i of the history. */
export function goTo(i) { restore(i); }

export function undo() { if (cur) restore(cur.hi - 1); }
export function redo() { if (cur) restore(cur.hi + 1); }

export async function resetAll() {
  if (!cur) return;
  const path = cur.path;
  try {
    const r = await api("/api/develop/reset", { path });
    if (!cur || cur.path !== path) return;
    cur.settings = { ...r.settings };
    commitHistory();
    clearTimeout(saveTimer);
    apply();
    bus.emit("dev:settings", { patch: null, commit: true });
    await uploadThumb(true);
  } catch (e) {
    toast(e.message, "error");
  }
}

function scheduleSave() {
  if (!cur) return;
  cur.dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 700);
}

async function save() {
  if (!cur || !cur.dirty) return;
  const { path, settings } = cur;
  cur.dirty = false;
  try {
    await api("/api/develop/settings", { path, settings });
    await uploadThumb(false);
  } catch (e) {
    toast(t("dev.saveFailed") + " — " + e.message, "error");
  }
}

/** Save now (before switching image or closing). */
export function flush() {
  if (cur && cur.dirty) {
    clearTimeout(saveTimer);
    save();
  }
}

async function uploadThumb(resetOnly) {
  if (!cur) return;
  const path = cur.path;
  try {
    if (!resetOnly) {
      const snap = engine.snapshot(1024);
      const c = document.createElement("canvas");
      c.width = snap.w; c.height = snap.h;
      c.getContext("2d").putImageData(new ImageData(snap.data, snap.w, snap.h), 0, 0);
      const jpeg = c.toDataURL("image/jpeg", 0.9).split(",")[1];
      await api("/api/develop/thumb", { path, jpeg });
    }
    patchItem(path, { v: Date.now() / 1000, developed: !resetOnly });
    bus.emit("lib:thumbs", [path]);
  } catch (e) {
    reportError("thumbnail upload failed", e && e.message);
  }
}

function histogram() {
  if (!cur) return;
  const snap = engine.snapshot(360);
  const { data } = snap;
  bus.emit("dev:scopeimg", snap);
  const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    bins[0][r]++; bins[1][g]++; bins[2][b]++;
    bins[3][Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++;
  }
  bus.emit("dev:histogram", bins);
}

/** Small rendering of the current image with a settings patch (film previews etc.) → JPEG data URL. */
/** As previewWith, loading the patch's LUT first (style thumbnails). */
export async function previewStyle(patch, size = 160) {
  if (!cur) return null;
  const name = patch && patch.lut && patch.lut.name;
  const lut = name ? await loadLut(name) : null;
  if (!cur) return null;
  const prev = engine.lutData;
  if (lut) engine.setLutData(lut);
  const url = previewWith(patch, size);
  if (lut) engine.setLutData(prev);
  return url;
}

export function previewWith(patch, size = 160) {
  if (!cur) return null;
  const saved = engine.p;
  const st = { ...cur.settings, ...patch };
  engine.setParams(params(st, wbMult(st, cur.meta), false, cur.meta, { wbFor: wbFor(cur.meta) }));
  const snap = engine.snapshot(size);
  engine.setParams(saved);
  const c = document.createElement("canvas");
  c.width = snap.w; c.height = snap.h;
  c.getContext("2d").putImageData(new ImageData(snap.data, snap.w, snap.h), 0, 0);
  return c.toDataURL("image/jpeg", 0.85);
}

/** Current camera multipliers of the white balance. */
export function currentMult() { return cur ? wbMult(cur.settings, cur.meta).slice() : null; }

/**
 * Render with explicit WB multipliers and a settings patch (neutral = base look only, geometry kept) and sample a
 * (2r+1)² average around output point fx, fy (0..1) → linear sRGB [r, g, b] 0..1, or null (phase 9: WB picker,
 * Normalize). The engine is restored afterwards.
 */
export function sampleRendered(fx, fy, { mult = null, patch = {}, neutral = false, size = 900, r = 3 } = {}) {
  if (!cur || !engine || !engine.p) return null;
  const saved = engine.p;
  const st = { ...cur.settings, ...patch };
  engine.setParams(params(st, mult || wbMult(st, cur.meta), neutral, cur.meta, { wbFor: wbFor(cur.meta) }));
  const snap = engine.snapshot(size);
  engine.setParams(saved);
  const cx = Math.round(fx * (snap.w - 1)), cy = Math.round(fy * (snap.h - 1));
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const acc = [0, 0, 0];
  let n = 0;
  for (let y = Math.max(0, cy - r); y <= Math.min(snap.h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(snap.w - 1, cx + r); x++) {
      const k = (y * snap.w + x) * 4;
      acc[0] += lin(snap.data[k]); acc[1] += lin(snap.data[k + 1]); acc[2] += lin(snap.data[k + 2]); n++;
    }
  }
  return n ? acc.map((v) => v / n) : null;
}

let offEngine = null;
/** Render and upload the developed thumbnail of another image (after paste/apply style). */
export async function rebuildThumb(path) {
  if (!offEngine) offEngine = new Engine(document.createElement("canvas"));
  const [meta, st] = await Promise.all([api(`/api/develop/source?path=${enc(path)}`), api(`/api/develop/settings?path=${enc(path)}`)]);
  const res = await fetch(`/api/develop/pixels?path=${enc(path)}&res=preview`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  offEngine.setSource(meta, toFloat(await res.arrayBuffer()));
  const name = st.settings.lut && st.settings.lut.name;
  if (name) { const lut = await loadLut(name); if (lut) offEngine.setLutData(lut); }
  offEngine.setParams(params(st.settings, wbMult(st.settings, meta, offEngine), false, meta, { wbFor: wbFor(meta, offEngine) }));
  const snap = offEngine.snapshot(1024);
  offEngine.dispose();
  const c = document.createElement("canvas");
  c.width = snap.w; c.height = snap.h;
  c.getContext("2d").putImageData(new ImageData(snap.data, snap.w, snap.h), 0, 0);
  await api("/api/develop/thumb", { path, jpeg: c.toDataURL("image/jpeg", 0.9).split(",")[1] });
  patchItem(path, { v: Date.now() / 1000, developed: true });
  bus.emit("lib:thumbs", [path]);
}

export function setNeutral(v) { neutral = !!v; apply(); }

/** Split before / after view (phase 9): x 0..1, or null to end it. */
export function setSplit(x) {
  split = x == null ? null : Math.max(0, Math.min(1, x));
  if (cur) apply();
  bus.emit("dev:split", split);
}
export function getSplit() { return split; }

/** Skin tone tool (phase 9): show only the selected skin in colour, the rest in grey (view only, not saved). */
export function setSkinView(v) { skinView = !!v; apply(); bus.emit("dev:skinView", skinView); }
export function getSkinView() { return skinView; }

/** Show the mask of a layer in red (id) or nothing (null). */
export function setShowMask(id) { showMaskId = id || null; apply(); }

/** Render again with the current parameters (after a mask texture changed). */
export function rerender() { if (cur && engine && renderView) engine.render(renderView); }
export function rehistogram() { clearTimeout(histTimer); histTimer = setTimeout(histogram, 250); }

/** Shader parameters for an export: the real settings (no before/after, no crop editing). */
export function exportParams() {
  return cur ? params(cur.settings, wbMult(cur.settings, cur.meta), false, cur.meta, { editCrop: false, wbFor: wbFor(cur.meta) }) : null;
}

/** Crop tool on/off: while on, the engine renders the whole (rotated, straightened) frame. */
export function setEditCrop(on) {
  if (editCrop === !!on) return;
  editCrop = !!on;
  apply();
  if (!editCrop) { clearTimeout(histTimer); histTimer = setTimeout(histogram, 120); }
}
export function editingCrop() { return editCrop; }

/** Output size of the image as displayed now ({w, h} px) or null. */
export function outputSize() { return cur && engine && engine.p ? engine.outputSize() : null; }

/** Geometry (geom.js) of the current image; opts.editCrop: the whole frame. */
export function geometryNow(opts = { editCrop }) { return cur ? geometry(cur.settings, cur.meta.fullSize, opts) : null; }

/** Size of the rotated frame (before the crop) or null. */
export function frameSize() {
  const G = geometryNow({ editCrop: true });
  return G ? { w: G.Wr, h: G.Hr } : null;
}
let focusCfg = { on: false };
/** Focus mask on the viewer (focus-mask.js): {on, thr, color}. */
export function setFocus(f) {
  focusCfg = { ...focusCfg, ...f };
  if (engine) { engine.setFocus(focusCfg); apply(); }
}
export function setClipWarn(v) { if (engine) { engine.clipWarn = !!v; apply(); } }

export function asShotWB() { return cur ? cur.asShot : null; }
export function currentWB() {
  if (!cur) return null;
  const s = cur.settings;
  if (s.wbMode === "custom") return { kelvin: Number(s.wbKelvin) || 5500, tint: Number(s.wbTintC) || 0 };
  if (s.wbMode === "daylight" && cur.meta.kind === "raw") return estimate(cur.meta.xyzToCam, cur.meta.daylight);
  const pr = WB_PRESETS[s.wbMode];
  if (pr && cur.meta.kind === "raw") return { kelvin: pr[0], tint: pr[1] };
  if (s.wbMode === "auto" && cur.meta.kind === "raw") {
    const m = autoMult(cur.meta, engine);
    if (m) { const e = estimate(cur.meta.xyzToCam, m); return { kelvin: Math.round(e.kelvin), tint: Math.round(e.tint) }; }
  }
  return cur.asShot;
}

bus.on("undo", undo);
bus.on("redo", redo);
bus.on("view:beforeAfter", (v) => setNeutral(v));
bus.on("view:clipping", (v) => setClipWarn(v));
window.addEventListener("pagehide", flush);
