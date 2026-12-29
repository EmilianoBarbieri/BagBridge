// BagBridge 3 — image viewer in #viewer for the library (fit / 100 %, pan, multi view, video/PDF).
// (Qwen's task looped without output; written in review, see _dev/REVIEW_LOG.md.)
import { getItem, getMeta, getSelection, getPrimary, select } from "/js/lib/store.js";
import { cachedThumb, previewUrl } from "/js/lib/thumbs.js";
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t, getLang } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, iconButton, toast } from "/js/ui-kit.js";
import { getState, setState } from "/js/state.js";
import { registerShortcut } from "/js/shortcuts.js";
import * as dev from "/js/dev/session.js";

const MAX_MULTI = 12;
let root, stage, img, infoEl, vtName, vtMeta, zoomBtn;
let cur = null;                         // {path, full: {w, h} | null, nat: {w, h}, fullRequested}
let view = { mode: "fit", scale: 1, x: 0, y: 0 };
let renderTimer = 0;
let dragging = null;
let spaceDown = false;
const details = new Map();              // `${path}|${mtime}` -> details answer

const enc = encodeURIComponent;
const fileUrl = (p) => `/api/file?path=${enc(p)}`;

async function getDetails(item) {
  const key = `${item.path}|${item.mtime}`;
  if (details.has(key)) return details.get(key);
  const d = await api(`/api/meta/details?path=${enc(item.path)}`);
  if (details.size > 50) details.delete(details.keys().next().value);
  details.set(key, d);
  return d;
}

function fmtMeta(ex) {
  if (!ex) return "";
  return [ex.camera, ex.exposure && (ex.exposure.endsWith("s") ? ex.exposure : `${ex.exposure} s`), ex.fnumber && `f/${ex.fnumber}`, ex.iso && `ISO ${ex.iso}`,
    ex.focal && `${Math.round(ex.focal)} mm`].filter(Boolean).join(" · ");
}

// ------------------------------------------------------------------ transform
function fullSize() {
  if (cur && cur.dev) { const o = dev.outputSize(); if (o) return o; }      // developed: the cropped output
  return (cur && (cur.full || cur.nat)) || { w: 1, h: 1 };
}

/** The viewer's root element (overlays such as the crop tool attach here). */
export function viewerRoot() { return root; }

function fitScale() {
  const f = fullSize();
  const s = Math.min(root.clientWidth / f.w, root.clientHeight / f.h);
  return Math.min(s, 1 / (window.devicePixelRatio || 1) * 2);    // small images: at most 2 CSS px per image px
}

function apply() {
  if (!img || !cur) return;
  const f = fullSize();
  const dpr = window.devicePixelRatio || 1;
  const cssScale = view.mode === "fit" ? fitScale() : view.scale / dpr;   // view.scale: device px per image px
  const w = f.w * cssScale;
  const h = f.h * cssScale;
  if (view.mode === "fit") {
    view.x = (root.clientWidth - w) / 2;
    view.y = (root.clientHeight - h) / 2;
  } else {
    view.x = w <= root.clientWidth ? (root.clientWidth - w) / 2 : Math.min(0, Math.max(root.clientWidth - w, view.x));
    view.y = h <= root.clientHeight ? (root.clientHeight - h) / 2 : Math.min(0, Math.max(root.clientHeight - h, view.y));
  }
  img.style.width = `${w}px`;
  img.style.height = `${h}px`;
  img.style.transform = `translate(${view.x}px, ${view.y}px)`;
  if (cur.dev) {
    dev.render({ x: view.x, y: view.y, w, h });
    scheduleDetail(cssScale * dpr);
  }
  bus.emit("view:changed", { x: view.x, y: view.y, w, h });
  root.classList.toggle("zoomed", view.mode !== "fit");
  const pct = Math.round((view.mode === "fit" ? cssScale * dpr : view.scale) * 100);
  if (zoomBtn) zoomBtn.textContent = view.mode === "fit" ? `${t("lib.viewer.fit")} · ${pct}%` : `${pct}%`;
  // the 2048 preview is upscaled: fetch the full-size one once
  if (!cur.dev && cur.nat && w * dpr > cur.nat.w * 1.05 && !cur.fullRequested && cur.item && ["raw", "image"].includes(cur.item.kind)) {
    cur.fullRequested = true;
    loadInto(previewUrl(cur.item, true), cur.path);
  }
}

