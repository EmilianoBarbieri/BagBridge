// BagBridge 3 — virtualized browser (grid or one-row filmstrip) inside #browser.
// Qwen's draft invented a store API and looped events forever; rewritten in review (see _dev/REVIEW_LOG.md).
import {
  getVisible, visibleIndexOf, getItem, getItems, getMeta, getSelection, getPrimary, select, selectNone, openFolder,
  getThumbSize, setThumbSize,
} from "/js/lib/store.js";
import { pickSize, cachedThumb, loadThumb, dropPending, prefetch } from "/js/lib/thumbs.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el } from "/js/ui-kit.js";
import { isMac } from "/js/shortcuts.js";
import { getLayout } from "/js/layout.js";

const GAP = 8;
const PAD = 10;
const CAPTION = 30;
const NO_THUMB = new Set(["audio", "model3d", "hdr"]);
const KIND_ICON = { folder: "folder", video: "film", audio: "music", pdf: "pdf", model3d: "cube", hdr: "image", raw: "image", image: "image", other: "file" };

let browser, scroller, canvas, emptyEl;
let geo = { mode: "grid", cols: 1, cellW: 160, cellH: 190, thumb: 160, count: 0 };
const active = new Map();   // path -> cell record
const free = [];            // recycled cell records
let rafPending = false;
let pendingSingle = null;   // path to single-select on click (multi-selection drag support)
let selected = new Set();
let dragOverCell = null;

// ------------------------------------------------------------------ geometry
function computeGeometry() {
  const w = scroller.clientWidth || 800;
  const h = scroller.clientHeight || 220;
  const size = getThumbSize();
  const items = getVisible();
  const strip = getLayout().browser === "bottom" && h < 2 * (size + CAPTION + GAP) + 2 * PAD;
  if (strip) {
    const thumb = Math.max(48, h - 2 * PAD - CAPTION);
    geo = { mode: "strip", cols: 1, cellW: thumb, cellH: thumb + CAPTION, thumb, count: items.length };
    canvas.style.width = `${Math.max(0, 2 * PAD + items.length * (thumb + GAP) - GAP)}px`;
    canvas.style.height = `${h}px`;
  } else {
    const cols = Math.max(1, Math.floor((w - 2 * PAD + GAP) / (size + GAP)));
    const cellW = Math.max(40, Math.floor((w - 2 * PAD - (cols - 1) * GAP) / cols));
    const rows = Math.ceil(items.length / cols);
    geo = { mode: "grid", cols, cellW, cellH: cellW + CAPTION, thumb: cellW, count: items.length };
    canvas.style.width = "100%";
    canvas.style.height = `${Math.max(0, 2 * PAD + rows * (geo.cellH + GAP) - GAP)}px`;
  }
  browser.dataset.mode = geo.mode;
}

function posOf(i) {
  if (geo.mode === "strip") return { x: PAD + i * (geo.cellW + GAP), y: PAD };
  return { x: PAD + (i % geo.cols) * (geo.cellW + GAP), y: PAD + Math.floor(i / geo.cols) * (geo.cellH + GAP) };
}

/** [first, last) indices to render, and [vFirst, vLast) actually inside the viewport. */
function ranges() {
  const n = geo.count;
  if (geo.mode === "strip") {
    const step = geo.cellW + GAP;
    const a = Math.floor((scroller.scrollLeft - PAD) / step);
    const b = Math.ceil((scroller.scrollLeft + scroller.clientWidth - PAD) / step);
    return { first: Math.max(0, a - 6), last: Math.min(n, b + 6), vFirst: Math.max(0, a), vLast: Math.min(n, b) };
  }
  const step = geo.cellH + GAP;
  const a = Math.floor((scroller.scrollTop - PAD) / step);
  const b = Math.ceil((scroller.scrollTop + scroller.clientHeight - PAD) / step);
  const c = geo.cols;
  return { first: Math.max(0, (a - 2) * c), last: Math.min(n, (b + 2) * c), vFirst: Math.max(0, a * c), vLast: Math.min(n, b * c) };
}

