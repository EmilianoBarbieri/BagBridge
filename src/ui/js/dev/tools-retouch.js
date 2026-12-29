// BagBridge 3 — Retouch tool (phase 9, restored from 2.x): dust, heal and clone spots, Capture One style.
// Spots are stored in the 2.x `retouch` list ({id, type: dust|heal|clone, x, y, sx, sy (normalised source), r (width /
// 1200 units), feather, opacity}), so crop, lens and keystone never move them. The engine applies them on the source
// (base pass); heal and dust match the light and colour of the destination with planes fitted on the rings.
// In the viewer: click = new spot (the source is chosen automatically), drag a spot or its source to move it,
// Alt + click = set the source of the next spot by hand, Delete / Backspace removes the selected spot, Esc ends.
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, slider, segmented, toggle, toast } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import { getState } from "/js/state.js";
import * as dev from "/js/dev/session.js";
import { body } from "/js/dev/tools.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { outToSrc } from "/js/dev/geom.js";
import { srcToOut } from "/js/dev/upright.js";
import { MAX_RETOUCH } from "/js/dev/engine.js";

registerStrings("it", {
  "dev.retouch": "Ritocco", "rt.off": "Spento", "rt.dust": "Polvere", "rt.heal": "Correggi", "rt.clone": "Clona",
  "rt.size": "Dimensione", "rt.feather": "Sfumatura", "rt.opacity": "Opacità", "rt.count": "{n} ritocchi",
  "rt.clear": "Togli tutti", "rt.delete": "Togli il selezionato", "rt.show": "Mostra i punti",
  "rt.hint.off": "Scegli Polvere, Correggi o Clona e fai clic sulla foto.",
  "rt.hint.dust": "Clic su ogni granello di polvere: l'origine viene scelta da sola e il colore adattato. Trascina un cerchio o la sua origine per spostarli; Canc lo toglie; Esc finisce.",
  "rt.hint.heal": "Clic sul difetto: l'origine viene scelta da sola (Alt+clic per sceglierla tu) e la toppa prende luce e colore del posto. Trascina cerchio o origine per spostarli.",
  "rt.hint.clone": "Copia esatta dall'origine, senza adattare il colore. Alt+clic per scegliere l'origine del prossimo punto; trascina cerchio o origine per spostarli.",
  "rt.max": "Al massimo {n} ritocchi per foto", "rt.sourceSet": "Origine impostata: ora fai clic sul punto da correggere",
  "rt.autoTitle": "Polvere automatica", "rt.auto": "Trova e togli la polvere", "rt.sens": "Sensibilità",
  "rt.sens.low": "Bassa", "rt.sens.medium": "Media", "rt.sens.high": "Alta",
  "rt.autoHint": "Cerca i granelli di polvere del sensore (macchie scure tonde, morbide e neutre sulle zone lisce come il cielo) e li toglie; ogni granello resta un punto modificabile",
  "rt.autoBusy": "Cerco la polvere sulla foto a piena risoluzione…", "rt.autoDone": "Granelli di polvere tolti: {n}. Controlla i cerchi verdi: trascina o togli (Canc) quelli sbagliati.",
  "rt.autoNone": "Nessun granello di polvere trovato",
});
registerStrings("en", {
  "dev.retouch": "Retouch", "rt.off": "Off", "rt.dust": "Dust", "rt.heal": "Heal", "rt.clone": "Clone",
  "rt.size": "Size", "rt.feather": "Feather", "rt.opacity": "Opacity", "rt.count": "{n} spots",
  "rt.clear": "Remove all", "rt.delete": "Remove the selected one", "rt.show": "Show spots",
  "rt.hint.off": "Choose Dust, Heal or Clone and click the photo.",
  "rt.hint.dust": "Click each dust speck: the source is chosen automatically and the colour matched. Drag a circle or its source to move them; Delete removes it; Esc ends.",
  "rt.hint.heal": "Click the flaw: the source is chosen automatically (Alt+click to choose it) and the patch takes the light and colour of its place. Drag circle or source to move them.",
  "rt.hint.clone": "Exact copy from the source, colour not matched. Alt+click to choose the source of the next spot; drag circle or source to move them.",
  "rt.max": "At most {n} spots per photo", "rt.sourceSet": "Source set: now click the spot to fix",
  "rt.autoTitle": "Automatic dust", "rt.auto": "Find and remove dust", "rt.sens": "Sensitivity",
  "rt.sens.low": "Low", "rt.sens.medium": "Medium", "rt.sens.high": "High",
  "rt.autoHint": "Looks for sensor dust (round, soft, neutral dark specks on smooth areas such as the sky) and removes it; every speck stays an editable spot",
  "rt.autoBusy": "Looking for dust on the full-resolution photo…", "rt.autoDone": "Dust specks removed: {n}. Check the green circles: drag or delete (Del) any wrong one.",
  "rt.autoNone": "No dust found",
});