// ------------------------------------------------------------------ full-resolution detail (developed view)
let detailTimer = 0;
let detailSeq = 0;
let detailHave = null;          // [x0, y0, x1, y1] in full px

function scheduleDetail(devicePxPerFullPx) {
  clearTimeout(detailTimer);
  const meta = dev.current() && dev.current().meta;
  if (!meta || !cur || !cur.dev) return;
  const G = dev.geometryNow();
  const srcPerOut = G ? Math.max(1e-6, G.zoom) : 1;
  if ((devicePxPerFullPx / srcPerOut) * meta.fullSize[0] <= meta.width * 1.05) return;     // the preview is sharp enough
  detailTimer = setTimeout(loadDetail, 220);
}

async function loadDetail() {
  const d = dev.current();
  if (!d || !cur || !cur.dev || d.path !== cur.path) return;
  const dpr = window.devicePixelRatio || 1;
  const css = view.mode === "fit" ? fitScale() : view.scale / dpr;
  const out = fullSize();
  // visible part of the output image (+25 %), then the source rectangle it needs through the geometry
  let o0 = -view.x / css, p0 = -view.y / css, o1 = (root.clientWidth - view.x) / css, p1 = (root.clientHeight - view.y) / css;
  const mx = (o1 - o0) * 0.25, my = (p1 - p0) * 0.25;
  o0 = Math.max(0, o0 - mx); p0 = Math.max(0, p0 - my); o1 = Math.min(out.w, o1 + mx); p1 = Math.min(out.h, p1 + my);
  if (o1 <= o0 || p1 <= p0) return;
  const { srcBBox, retouchRegion } = await import("/js/dev/geom.js");
  const G = dev.geometryNow();
  if (!G) return;
  // retouch (phase 9): clone sources outside the view are loaded at full resolution too
  const [x0, y0, x1, y1] = retouchRegion(srcBBox(G, [o0, p0, o1, p1], 4), dev.get("retouch"), G.W, G.H);
  if (x1 <= x0 || y1 <= y0) return;
  if (detailHave && x0 >= detailHave[0] && y0 >= detailHave[1] && x1 <= detailHave[2] && y1 <= detailHave[3]) return;
  const seq = ++detailSeq;
  root.classList.add("loading-detail");
  try {
    const res = await fetch(`/api/develop/pixels?path=${encodeURIComponent(d.path)}&res=full&x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}`, { credentials: "same-origin" });
    if (!res.ok || seq !== detailSeq || !dev.isActive(d.path)) return;
    const reg = (res.headers.get("X-BBC-Region") || "").split(",").map(Number);
    const { toFloat } = await import("/js/dev/engine.js");
    dev.getEngine().setDetail(toFloat(await res.arrayBuffer()), reg);
    detailHave = reg;
    apply();
  } catch (e) {
    /* keep the preview */
  } finally {
    if (seq === detailSeq) root.classList.remove("loading-detail");
  }
}

export function zoomFit() {
  view.mode = "fit";
  apply();
}

export function zoomTo(scale, cx, cy) {
  if (!cur) return;
  const dpr = window.devicePixelRatio || 1;
  const oldCss = view.mode === "fit" ? fitScale() : view.scale / dpr;
  const s = Math.max(0.05, Math.min(8, scale));
  cx = cx ?? root.clientWidth / 2;
  cy = cy ?? root.clientHeight / 2;
  const ix = (cx - view.x) / oldCss;               // image px under the cursor stays under the cursor
  const iy = (cy - view.y) / oldCss;
  view.mode = "manual";
  view.scale = s;
  view.x = cx - ix * (s / dpr);
  view.y = cy - iy * (s / dpr);
  apply();
}

export function zoomBy(factor, cx, cy) {
  const dpr = window.devicePixelRatio || 1;
  const now = view.mode === "fit" ? fitScale() * dpr : view.scale;
  zoomTo(now * factor, cx, cy);
}