// ------------------------------------------------------------------ cells
function makeCell() {
  const img = el("img", { class: "lib-img", draggable: "false", decoding: "async", alt: "" });
  const kind = el("span", { class: "lib-kind" });
  const badge = el("span", { class: "lib-badge" });
  const dot = el("span", { class: "lib-dot" });
  const name = el("span", { class: "lib-name" });
  const stars = el("span", { class: "lib-stars" });
  const node = el("div", { class: "lib-cell", draggable: "true" },
    el("div", { class: "lib-thumb" }, img, kind, badge),
    el("div", { class: "lib-caption" }, dot, name, stars));
  img.addEventListener("load", () => img.classList.add("ready"));
  canvas.appendChild(node);
  return { node, img, kind, badge, dot, name, stars, path: null, handle: null, size: 0, kindIcon: "" };
}

function release(rec) {
  if (rec.handle) rec.handle.cancel();
  rec.handle = null;
  rec.path = null;
  rec.node.style.display = "none";
  rec.node.removeAttribute("data-path");
  free.push(rec);
}

function setKindIcon(rec, name) {
  if (rec.kindIcon === name) return;
  rec.kindIcon = name;
  rec.kind.replaceChildren();
  if (name) rec.kind.appendChild(el("span", { class: "ico" }, icon(name, 32)));
}

function fillCaption(rec, item) {
  const m = getMeta(item.path);
  const rating = m ? m.rating : 0;
  rec.node.dataset.label = (m && m.label) || "";
  rec.node.classList.toggle("rejected", rating === -1);
  rec.stars.replaceChildren();
  if (rating === -1) rec.stars.appendChild(el("span", { class: "ico" }, icon("reject", 10)));
  else for (let s = 0; s < rating; s++) rec.stars.appendChild(el("span", { class: "ico" }, icon("star-filled", 10)));
}

function requestThumb(rec, item, priority) {
  const size = pickSize(geo.thumb);
  if (rec.size >= size && (rec.img.src || rec.handle)) return;       // already showing/loading a big enough one
  if (rec.handle) rec.handle.cancel();
  rec.size = size;
  const hit = cachedThumb(item, size);
  if (hit) {
    rec.img.src = hit;
    rec.node.classList.remove("no-thumb");
    return;
  }
  const path = item.path;
  const h = loadThumb(item, size, priority);
  rec.handle = h;
  h.promise.then((url) => {
    if (rec.handle === h) rec.handle = null;
    if (rec.path !== path) return;
    if (url) {
      rec.img.src = url;
      rec.node.classList.remove("no-thumb");
    } else if (!rec.img.src) {
      rec.node.classList.add("no-thumb");
    }
  });
}

function fillCell(rec, item) {
  rec.path = item.path;
  rec.node.dataset.path = item.path;
  rec.node.classList.toggle("is-folder", item.isDir);
  rec.node.classList.toggle("developed", !!item.developed);
  rec.node.classList.toggle("variant", !!item.variant);
  rec.name.textContent = item.name;
  rec.node.title = item.name;
  rec.badge.textContent = item.isDir ? "" : (item.ext || "").toUpperCase();
  rec.img.removeAttribute("src");
  rec.img.classList.remove("ready");
  rec.size = 0;
  const kind = item.isDir ? "folder" : item.kind;
  setKindIcon(rec, KIND_ICON[kind] || "file");
  rec.node.classList.toggle("no-thumb", item.isDir || NO_THUMB.has(kind));
  fillCaption(rec, item);
}

function render() {
  rafPending = false;
  if (!scroller) return;
  const items = getVisible();
  const showEmpty = items.length === 0;
  emptyEl.hidden = !showEmpty;
  if (showEmpty) emptyEl.textContent = t(getItems().length ? "lib.emptyFiltered" : "lib.empty");
  const { first, last, vFirst, vLast } = ranges();
  const wanted = new Set();
  for (let i = first; i < last; i++) wanted.add(items[i].path);
  for (const [path, rec] of active) {
    if (!wanted.has(path)) { release(rec); active.delete(path); }
  }
  for (let i = first; i < last; i++) {
    const item = items[i];
    let rec = active.get(item.path);
    if (!rec) {
      rec = free.pop() || makeCell();
      fillCell(rec, item);
      active.set(item.path, rec);
    }
    const p = posOf(i);
    const s = rec.node.style;
    s.display = "";
    s.transform = `translate(${p.x}px, ${p.y}px)`;
    s.width = `${geo.cellW}px`;
    s.height = `${geo.cellH}px`;
    rec.node.classList.toggle("selected", selected.has(item.path));
    rec.node.classList.toggle("primary", item.path === getPrimary());
    if (!item.isDir && !NO_THUMB.has(item.kind)) requestThumb(rec, item, i >= vFirst && i < vLast ? 0 : 1);
  }
  if (last < items.length) prefetch(items.slice(last, last + 200), pickSize(geo.thumb));
}