const DEF = { dust: { r: 10, feather: 50, opacity: 100 }, heal: { r: 24, feather: 60, opacity: 100 }, clone: { r: 30, feather: 40, opacity: 100 } };
const st = { mode: "off", r: 24, feather: 60, opacity: 100, show: true, selected: null, manualSrc: null };
const SVG = "http://www.w3.org/2000/svg";
let layer = null, svg = null, viewRect = null, drag = null;

const list = () => (Array.isArray(dev.get("retouch")) ? dev.get("retouch") : []);
const write = (next, commit) => dev.set({ retouch: next }, commit);
const geo = () => dev.geometryNow({ editCrop: false });
const uid = () => `rt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const emit = () => bus.emit("dev:retouch");

// ------------------------------------------------------------------ data
/** Add a spot at source px (sx, sy). Returns the spot or null. */
export function addSpot(px, py, type = st.mode, src = null) {
  const G = geo(), c = dev.current();
  if (!G || !c || type === "off") return null;
  const cur = list();
  if (cur.length >= MAX_RETOUCH) { toast(t("rt.max", { n: MAX_RETOUCH }), "info"); return null; }
  const rPx = Math.max(3, st.r * (G.W / 1200));
  let [sx, sy] = src || dev.getEngine().findRetouchSource(px, py, rPx);
  const spot = { id: uid(), type, x: px / G.W, y: py / G.H, sx: sx / G.W, sy: sy / G.H, r: st.r, feather: st.feather, opacity: st.opacity };
  write([...cur, spot], true);
  st.selected = spot.id;
  emit();
  return spot;
}

export function updateSpot(id, patch, commit) {
  write(list().map((s) => (s.id === id ? { ...s, ...patch } : s)), commit);
  emit();
}

export function removeSpot(id) {
  write(list().filter((s) => s.id !== id), true);
  if (st.selected === id) st.selected = null;
  emit();
}

/**
 * Automatic dust removal (phase 9): the server finds round, soft, neutral dark blobs on smooth areas of the
 * full-resolution source; each one becomes a normal Dust spot (automatic source), all in one undo step.
 * Spots that overlap an existing spot are skipped. Returns the number of spots added.
 */
export async function autoDust(sensitivity = "medium") {
  const c = dev.current(), G = geo();
  if (!c || !G) return 0;
  const r = await api("/api/develop/dust", { path: c.path, sensitivity });
  const cur = list(), eng = dev.getEngine(), add = [];
  const room = MAX_RETOUCH - cur.length;
  for (const d of r.spots || []) {
    if (add.length >= room) break;
    const px = d.x * G.W, py = d.y * G.H, rPx = Math.max(3, d.r);
    const clash = [...cur, ...add].some((s) => Math.hypot((s.x - d.x) * G.W, (s.y - d.y) * G.H) < rPx + Math.max(3, (Number(s.r) || 20) * (G.W / 1200)));
    if (clash) continue;
    const [sx, sy] = eng.findRetouchSource(px, py, rPx);
    add.push({ id: uid(), type: "dust", x: d.x, y: d.y, sx: sx / G.W, sy: sy / G.H, r: Math.round(rPx * 1200 / G.W * 10) / 10, feather: 50, opacity: 100, auto: true });
  }
  if (add.length) {
    write([...cur, ...add], true);
    st.selected = null;
    setModeInt("dust");          // show the circles for a check: drag or delete any wrong one
  }
  emit();
  return add.length;
}

export function clearSpots() { write([], true); st.selected = null; emit(); }
export function setMode(m) { setModeInt(m); }
export function selected() { return st.selected; }

// ------------------------------------------------------------------ viewer overlay
const toOut = (G, sx, sy) => {
  const [ox, oy] = srcToOut(G, sx, sy);
  return [viewRect.x + (ox / G.outW) * viewRect.w, viewRect.y + (oy / G.outH) * viewRect.h];
};
function toSrcPx(G, x, y) {
  return outToSrc(G, ((x - viewRect.x) / viewRect.w) * G.outW, ((y - viewRect.y) / viewRect.h) * G.outH);
}
const screenR = (G, rSrc) => rSrc * G.zoom * (viewRect.w / G.outW);
function local(e) { const b = layer.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }

function draw() {
  if (!svg || !viewRect) return;
  const G = geo();
  svg.replaceChildren();
  if (!G) return;
  const mk = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.appendChild(n); return n; };
  for (const s of list()) {
    if (!st.show && s.id !== st.selected) continue;
    const r = screenR(G, Math.max(3, (Number(s.r) || 20) * (G.W / 1200)));
    const [x, y] = toOut(G, s.x * G.W, s.y * G.H), [qx, qy] = toOut(G, s.sx * G.W, s.sy * G.H);
    const sel = s.id === st.selected, cls = `rt-${s.type}` + (sel ? " sel" : "");
    if (sel) {
      mk("line", { x1: x, y1: y, x2: qx, y2: qy, class: "rt-link" });
      mk("circle", { cx: qx, cy: qy, r: Math.max(3, r), class: "rt-src " + cls });
    }
    mk("circle", { cx: x, cy: y, r: Math.max(3, r), class: "rt-dst " + cls });
  }
  if (st.manualSrc) {
    const [x, y] = toOut(G, st.manualSrc[0], st.manualSrc[1]);
    mk("circle", { cx: x, cy: y, r: Math.max(3, screenR(G, st.r * (G.W / 1200))), class: "rt-src manual" });
  }
}

function hit(p) {
  const G = geo();
  if (!G) return null;
  // the selected spot's source first, then destinations from the newest
  const all = list();
  const sel = all.find((s) => s.id === st.selected);
  const R = (s) => Math.max(6, screenR(G, Math.max(3, (Number(s.r) || 20) * (G.W / 1200))));
  if (sel) { const [qx, qy] = toOut(G, sel.sx * G.W, sel.sy * G.H); if (Math.hypot(p.x - qx, p.y - qy) <= R(sel)) return { id: sel.id, part: "src" }; }
  for (let i = all.length - 1; i >= 0; i--) {
    const s = all[i];
    if (!st.show && s.id !== st.selected) continue;
    const [x, y] = toOut(G, s.x * G.W, s.y * G.H);
    if (Math.hypot(p.x - x, p.y - y) <= R(s)) return { id: s.id, part: "dst" };
  }
  return null;
}

function onDown(e) {
  if (e.button !== 0 || !viewRect) return;
  e.preventDefault();
  e.stopPropagation();
  const p = local(e), G = geo();
  if (!G) return;
  const [px, py] = toSrcPx(G, p.x, p.y);
  if (e.altKey && st.mode !== "dust") {
    st.manualSrc = [px, py];
    toast(t("rt.sourceSet"), "info");
    draw();
    return;
  }
  const h = hit(p);
  if (h) {
    st.selected = h.id;
    const s = list().find((x) => x.id === h.id);
    drag = { ...h, start: p, orig: { ...s }, moved: false };
    try { layer.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    emit();
    return;
  }
  if (px < 0 || py < 0 || px > G.W || py > G.H) return;
  addSpot(px, py, st.mode, st.manualSrc);
  st.manualSrc = null;
}

function onMove(e) {
  if (!drag) return;
  const p = local(e), G = geo();
  if (!G) return;
  const [a0, b0] = toSrcPx(G, drag.start.x, drag.start.y), [a1, b1] = toSrcPx(G, p.x, p.y);
  const du = (a1 - a0) / G.W, dv = (b1 - b0) / G.H;
  drag.moved = true;
  const o = drag.orig;
  updateSpot(drag.id, drag.part === "src" ? { sx: o.sx + du, sy: o.sy + dv } : { x: o.x + du, y: o.y + dv, sx: o.sx + du, sy: o.sy + dv }, false);
}

function onUp() {
  if (!drag) return;
  if (drag.moved) updateSpot(drag.id, {}, true);
  drag = null;
}

function onKey(e) {
  if (!layer || e.target.closest && e.target.closest("input, textarea, select")) return;
  if ((e.key === "Delete" || e.key === "Backspace") && st.selected) { e.preventDefault(); e.stopPropagation(); removeSpot(st.selected); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (st.manualSrc) { st.manualSrc = null; draw(); } else setModeInt("off"); }
}

function sync() {
  const want = st.mode !== "off" && !!dev.current() && !!viewerRoot();
  if (want && !layer) {
    layer = el("div", { class: "rt-layer" });
    svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("class", "rt-svg");
    layer.appendChild(svg);
    layer.addEventListener("pointerdown", onDown);
    layer.addEventListener("pointermove", onMove);
    layer.addEventListener("pointerup", onUp);
    layer.addEventListener("pointercancel", onUp);
    viewerRoot().appendChild(layer);
  } else if (!want && layer) {
    layer.remove();
    layer = svg = null;
    drag = null;
  }
  draw();
}

let panel = null;          // {seg, refresh}
function setModeInt(m) {
  st.mode = m;
  if (m !== "off") {
    Object.assign(st, DEF[m]);
    // the retouch tool owns the viewer clicks: other viewer tools step aside
    if (getState("cursorTool", "pan") !== "pan") bus.emit("cursor:set", "pan");
  }
  st.manualSrc = null;
  sync();
  if (panel) panel.refresh();
}

// ------------------------------------------------------------------ panel
function retouchTool(container) {
  const seg = segmented({ items: ["off", "dust", "heal", "clone"].map((v) => ({ value: v, label: t("rt." + v) })), value: st.mode, onChange: (v) => setModeInt(v) });
  const hint = el("div", { class: "dev-note muted" });
  const count = el("div", { class: "dev-note" });
  // the sliders change the selected spot, and the defaults of the next ones
  const apply = (key, v, commit) => { st[key] = v; if (st.selected) updateSpot(st.selected, { [key]: v }, commit); };
  const size = slider({ label: t("rt.size"), min: 2, max: 200, step: 1, value: st.r, defaultValue: 24, format: (v) => String(Math.round(v)),
    onInput: (v) => apply("r", v, false), onChange: (v) => apply("r", v, true) });
  const feather = slider({ label: t("rt.feather"), min: 0, max: 100, step: 1, value: st.feather, defaultValue: 60, format: (v) => Math.round(v) + " %",
    onInput: (v) => apply("feather", v, false), onChange: (v) => apply("feather", v, true) });
  const opacity = slider({ label: t("rt.opacity"), min: 0, max: 100, step: 1, value: st.opacity, defaultValue: 100, format: (v) => Math.round(v) + " %",
    onInput: (v) => apply("opacity", v, false), onChange: (v) => apply("opacity", v, true) });
  const show = toggle({ label: t("rt.show"), value: st.show, onChange: (v) => { st.show = v; draw(); } });
  let sens = "medium";
  const sensSeg = segmented({ items: ["low", "medium", "high"].map((v) => ({ value: v, label: t("rt.sens." + v) })), value: sens, onChange: (v) => { sens = v; } });
  const autoBox = el("div", { class: "rt-auto" });
  const autoBtn = el("button", { class: "btn primary dev-wide-btn", title: t("rt.autoHint"), onclick: async () => {
    autoBox.classList.add("busy");
    const tm = toast(t("rt.autoBusy"), "info", 0);
    try {
      const n = await autoDust(sens);
      toast(n ? t("rt.autoDone", { n }) : t("rt.autoNone"), "info");
    } catch (e) { toast(e.message, "error"); } finally { tm && tm.close && tm.close(); autoBox.classList.remove("busy"); }
  } }, t("rt.auto"));
  autoBox.append(el("div", { class: "dev-sub" }, t("rt.autoTitle")), el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("rt.sens")), sensSeg.el), autoBtn);
  const del = el("button", { class: "btn", onclick: () => { if (st.selected) removeSpot(st.selected); } }, t("rt.delete"));
  const clear = el("button", { class: "btn", onclick: () => clearSpots() }, t("rt.clear"));
  function refresh() {
    seg.set(st.mode);
    hint.textContent = t("rt.hint." + st.mode);
    const n = list().length;
    count.textContent = t("rt.count", { n });
    const s = list().find((x) => x.id === st.selected);
    size.set(s ? Number(s.r) || 20 : st.r);
    feather.set(s ? Number(s.feather ?? 60) : st.feather);
    opacity.set(s ? Number(s.opacity ?? 100) : st.opacity);
    del.disabled = !s;
    clear.disabled = !n;
  }
  panel = { seg, refresh };
  bus.on("dev:retouch", refresh);
  bus.on("dev:settings", ({ patch } = {}) => { if (!patch || "retouch" in patch) { refresh(); draw(); } });
  bus.on("dev:loaded", refresh);
  body(container, (b) => b.append(seg.el, hint, size.el, feather.el, opacity.el, show.el,
    el("div", { class: "dev-row dev-buttons" }, del, clear), count, autoBox));
  refresh();
}

export function registerRetouchTools() {
  registerTool({ id: "dev.retouch", tab: "layers", title: "dev.retouch", order: 20, render: retouchTool });
  bus.on("view:changed", (r) => { viewRect = r; draw(); });
  bus.on("dev:retouch", draw);
  bus.on("dev:settings", ({ patch } = {}) => { if (!patch || "retouch" in patch || "crop" in patch || "geometry" in patch) draw(); });
  bus.on("dev:loaded", () => { st.selected = null; st.manualSrc = null; sync(); });
  // another viewer tool (brush, crop, picker, zoom…) ends retouching
  bus.on("cursor", (name) => { if (name !== "pan" && st.mode !== "off") setModeInt("off"); });
  bus.on("space", () => { if (st.mode !== "off") setModeInt("off"); });
  document.addEventListener("keydown", onKey, true);
}
