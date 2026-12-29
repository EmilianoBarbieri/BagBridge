// BagBridge 3 — library state (Qwen; duplicate declarations, cache and selection order fixed in review).
import { api, ApiError } from "/js/api.js";
import { bus } from "/js/bus.js";
import { getState, setState } from "/js/state.js";
import { toast } from "/js/ui-kit.js";
import { t } from "/js/i18n.js";

export const LABELS = ["Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Gray"];

// ── Internal state ──────────────────────────────────────────────────────────
let folder = null;
let items = [];
let byPath = new Map();
let meta = new Map();
let exif = new Map();
let selection = new Set();
let primary = null;
let anchor = null;
let filter = { minRating: 0, labels: [], kinds: [], text: "", hideRejected: false };
let sort = { key: "name", dir: "asc" };
let visibleCache = null;
let visibleIndex = new Map();   // path -> index in visibleCache
let loadToken = 0;
let thumbSize = 160;

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

// ── Helpers ──────────────────────────────────────────────────────────────────

export function kindGroup(item) {
  if (!item) return "";
  if (item.kind === "raw") return "raw";
  if (item.kind === "image" || item.kind === "hdr") return "image";
  if (item.kind === "video") return "video";
  return "other";
}

export function getMeta(path) {
  return meta.get(path) || null;
}

export function getExif(path) {
  return exif.get(path) || null;
}

/** True when the visible order/filter depends on metadata (then meta changes must re-layout). */
function viewDependsOnMeta() {
  return sort.key === "rating" || filter.minRating !== 0 || filter.labels.length > 0 || filter.hideRejected || !!filter.text;
}

function ratingOf(item) {
  const m = getMeta(item.path);
  return m ? m.rating : 0;
}

function labelOf(item) {
  const m = getMeta(item.path);
  return m ? m.label : "";
}

function tagsOf(item) {
  const m = getMeta(item.path);
  return m ? (m.tags || []) : [];
}

function notesOf(item) {
  const m = getMeta(item.path);
  return m ? (m.notes || "") : "";
}

function capturedOf(item) {
  const e = getExif(item.path);
  if (e && e.captured) return e.captured;
  return new Date(item.mtime * 1000).toISOString();
}

function matchesFilter(item) {
  if (item.isDir) return true;
  const rg = kindGroup(item);
  if (filter.kinds.length > 0 && !filter.kinds.includes(rg)) return false;
  const r = ratingOf(item);
  if (filter.minRating === -1 && r !== -1) return false;
  if (filter.minRating > 0 && r < filter.minRating) return false;
  if (filter.hideRejected && r === -1) return false;
  if (filter.labels.length > 0) {
    const lb = labelOf(item);
    if (!filter.labels.includes(lb)) return false;
  }
  if (filter.text) {
    const q = filter.text.toLowerCase();
    const name = item.name.toLowerCase();
    const tg = tagsOf(item).map(t => t.toLowerCase());
    const nt = (notesOf(item) || "").toLowerCase();
    if (!name.includes(q) && !tg.some(t => t.includes(q)) && !nt.includes(q)) return false;
  }
  return true;
}

function sortItems(a, b) {
  if (a.isDir && !b.isDir) return -1;
  if (!a.isDir && b.isDir) return 1;
  const k = sort.key;
  const d = sort.dir === "desc" ? -1 : 1;
  let cmp = 0;
  if (k === "name") {
    cmp = COLLATOR.compare(a.name, b.name);
  } else if (k === "captured") {
    const ca = capturedOf(a);
    const cb = capturedOf(b);
    cmp = ca < cb ? -1 : ca > cb ? 1 : 0;
    if (cmp === 0) cmp = COLLATOR.compare(a.name, b.name);
  } else if (k === "mtime") {
    cmp = a.mtime - b.mtime;
  } else if (k === "size") {
    cmp = a.size - b.size;
  } else if (k === "rating") {
    const ra = ratingOf(a);
    const rb = ratingOf(b);
    cmp = ra - rb;
  } else if (k === "kind") {
    cmp = COLLATOR.compare(a.kind, b.kind);
  }
  return cmp * d;
}

