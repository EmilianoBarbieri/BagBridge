// BagBridge 3 — "Places" and "Folders" tools of the Library tab (favorites, places, drives, recent, lazy tree).
// (Qwen's task looped without output; written in review, see _dev/REVIEW_LOG.md.)
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, iconButton, openMenu, dialog, toast } from "/js/ui-kit.js";
import { registerTool, setToolActions } from "/js/tools.js";
import { isMac } from "/js/shortcuts.js";
import { openFolder, refresh, getFolder, getFolderPath } from "/js/lib/store.js";

const QUICK_ICON = { desktop: "desktop", pictures: "image", video: "film", documents: "document", downloads: "download", home: "home" };
const DRIVE_ICON = { disk: "drive", external: "drive-ext", network: "network", cloud: "cloud", optical: "drive" };
const caseless = !navigator.platform.startsWith("Linux");
let roots = { quick: [], drives: [], favorites: [] };
let recent = [];
let placesBody = null;
let treeBody = null;
let pathInput = null;
let upBtn = null;
const childCache = new Map();     // folder path -> [{name, path, hasChildren}]
const expanded = new Set();

const norm = (p) => (caseless ? p.toLowerCase() : p).replace(/[\\/]+$/, "");
const sepOf = (p) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const isUnder = (child, parent) => {
  const c = norm(child), r = norm(parent);
  return c === r || c.startsWith(r + sepOf(parent)) || (r.endsWith(":") && c.startsWith(r));
};
const baseName = (p) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

export async function reloadRoots() {
  try {
    roots = await api("/api/roots");
    const prefs = await api("/api/prefs");
    recent = (prefs.prefs.recentPaths || []).slice(0, 8);
  } catch (e) {
    toast(e.message, "error");
  }
  renderPlaces();
}

function dropTarget(node, dest) {
  node.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("application/x-bbc-paths")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
    node.classList.add("drop-target");
  });
  node.addEventListener("dragleave", () => node.classList.remove("drop-target"));
  node.addEventListener("drop", (e) => {
    node.classList.remove("drop-target");
    let paths = [];
    try { paths = JSON.parse(e.dataTransfer.getData("application/x-bbc-paths")); } catch (err) { return; }
    e.preventDefault();
    paths = paths.filter((p) => p !== dest);
    if (paths.length) bus.emit("lib:drop", { paths, dest, copy: e.altKey });
  });
}

function isFavorite(path) {
  return roots.favorites.some((f) => norm(f.path) === norm(path));
}

async function setFavorite(path, on) {
  try {
    await api(on ? "/api/favorites/add" : "/api/favorites/remove", { path });
    await reloadRoots();
  } catch (e) {
    toast(e.message, "error");
  }
}

function folderMenu(e, path, extra = []) {
  e.preventDefault();
  openMenu({ x: e.clientX, y: e.clientY }, [
    { label: t("lib.open"), onClick: () => openFolder(path).catch(() => {}) },
    { label: t(isMac ? "lib.revealMac" : "lib.revealWin"), onClick: () => api("/api/reveal", { path }).catch((err) => toast(err.message, "error")) },
    "-",
    isFavorite(path)
      ? { label: t("lib.removeFavorite"), onClick: () => setFavorite(path, false) }
      : { label: t("lib.addFavorite"), onClick: () => setFavorite(path, true) },
    ...extra,
  ]);
}

function row(path, name, ico, title = path) {
  const r = el("div", { class: "lib-row" + (norm(path) === norm(getFolderPath()) ? " active" : ""), title, dataset: { path },
    onclick: () => openFolder(path).catch(() => {}), oncontextmenu: (e) => folderMenu(e, path) },
  el("span", { class: "lib-row-icon" }, icon(ico, 14)), el("span", { class: "lib-row-name" }, name));
  dropTarget(r, path);
  return r;
}

function section(titleKey, rows, hint) {
  if (!rows.length && !hint) return null;
  return el("div", { class: "lib-sec" }, el("div", { class: "lib-sec-title" }, t(titleKey)),
    rows.length ? rows : el("div", { class: "lib-hint" }, hint));
}

function renderPlaces() {
  if (!placesBody) return;
  placesBody.replaceChildren(...[
    section("lib.favorites", roots.favorites.map((f) => row(f.path, f.name || baseName(f.path), "star")), t("lib.favoritesHint")),
    section("lib.placesQuick", roots.quick.map((q) => row(q.path, t("lib.quick." + q.icon) || q.name, QUICK_ICON[q.icon] || "folder"))),
    section("lib.drives", roots.drives.map((d) => row(d.path, d.name, DRIVE_ICON[d.kind] || "drive"))),
    section("lib.recent", recent.map((p) => row(p, baseName(p), "folder"))),
  ].filter(Boolean));
}

// ------------------------------------------------------------------ tree
function treeRoot(current) {
  const cands = [...roots.drives, ...roots.quick, ...roots.favorites].map((r) => r.path).filter((p) => isUnder(current, p));
  cands.sort((a, b) => b.length - a.length);
  if (cands.length) return cands[0];
  const f = getFolder();
  return f && f.crumbs && f.crumbs.length ? f.crumbs[0].path : current;
}

async function children(path) {
  if (childCache.has(path)) return childCache.get(path);
  const res = await api(`/api/folder/tree?path=${encodeURIComponent(path)}`);
  childCache.set(path, res.folders);
  return res.folders;
}