export function getZoom() {
  return { mode: view.mode, scale: view.mode === "fit" ? fitScale() * (window.devicePixelRatio || 1) : view.scale };
}

export function toggleInfo() {
  const on = !getState("viewer.info", true);
  setState("viewer.info", on);
  if (infoEl) infoEl.hidden = !on;
}

// ------------------------------------------------------------------ rendering
function loadInto(url, path) {
  const probe = new Image();
  probe.decoding = "async";
  probe.onload = () => {
    if (!cur || cur.path !== path || !img) return;
    cur.nat = { w: probe.naturalWidth, h: probe.naturalHeight };
    if (!cur.full) cur.full = cur.nat;
    img.src = url;
    img.classList.remove("lib-lowres");
    apply();
  };
  probe.src = url;
}

function emptyState() {
  return el("div", { class: "empty-state" }, el("span", { class: "empty-icon" }, icon("image", 40)),
    el("span", null, t("viewer.empty.title")), el("span", null, t("viewer.empty.hint")));
}

function infoOverlay(item, d) {
  const m = getMeta(item.path);
  const ex = d && d.exif;
  const stars = m && m.rating > 0 ? "★".repeat(m.rating) : (m && m.rating === -1 ? "✕" : "");
  const when = ex && ex.captured ? new Date(ex.captured).toLocaleString(getLang()) : "";
  const dims = ex && ex.width ? `${ex.width} × ${ex.height}` : "";
  return el("div", { class: "lib-view-info", hidden: !getState("viewer.info", true) },
    el("span", { class: "lib-dot", dataset: { label: (m && m.label) || "" } }),
    el("span", { class: "lib-view-name" }, item.name),
    el("span", { class: "muted" }, [when, dims].filter(Boolean).join(" · ")),
    stars && el("span", { class: "lib-view-stars" }, stars));
}

function renderOther(item) {
  if (item.kind === "video") return el("video", { class: "lib-media", controls: true, preload: "metadata", src: fileUrl(item.path) });
  if (item.kind === "audio") {
    return el("div", { class: "lib-view-other" }, el("span", { class: "ico" }, icon("music", 64)), el("div", null, item.name),
      el("audio", { controls: true, preload: "metadata", src: fileUrl(item.path) }));
  }
  if (item.kind === "pdf") return el("iframe", { class: "lib-pdf", src: fileUrl(item.path), title: item.name });
  const ico = item.isDir ? "folder" : item.kind === "model3d" ? "cube" : "file";
  return el("div", { class: "lib-view-other" }, el("span", { class: "ico" }, icon(ico, 64)), el("div", { class: "lib-view-name" }, item.name),
    item.isDir ? el("div", { class: "muted" }, t("lib.viewer.openFolder"))
      : el("button", { class: "btn", onclick: () => api("/api/open-default", { path: item.path }).catch((e) => toast(e.message, "error")) }, t("lib.openDefault")));
}

function renderSingle(item) {
  const isImage = ["raw", "image"].includes(item.kind);
  if (!isImage) {
    dev.unload();
    cur = null;
    root.replaceChildren(renderOther(item));
    return;
  }
  cur = { path: item.path, item, full: null, nat: null, fullRequested: false, dev: false };
  detailHave = null;
  detailSeq++;
  img = el("img", { class: "lib-view-img", draggable: "false", alt: "" });
  stage = el("div", { class: "lib-stage" }, img);
  infoEl = infoOverlay(item, null);
  root.replaceChildren(stage, infoEl);
  view.mode = "fit";
  const low = cachedThumb(item, 256);
  if (low) {
    img.src = low;
    img.classList.add("lib-lowres");
    const probe = new Image();
    probe.onload = () => {
      if (cur && cur.path === item.path && !cur.nat) { cur.nat = { w: probe.naturalWidth, h: probe.naturalHeight }; apply(); }
    };
    probe.src = low;
  }
  if (dev.available()) {
    const canvas = dev.getCanvas();
    canvas.hidden = true;
    stage.appendChild(canvas);
    dev.load(item).then((ready) => {
      if (!ready || !cur || cur.path !== item.path) return;
      const [fw, fh] = dev.current().meta.fullSize;
      cur.full = { w: fw, h: fh };
      cur.nat = cur.nat || { w: dev.current().meta.width, h: dev.current().meta.height };
      cur.dev = true;
      canvas.hidden = false;
      img.hidden = true;
      apply();
    }).catch((e) => {
      loadInto(previewUrl(item), item.path);          // not decodable by the engine: plain preview
      reportDevError(item, e);
    });
  } else {
    loadInto(previewUrl(item), item.path);
  }
  getDetails(item).then((d) => {
    if (!cur || cur.path !== item.path) return;
    const ex = d.exif || {};
    if (ex.width && ex.height && !cur.dev) {
      const o = ex.orientation || 1;
      cur.full = o >= 5 ? { w: ex.height, h: ex.width } : { w: ex.width, h: ex.height };
      // embedded previews can have another aspect (e.g. cropped sensors): trust the decoded image's aspect
      if (cur.nat && Math.abs(cur.full.w / cur.full.h - cur.nat.w / cur.nat.h) > 0.02) cur.full = cur.nat;
      apply();
    }
    const fresh = infoOverlay(item, d);
    infoEl.replaceWith(fresh);
    infoEl = fresh;
  }).catch(() => {});
}