export function getVisible() {
  if (!visibleCache) {
    visibleCache = items.filter(matchesFilter).sort(sortItems);
    visibleIndex = new Map(visibleCache.map((it, i) => [it.path, i]));
  }
  return visibleCache;
}

export function visibleIndexOf(path) {
  getVisible();
  const i = visibleIndex.get(path);
  return i === undefined ? -1 : i;
}

function emitSelection() {
  const paths = getSelection();
  bus.emit("lib:selection", { paths, primary });
}

function dropInvalidSelection() {
  getVisible();
  let changed = false;
  for (const p of [...selection]) {
    if (!visibleIndex.has(p)) { selection.delete(p); changed = true; }
  }
  if (primary && !visibleIndex.has(primary)) {
    primary = selection.size ? [...selection].pop() : null;
    changed = true;
  }
  if (changed) emitSelection();
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function openFolder(path) {
  const token = ++loadToken;
  try {
    const res = await api(`/api/folder/list?path=${encodeURIComponent(path)}&remember=1`);
    if (token !== loadToken) return;
    folder = { path: res.path, parent: res.parent, crumbs: res.crumbs };
    items = res.items;
    byPath = new Map(items.map(i => [i.path, i]));
    meta.clear();
    exif.clear();
    selection.clear();
    primary = null;
    anchor = null;
    visibleCache = null;
    bus.emit("lib:folder", { path: res.path, parent: res.parent, crumbs: res.crumbs });
    bus.emit("lib:items");

    // Select first non-folder as primary
    const firstFile = items.find(i => !i.isDir);
    if (firstFile) {
      select(firstFile.path, "single");
    }

    // Load metadata in chunks of 300
    const allPaths = items.map(i => i.path);
    for (let i = 0; i < allPaths.length; i += 300) {
      if (token !== loadToken) return;
      const chunk = allPaths.slice(i, i + 300);
      try {
        const batchRes = await api("/api/meta/batch", { paths: chunk });
        if (token !== loadToken) return;
        for (const [p, m] of Object.entries(batchRes.items)) {
          meta.set(p, m);
        }
        invalidateVisible();
        bus.emit("lib:meta", chunk);
        if (viewDependsOnMeta()) bus.emit("lib:view");
      } catch (e) {
        // skip chunk on error
      }
    }

    if (sort.key === "captured") await loadExif(items, token);

    bus.emit("lib:view");
  } catch (e) {
    if (e instanceof ApiError) {
      toast(e.message, "error");
    }
    throw e;
  }
}

export async function refresh() {
  if (!folder) return;
  const token = ++loadToken;
  try {
    const res = await api(`/api/folder/list?path=${encodeURIComponent(folder.path)}`);
    if (token !== loadToken) return;
    folder = { path: res.path, parent: res.parent, crumbs: res.crumbs };
    const oldByPath = byPath;
    const oldMeta = meta;
    const oldExif = exif;
    const oldSelection = new Set(selection);
    const oldPrimary = primary;

    items = res.items;
    byPath = new Map(items.map(i => [i.path, i]));

    // Keep meta for unchanged items (same path and mtime)
    const newMeta = new Map();
    for (const item of items) {
      const old = oldByPath.get(item.path);
      if (old && old.mtime === item.mtime) {
        const m = oldMeta.get(item.path);
        if (m) newMeta.set(item.path, m);
      }
    }
    meta = newMeta;

    // Keep exif for unchanged items
    const newExif = new Map();
    for (const item of items) {
      const old = oldByPath.get(item.path);
      if (old && old.mtime === item.mtime) {
        const e = oldExif.get(item.path);
        if (e) newExif.set(item.path, e);
      }
    }
    exif = newExif;

    // Keep selection/primary that still exist
    selection.clear();
    for (const p of oldSelection) {
      if (byPath.has(p)) selection.add(p);
    }
    if (oldPrimary && byPath.has(oldPrimary)) {
      primary = oldPrimary;
    } else {
      primary = selection.size ? [...selection].pop() : null;
    }

    visibleCache = null;

    bus.emit("lib:items");
    emitSelection();

    // Reload metadata for new/changed items
    const newPaths = items.filter(i => !oldByPath.has(i.path) || oldByPath.get(i.path).mtime !== i.mtime).map(i => i.path);
    for (let i = 0; i < newPaths.length; i += 300) {
      if (token !== loadToken) return;
      const chunk = newPaths.slice(i, i + 300);
      try {
        const batchRes = await api("/api/meta/batch", { paths: chunk });
        if (token !== loadToken) return;
        for (const [p, m] of Object.entries(batchRes.items)) {
          meta.set(p, m);
        }
        invalidateVisible();
        bus.emit("lib:meta", chunk);
        if (viewDependsOnMeta()) bus.emit("lib:view");
      } catch (e) {
        // skip
      }
    }

    if (sort.key === "captured") await loadExif(items.filter((i) => !exif.has(i.path)), token);

    dropInvalidSelection();
    emitSelection();
    bus.emit("lib:view");
  } catch (e) {
    if (e instanceof ApiError) {
      toast(e.message, "error");
    }
    throw e;
  }
}

export function getFolder() {
  return folder;
}

export function getFolderPath() {
  return folder ? folder.path : "";
}

export function getItems() {
  return items;
}

/** Update fields of an item in place (e.g. thumbnail version after developing). */
export function patchItem(path, patch) {
  const it = byPath.get(path);
  if (it) Object.assign(it, patch);
  return it;
}

export function getItem(path) {
  return byPath.get(path);
}

export function getSelection() {
  getVisible();
  return [...selection].filter((p) => visibleIndex.has(p)).sort((a, b) => visibleIndex.get(a) - visibleIndex.get(b));
}

export function getPrimary() {
  return primary;
}

export function getFilter() {
  return { ...filter };
}

export function getSort() {
  return { ...sort };
}

export function select(path, mode) {
  const item = byPath.get(path);
  if (!item) return;
  if (mode === "single") {
    selection.clear();
    selection.add(path);
    primary = path;
    anchor = path;
  } else if (mode === "toggle") {
    if (selection.has(path)) {
      selection.delete(path);
      if (selection.size === 0) {
        primary = null;
        anchor = null;
      } else if (path === primary) {
        primary = [...selection].pop();
      }
    } else {
      selection.add(path);
      primary = path;
      anchor = path;
    }
  } else if (mode === "range") {
    const vis = getVisible();
    if (!anchor || !visibleIndex.has(anchor)) anchor = primary && visibleIndex.has(primary) ? primary : path;
    const a = visibleIndex.get(anchor);
    const b = visibleIndex.get(path);
    if (b === undefined) return;
    selection.clear();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selection.add(vis[i].path);
    primary = path;
  } else if (mode === "add") {
    selection.add(path);
    primary = path;
  }
  emitSelection();
}

export function selectAll() {
  const vis = getVisible();
  selection.clear();
  for (const item of vis) {
    selection.add(item.path);
  }
  primary = vis.length > 0 ? vis[vis.length - 1].path : null;
  emitSelection();
}

export function selectNone() {
  selection.clear();
  primary = null;
  anchor = null;
  emitSelection();
}

export function moveFocus(delta, extend) {
  const vis = getVisible();
  if (!vis.length) return;
  let curIdx = primary ? visibleIndexOf(primary) : -1;
  if (curIdx === -1) curIdx = delta > 0 ? -1 : vis.length;
  const newPath = vis[Math.max(0, Math.min(vis.length - 1, curIdx + delta))].path;
  if (!extend) {
    select(newPath, "single");
  } else {
    select(newPath, "range");
  }
}

export function setFilter(patch) {
  Object.assign(filter, patch);
  visibleCache = null;
  dropInvalidSelection();
  bus.emit("lib:view");
  saveLibraryState();
}

export function setSort(key, dir) {
  sort = { key, dir };
  visibleCache = null;
  bus.emit("lib:view");
  saveLibraryState();
  if (key === "captured") {
    const missing = items.filter((i) => !i.isDir && !exif.has(i.path));
    if (missing.length) loadExif(missing, loadToken).then(() => bus.emit("lib:view"));
  }
}

/** EXIF summaries (capture time) for sorting, in chunks; stale answers are dropped via the load token. */
async function loadExif(list, token) {
  const paths = list.filter((i) => !i.isDir).map((i) => i.path);
  for (let i = 0; i < paths.length; i += 300) {
    if (token !== loadToken) return;
    try {
      const res = await api("/api/meta/exif-batch", { paths: paths.slice(i, i + 300) });
      if (token !== loadToken) return;
      for (const [p, e] of Object.entries(res.items)) exif.set(p, e);
      invalidateVisible();
    } catch (e) {
      // a failed chunk only loses capture-time sorting for those files
    }
  }
}

export async function setMeta(paths, updates) {
  const oldMeta = new Map();
  for (const p of paths) {
    const m = getMeta(p);
    if (m) oldMeta.set(p, { ...m });
  }

  // Optimistic update
  for (const p of paths) {
    let m = getMeta(p);
    if (!m) {
      m = { rating: 0, label: "", tags: [], notes: "", storage: "none" };
      meta.set(p, m);
    }
    if (updates.rating !== undefined) m.rating = updates.rating;
    if (updates.label !== undefined) m.label = updates.label;
    if (updates.notes !== undefined) m.notes = updates.notes;
    if (updates.tags !== undefined) m.tags = [...updates.tags];
    if (updates.addTags) {
      const existing = new Set(m.tags);
      for (const t of updates.addTags) existing.add(t);
      m.tags = [...existing];
    }
    if (updates.removeTags) {
      const removeSet = new Set(updates.removeTags.map((t) => t.toLowerCase()));
      m.tags = m.tags.filter((t) => !removeSet.has(t.toLowerCase()));
    }
  }
  invalidateVisible();
  bus.emit("lib:meta", paths);
  if (viewDependsOnMeta()) { dropInvalidSelection(); bus.emit("lib:view"); }

  try {
    const res = await api("/api/meta/set", { paths, updates });
    for (const [p, m] of Object.entries(res.items)) {
      meta.set(p, m);
    }
    invalidateVisible();
    bus.emit("lib:meta", Object.keys(res.items));
    if (res.errors && res.errors.length > 0) {
      toast(t("lib.metaErrors", { n: res.errors.length }), "warning");
    }
  } catch (e) {
    // Restore old values
    for (const p of paths) {
      const old = oldMeta.get(p);
      if (old) {
        meta.set(p, old);
      } else {
        meta.delete(p);
      }
    }
    invalidateVisible();
    bus.emit("lib:meta", paths);
    if (e instanceof ApiError) {
      toast(e.message, "error");
    }
  }
}

export function onItemsChanged() {
  refresh();
}

export function setThumbSize(px) {
  thumbSize = Math.max(64, Math.min(400, px));
  bus.emit("lib:thumbsize", thumbSize);
  saveLibraryState();
}

export function getThumbSize() {
  return thumbSize;
}

export function invalidate() {
  visibleCache = null;
  bus.emit("lib:view");
}

function invalidateVisible() {
  visibleCache = null;
}

function saveLibraryState() {
  setState("library", { filter, sort, thumbSize });
}

// ── Init ─────────────────────────────────────────────────────────────────────
/** Restore filter/sort/thumb size. Must run after loadState() (modules are imported before boot). */
export function initStore() {
  const saved = getState("library", {}) || {};
  if (saved.filter) Object.assign(filter, saved.filter);
  if (saved.sort) Object.assign(sort, saved.sort);
  if (saved.thumbSize) thumbSize = Math.max(64, Math.min(400, saved.thumbSize));
  visibleCache = null;
}