function nodeEl(f, depth) {
  const twisty = el("span", { class: "lib-twisty" + (f.hasChildren ? "" : " none") }, icon("chevron-right", 12));
  const head = el("div", { class: "lib-node" + (norm(f.path) === norm(getFolderPath()) ? " active" : ""), style: { "--depth": depth },
    title: f.path, dataset: { path: f.path } },
  twisty, el("span", { class: "lib-row-icon" }, icon("folder", 14)), el("span", { class: "lib-row-name" }, f.name));
  const kids = el("div", { class: "lib-node-children" });
  const wrap = el("div", { class: "lib-node-wrap" }, head, kids);
  const toggle = async (open) => {
    if (open) {
      expanded.add(f.path);
      head.classList.add("open");
      await fillChildren(kids, f.path, depth + 1);
    } else {
      expanded.delete(f.path);
      head.classList.remove("open");
      kids.replaceChildren();
    }
  };
  twisty.addEventListener("click", (e) => { e.stopPropagation(); toggle(!expanded.has(f.path)).catch(() => {}); });
  head.addEventListener("click", () => openFolder(f.path).catch(() => {}));
  head.addEventListener("contextmenu", (e) => folderMenu(e, f.path, ["-", { label: t("lib.newSubfolder"), onClick: () => newSubfolder(f.path) }]));
  dropTarget(head, f.path);
  if (expanded.has(f.path)) toggle(true).catch(() => {});
  return wrap;
}

async function fillChildren(container, path, depth) {
  let list;
  try {
    list = await children(path);
  } catch (e) {
    container.replaceChildren(el("div", { class: "lib-hint", style: { "--depth": depth } }, e.message));
    return;
  }
  const first = list.slice(0, 400).map((f) => nodeEl(f, depth));
  container.replaceChildren(...first);
  if (list.length > 400) {
    const more = el("div", { class: "lib-node lib-more", style: { "--depth": depth } }, t("lib.more", { n: list.length - 400 }));
    more.addEventListener("click", () => more.replaceWith(...list.slice(400).map((f) => nodeEl(f, depth))));
    container.appendChild(more);
  }
}

async function renderTree() {
  if (!treeBody) return;
  const current = getFolderPath();
  pathInput.value = current;
  const f = getFolder();
  upBtn.disabled = !(f && f.parent);
  if (!current) { treeBody.replaceChildren(); return; }
  const rootPath = treeRoot(current);
  // expand every ancestor between the root and the current folder
  const sep = sepOf(current);
  let acc = rootPath.replace(/[\\/]+$/, "");
  expanded.add(rootPath);
  for (const part of current.slice(acc.length).split(/[\\/]/).filter(Boolean)) {
    acc += sep + part;
    if (norm(acc) !== norm(current)) expanded.add(acc);
  }
  const rootNode = nodeEl({ name: baseName(rootPath), path: rootPath, hasChildren: true }, 0);
  treeBody.replaceChildren(rootNode);
  // reveal the active node once the lazy children are in
  setTimeout(() => {
    const act = treeBody.querySelector(".lib-node.active");
    if (act) act.scrollIntoView({ block: "nearest" });
  }, 250);
}

function newSubfolder(parent) {
  const input = el("input", { class: "input", type: "text", value: t("lib.untitledFolder"), style: { width: "100%" } });
  dialog({
    title: t("lib.newFolder"), body: input, width: 360,
    buttons: [{ label: t("common.cancel") }, { label: t("common.create"), primary: true, onClick: () => {
      api("/api/files/mkdir", { parent, name: input.value }).then(() => {
        childCache.delete(parent);
        if (norm(parent) === norm(getFolderPath())) refresh().catch(() => {});
        renderTree();
      }).catch((e) => toast(e.message, e.status === 409 ? "warning" : "error"));
    } }],
  });
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

async function chooseFolder() {
  try {
    const r = await api("/api/dialog/pick-folder", { title: t("lib.chooseFolder"), initialDir: getFolderPath() });
    if (!r.canceled && r.folder) await openFolder(r.folder);
  } catch (e) {
    toast(e.message, "error");
  }
}

export function registerFolderTools() {
  registerTool({ id: "lib.places", tab: "library", title: "lib.places", order: 10, render(container) {
    placesBody = el("div", { class: "lib-places" });
    container.appendChild(placesBody);
    setToolActions("lib.places", [iconButton({ icon: "plus", title: t("lib.addFavorite"), onClick: () => getFolderPath() && setFavorite(getFolderPath(), true) })]);
    reloadRoots();
  } });
  registerTool({ id: "lib.folders", tab: "library", title: "lib.folders", order: 20, render(container) {
    pathInput = el("input", { class: "input lib-path", type: "text", spellcheck: "false" });
    pathInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") openFolder(pathInput.value.trim()).catch(() => {});
      if (e.key === "Escape") { pathInput.value = getFolderPath(); pathInput.blur(); }
    });
    upBtn = iconButton({ icon: "arrow-up", title: t("lib.up"), onClick: () => { const f = getFolder(); if (f && f.parent) openFolder(f.parent).catch(() => {}); } });
    const bar = el("div", { class: "lib-folder-bar" }, upBtn,
      iconButton({ icon: "folder-plus", title: t("lib.newFolder"), onClick: () => bus.emit("lib:newFolder") }),
      iconButton({ icon: "folder", title: t("lib.chooseFolder"), onClick: chooseFolder }),
      iconButton({ icon: "refresh", title: t("lib.refresh"), onClick: () => { childCache.clear(); refresh().catch(() => {}); renderTree(); } }));
    treeBody = el("div", { class: "lib-tree" });
    container.append(pathInput, bar, treeBody);
    renderTree();
  } });
  bus.on("lib:folder", () => {
    const cur = getFolderPath();
    childCache.delete(cur);
    if (!recent.some((p) => norm(p) === norm(cur)) && cur) recent = [cur, ...recent].slice(0, 8);
    renderPlaces();
    renderTree();
  });
  bus.on("lang", () => { renderPlaces(); });
}