function reportDevError(item, e) {
  import("/js/api.js").then(({ reportError }) => reportError("develop load failed", `${item.path}: ${e && e.message}`));
}

function renderMulti(paths, primary) {
  dev.unload();
  cur = null;
  const n = paths.length;
  const cols = Math.ceil(Math.sqrt(n));
  const grid = el("div", { class: "lib-multi", style: { gridTemplateColumns: `repeat(${cols}, 1fr)` } });
  for (const p of paths) {
    const item = getItem(p);
    if (!item) continue;
    const pic = ["raw", "image"].includes(item.kind)
      ? el("img", { src: cachedThumb(item, 512) || previewUrl(item), alt: "", draggable: "false" })
      : el("span", { class: "ico" }, icon(item.isDir ? "folder" : "file", 48));
    if (pic.tagName === "IMG" && cachedThumb(item, 512)) {
      const hi = new Image();
      hi.onload = () => { pic.src = hi.src; };
      hi.src = previewUrl(item);
    }
    grid.appendChild(el("div", { class: "lib-tile" + (p === primary ? " primary" : ""), onclick: () => select(p, "add") },
      el("div", { class: "lib-tile-pic" }, pic), el("div", { class: "lib-tile-name" }, item.name)));
  }
  root.replaceChildren(grid);
}

function render() {
  renderTimer = 0;
  const primary = getPrimary();
  const sel = getSelection();
  const item = primary ? getItem(primary) : null;
  vtName.textContent = item ? item.name : "";
  vtMeta.textContent = "";
  if (!item) {
    dev.unload();
    cur = null;
    root.replaceChildren(emptyState());
    return;
  }
  if (sel.length >= 2 && sel.length <= MAX_MULTI) renderMulti(sel, primary);
  else if (!cur || cur.path !== item.path) renderSingle(item);
  if (!item.isDir) {
    getDetails(item).then((d) => { if (getPrimary() === item.path) vtMeta.textContent = fmtMeta(d.exif); }).catch(() => {});
  }
}

function schedule() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 30);
}