function schedule() {
  if (!rafPending) { rafPending = true; requestAnimationFrame(render); }
}

function relayout(keepPrimary = true) {
  const prim = keepPrimary ? getPrimary() : null;
  const wasVisible = prim && isFullyVisible(prim);
  computeGeometry();
  render();
  if (wasVisible) ensureVisible(prim);
}

function isFullyVisible(path) {
  const i = visibleIndexOf(path);
  if (i < 0) return false;
  const p = posOf(i);
  if (geo.mode === "strip") return p.x >= scroller.scrollLeft && p.x + geo.cellW <= scroller.scrollLeft + scroller.clientWidth;
  return p.y >= scroller.scrollTop && p.y + geo.cellH <= scroller.scrollTop + scroller.clientHeight;
}

// ------------------------------------------------------------------ public
export function getColumns() { return geo.mode === "strip" ? 1 : geo.cols; }
export function getMode() { return geo.mode; }

export function ensureVisible(path) {
  const i = visibleIndexOf(path);
  if (i < 0 || !scroller) return;
  const p = posOf(i);
  if (geo.mode === "strip") {
    if (p.x - PAD < scroller.scrollLeft) scroller.scrollLeft = p.x - PAD;
    else if (p.x + geo.cellW + PAD > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = p.x + geo.cellW + PAD - scroller.clientWidth;
  } else {
    if (p.y - PAD < scroller.scrollTop) scroller.scrollTop = p.y - PAD;
    else if (p.y + geo.cellH + PAD > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = p.y + geo.cellH + PAD - scroller.clientHeight;
  }
  schedule();
}

export function refreshCells(paths) {
  const list = paths ? paths.map((p) => active.get(p)).filter(Boolean) : [...active.values()];
  for (const rec of list) {
    const item = getItem(rec.path);
    if (item) fillCaption(rec, item);
  }
}

// ------------------------------------------------------------------ events
const cellOf = (target) => target.closest && target.closest(".lib-cell");

function onPointerDown(e) {
  if (e.button !== 0) return;
  const cell = cellOf(e.target);
  if (!cell) {
    if (e.target === scroller || e.target === canvas) selectNone();
    return;
  }
  const path = cell.dataset.path;
  pendingSingle = null;
  if (isMac ? e.metaKey : e.ctrlKey) select(path, "toggle");
  else if (e.shiftKey) select(path, "range");
  else if (!selected.has(path)) select(path, "single");
  else pendingSingle = path;            // keep the multi-selection if this turns into a drag
}

function onClick(e) {
  const cell = cellOf(e.target);
  if (cell && pendingSingle === cell.dataset.path && !e.shiftKey && !(isMac ? e.metaKey : e.ctrlKey)) {
    select(pendingSingle, "single");
  }
  pendingSingle = null;
}

function onDblClick(e) {
  const cell = cellOf(e.target);
  if (!cell) return;
  const item = getItem(cell.dataset.path);
  if (!item) return;
  if (item.isDir) openFolder(item.path).catch(() => {});
  else bus.emit("lib:open", item.path);
}

function onContext(e) {
  e.preventDefault();
  const cell = cellOf(e.target);
  const path = cell ? cell.dataset.path : null;
  if (path && !selected.has(path)) select(path, "single");
  bus.emit("lib:context", { x: e.clientX, y: e.clientY, path });
}

function onDragStart(e) {
  const cell = cellOf(e.target);
  if (!cell) return;
  pendingSingle = null;
  const path = cell.dataset.path;
  const paths = selected.has(path) ? getSelection() : [path];
  e.dataTransfer.setData("application/x-bbc-paths", JSON.stringify(paths));
  e.dataTransfer.setData("text/plain", paths.join("\n"));
  e.dataTransfer.effectAllowed = "copyMove";
  const img = cell.querySelector(".lib-img");
  if (img && img.src) e.dataTransfer.setDragImage(img, 24, 24);
}

function dropCell(e) {
  const cell = cellOf(e.target);
  return cell && cell.classList.contains("is-folder") && e.dataTransfer.types.includes("application/x-bbc-paths") ? cell : null;
}

function setDragOver(cell) {
  if (dragOverCell && dragOverCell !== cell) dragOverCell.classList.remove("drop-target");
  dragOverCell = cell;
  if (cell) cell.classList.add("drop-target");
}

function onDragOver(e) {
  const cell = dropCell(e);
  setDragOver(cell);
  if (cell) {
    e.preventDefault();
    e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
  }
}

function onDrop(e) {
  const cell = dropCell(e);
  setDragOver(null);
  if (!cell) return;
  e.preventDefault();
  let paths = [];
  try { paths = JSON.parse(e.dataTransfer.getData("application/x-bbc-paths")); } catch (err) { return; }
  const dest = cell.dataset.path;
  paths = paths.filter((p) => p !== dest);
  if (paths.length) bus.emit("lib:drop", { paths, dest, copy: e.altKey });
}

function onWheel(e) {
  if (!(e.ctrlKey || e.metaKey) || geo.mode !== "grid") return;
  e.preventDefault();
  setThumbSize(getThumbSize() + (e.deltaY > 0 ? -16 : 16));
}

export function initGrid() {
  browser = document.getElementById("browser");
  browser.classList.add("lib-browser");
  scroller = el("div", { class: "lib-scroller" });
  canvas = el("div", { class: "lib-canvas" });
  emptyEl = el("div", { class: "lib-empty", hidden: true }, t("lib.noFolder"));
  scroller.appendChild(canvas);
  browser.replaceChildren(scroller, emptyEl);
  emptyEl.hidden = false;

  scroller.addEventListener("scroll", schedule, { passive: true });
  scroller.addEventListener("pointerdown", onPointerDown);
  scroller.addEventListener("click", onClick);
  scroller.addEventListener("dblclick", onDblClick);
  scroller.addEventListener("contextmenu", onContext);
  scroller.addEventListener("dragstart", onDragStart);
  scroller.addEventListener("dragover", onDragOver);
  scroller.addEventListener("dragleave", (e) => { if (!scroller.contains(e.relatedTarget)) setDragOver(null); });
  scroller.addEventListener("drop", onDrop);
  scroller.addEventListener("wheel", onWheel, { passive: false });
  new ResizeObserver(() => relayout()).observe(scroller);

  bus.on("lib:folder", () => {
    dropPending();
    for (const rec of active.values()) release(rec);
    active.clear();
    scroller.scrollTop = 0;
    scroller.scrollLeft = 0;
  });
  bus.on("lib:items", () => { for (const rec of active.values()) release(rec); active.clear(); relayout(false); });
  bus.on("lib:view", () => relayout());
  bus.on("lib:thumbsize", () => relayout());
  bus.on("layout", () => relayout());
  bus.on("lang", () => schedule());
  bus.on("lib:selection", ({ paths, primary }) => {
    selected = new Set(paths);
    for (const [path, rec] of active) {
      rec.node.classList.toggle("selected", selected.has(path));
      rec.node.classList.toggle("primary", path === primary);
    }
  });
  bus.on("lib:meta", (paths) => refreshCells(paths));
  bus.on("lib:thumbs", (paths) => {              // developed thumbnail changed: reload those cells
    for (const p of paths) {
      const rec = active.get(p);
      const item = getItem(p);
      if (!rec || !item) continue;
      if (rec.handle) rec.handle.cancel();
      rec.handle = null;
      rec.size = 0;
      rec.node.classList.toggle("developed", !!item.developed);
      requestThumb(rec, item, 0);
    }
  });
  computeGeometry();
}