// ------------------------------------------------------------------ input
function onWheel(e) {
  if (!cur) return;
  e.preventDefault();
  const r = root.getBoundingClientRect();
  // zoom: trackpad pinch in Chrome/Edge (ctrl + wheel), Cmd/Ctrl + wheel, and Alt/Option + wheel (phase 9)
  if (e.ctrlKey || e.metaKey || e.altKey) {
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomBy(Math.exp(-dy * (e.ctrlKey && !e.altKey ? 0.01 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
  } else if (view.mode !== "fit") {
    view.x -= e.deltaX;
    view.y -= e.deltaY;
    apply();
  }
}

function onPointerDown(e) {
  if (!cur || e.button !== 0 || view.mode === "fit") return;
  dragging = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  root.setPointerCapture(e.pointerId);
  root.classList.add("panning");
}

function onPointerMove(e) {
  if (!dragging) return;
  view.x = dragging.vx + (e.clientX - dragging.x);
  view.y = dragging.vy + (e.clientY - dragging.y);
  apply();
}

function onPointerUp() {
  dragging = null;
  root.classList.remove("panning");
}

function onDblClick(e) {
  if (!cur) return;
  const r = root.getBoundingClientRect();
  if (view.mode === "fit") zoomTo(1, e.clientX - r.left, e.clientY - r.top);
  else zoomFit();
}

export function initViewer() {
  const host = document.getElementById("viewer");
  root = el("div", { class: "lib-viewer" });
  host.replaceChildren(root);
  vtName = el("span", { class: "lib-vt-name" });
  vtMeta = el("span", { class: "lib-vt-meta" });
  zoomBtn = el("button", { class: "lib-vt-zoom", onclick: () => (view.mode === "fit" ? zoomTo(1) : zoomFit()) }, t("lib.viewer.fit"));
  document.getElementById("viewer-toolbar").replaceChildren(vtName, vtMeta, el("div", { class: "lib-vt-zoomgroup" },
    iconButton({ icon: "minus", title: t("lib.viewer.zoomOut"), onClick: () => zoomBy(1 / 1.25) }), zoomBtn,
    iconButton({ icon: "plus", title: t("lib.viewer.zoomIn"), onClick: () => zoomBy(1.25) })));
  root.addEventListener("wheel", onWheel, { passive: false });
  // trackpad pinch in the Mac window (WebKit sends gesture events instead of ctrl + wheel)
  let g0 = null;
  root.addEventListener("gesturestart", (e) => { if (!cur) return; e.preventDefault(); g0 = { s: 1 }; });
  root.addEventListener("gesturechange", (e) => {
    if (!cur || !g0) return;
    e.preventDefault();
    const r = root.getBoundingClientRect();
    zoomBy(e.scale / g0.s, (e.clientX ?? r.left + r.width / 2) - r.left, (e.clientY ?? r.top + r.height / 2) - r.top);
    g0.s = e.scale;
  });
  root.addEventListener("gestureend", (e) => { if (g0) e.preventDefault(); g0 = null; });
  root.addEventListener("pointerdown", onPointerDown);
  root.addEventListener("pointermove", onPointerMove);
  root.addEventListener("pointerup", onPointerUp);
  root.addEventListener("pointercancel", onPointerUp);
  root.addEventListener("dblclick", onDblClick);
  // right click on the picture (Library viewer and Develop): the same menu as on the thumbnails (phase 9)
  root.addEventListener("contextmenu", (e) => {
    const p = getPrimary();
    if (!p) return;
    e.preventDefault();
    bus.emit("lib:context", { x: e.clientX, y: e.clientY, path: p });
  });
  window.addEventListener("keydown", (e) => { if (e.code === "Space" && !spaceDown) { spaceDown = true; root.classList.add("space"); } });
  window.addEventListener("keyup", (e) => { if (e.code === "Space") { spaceDown = false; root.classList.remove("space"); } });
  new ResizeObserver(() => apply()).observe(root);

  bus.on("lib:selection", schedule);
  bus.on("lib:items", () => { if (!cur || !getItem(cur.path)) cur = null; schedule(); });
  bus.on("lib:open", () => zoomFit());
  bus.on("lib:meta", (paths) => {
    if (cur && paths.includes(cur.path) && infoEl) {
      const item = getItem(cur.path);
      const key = `${item.path}|${item.mtime}`;
      const fresh = infoOverlay(item, details.get(key));
      infoEl.replaceWith(fresh);
      infoEl = fresh;
    }
  });
  bus.on("lang", () => { apply(); schedule(); });
  bus.on("dev:geometry", () => { if (cur && cur.dev) apply(); });

  registerShortcut("mod+0", () => zoomFit(), { description: t("lib.viewer.fit") });
  registerShortcut("mod+1", () => zoomTo(1), { description: t("lib.viewer.actual") });
  registerShortcut("mod+plus", () => zoomBy(1.25), { description: t("lib.viewer.zoomIn") });
  registerShortcut("mod+minus", () => zoomBy(1 / 1.25), { description: t("lib.viewer.zoomOut") });
  registerShortcut("i", () => toggleInfo(), { description: t("lib.viewer.info") });
  render();
}
