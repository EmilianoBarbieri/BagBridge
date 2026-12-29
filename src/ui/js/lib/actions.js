// BagBridge 3 — library commands: shortcuts, context menu, copy/move, trash, rename, new folder.
// (Written by Claude, see _dev/REVIEW_LOG.md.)
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, openMenu, dialog, toast } from "/js/ui-kit.js";
import { registerShortcut, isMac } from "/js/shortcuts.js";
import { getState, setState } from "/js/state.js";
import {
  LABELS, getSelection, getPrimary, getItem, getVisible, getMeta, getFolder, getFolderPath, select, selectAll,
  selectNone, moveFocus, setMeta, openFolder, refresh, patchItem,
} from "/js/lib/store.js";
import { getColumns, ensureVisible } from "/js/lib/grid.js";
import { openRenameDialog } from "/js/lib/rename-dialog.js";
import { openMergeDialog, MERGE_KINDS } from "/js/lib/merge-dialog.js";
import * as devSession from "/js/dev/session.js";
import { openWithItems, loadApps } from "/js/lib/open-with.js";

const baseName = (p) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
const targets = () => {
  const s = getSelection();
  return s.length ? s : (getPrimary() ? [getPrimary()] : []);
};
const files = () => targets().filter((p) => { const it = getItem(p); return it && !it.isDir; });

function rate(r) {
  const ps = targets();
  if (ps.length) setMeta(ps, { rating: r });
}

function label(id) {
  const ps = targets();
  if (!ps.length) return;
  const cur = ps.every((p) => (getMeta(p) || {}).label === id);
  setMeta(ps, { label: cur ? "" : id });
}

function toggleReject() {
  const ps = targets();
  if (!ps.length) return;
  const all = ps.every((p) => (getMeta(p) || {}).rating === -1);
  setMeta(ps, { rating: all ? 0 : -1 });
}

function nav(delta, extend) {
  moveFocus(delta, extend);
  const p = getPrimary();
  if (p) ensureVisible(p);
}

function openPrimary() {
  const p = getPrimary();
  const it = p && getItem(p);
  if (!it) return;
  if (it.isDir) openFolder(it.path).catch(() => {});
  else bus.emit("lib:open", it.path);
}

async function goParent() {
  const f = getFolder();
  if (!f || !f.parent) return;
  const from = f.path;
  try {
    await openFolder(f.parent);
    if (getItem(from)) { select(from, "single"); ensureVisible(from); }
  } catch (e) { /* toast already shown by the store */ }
}

function reveal(path) {
  if (path) api("/api/reveal", { path }).catch((e) => toast(e.message, "error"));
}

// ------------------------------------------------------------------ file operations
function rememberDest(dest) {
  const list = (getState("library.dests", []) || []).filter((d) => d !== dest);
  setState("library.dests", [dest, ...list].slice(0, 8));
}

export async function transfer(paths, dest, op) {
  if (!paths.length || !dest) return;
  try {
    const r = await api("/api/files/transfer", { paths, dest, op, conflict: "rename" });
    rememberDest(dest);
    if (r.done.length) toast(t(op === "copy" ? "lib.copied" : "lib.moved", { n: r.done.length }), "success");
    if (r.skipped.length) toast(t("lib.opSkipped", { n: r.skipped.length }), "warning");
    if (r.errors.length) toast(t("lib.opErrors", { n: r.errors.length }) + " — " + r.errors[0].error, "warning");
    if (op === "move" || dest === getFolderPath()) await refresh();
  } catch (e) {
    toast(e.message, "error");
  }
}

async function pickAndTransfer(op) {
  const paths = targets();
  if (!paths.length) return;
  try {
    const r = await api("/api/dialog/pick-folder", { title: t(op === "copy" ? "lib.copyTo" : "lib.moveTo"), initialDir: getFolderPath() });
    if (!r.canceled && r.folder) await transfer(paths, r.folder, op);
  } catch (e) {
    toast(e.message, "error");
  }
}

function destSubmenu(op) {
  const dests = (getState("library.dests", []) || []).filter((d) => d !== getFolderPath());
  return [
    { label: t("lib.chooseFolder") + "…", onClick: () => pickAndTransfer(op) },
    ...(dests.length ? ["-"] : []),
    ...dests.map((d) => ({ label: baseName(d), onClick: () => transfer(targets(), d, op) })),
  ];
}

export async function trashSelection() {
  const paths = targets();
  if (!paths.length) return;
  const vis = getVisible();
  const lastIdx = Math.max(...paths.map((p) => vis.findIndex((i) => i.path === p)));
  const after = vis.slice(lastIdx + 1).find((i) => !paths.includes(i.path)) || vis.slice(0, lastIdx).reverse().find((i) => !paths.includes(i.path));
  dialog({
    title: t("lib.trashTitle"),
    body: el("div", null, t("lib.trashText", { n: paths.length })),
    width: 400,
    buttons: [
      { label: t("common.cancel") },
      { label: t("lib.trash"), primary: true, danger: true, onClick: () => {
        api("/api/files/trash", { paths }).then(async (r) => {
          if (r.errors.length) toast(t("lib.opErrors", { n: r.errors.length }) + " — " + r.errors[0].error, "warning");
          else toast(t("lib.trashed", { n: r.done.length }), "success");
          await refresh();
          if (after && getItem(after.path)) { select(after.path, "single"); ensureVisible(after.path); }
        }).catch((e) => toast(e.message, "error"));
      } },
    ],
  });
}

function nameDialog(title, value, selectStem, onOk) {
  const input = el("input", { class: "input", type: "text", value, style: { width: "100%" }, spellcheck: "false" });
  const d = dialog({
    title, body: input, width: 400,
    buttons: [{ label: t("common.cancel") }, { label: t("common.ok"), primary: true, onClick: () => onOk(input.value.trim()) }],
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); onOk(input.value.trim()); d.close(); }
  });
  setTimeout(() => {
    input.focus();
    const dot = value.lastIndexOf(".");
    input.setSelectionRange(0, selectStem && dot > 0 ? dot : value.length);
  }, 30);
}

export function renameSelection() {
  let ps = targets();
  if (ps.length > 1) {
    const onlyFiles = files();
    return openRenameDialog(onlyFiles.length ? onlyFiles : ps);     // mixed selection: rename the files only
  }
  const it = ps.length && getItem(ps[0]);
  if (!it || it.variant) return;
  nameDialog(t("lib.rename"), it.name, !it.isDir, (name) => {
    if (!name || name === it.name) return;
    api("/api/files/rename", { path: it.path, name }).then(async (r) => {
      await refresh();
      if (getItem(r.path)) { select(r.path, "single"); ensureVisible(r.path); }
    }).catch((e) => toast(e.status === 409 ? t("lib.exists") : e.message, e.status === 409 ? "warning" : "error"));
  });
}

export function newFolderDialog() {
  const parent = getFolderPath();
  if (!parent) return;
  nameDialog(t("lib.newFolder"), t("lib.untitledFolder"), false, (name) => {
    if (!name) return;
    api("/api/files/mkdir", { parent, name }).then(async (r) => {
      await refresh();
      if (getItem(r.path)) { select(r.path, "single"); ensureVisible(r.path); }
    }).catch((e) => toast(e.status === 409 ? t("lib.exists") : e.message, e.status === 409 ? "warning" : "error"));
  });
}

async function undoRename() {
  try {
    const r = await api("/api/rename/undo", {});
    toast(t("lib.renameUndone", { n: r.renamed.length }), "success");
    await refresh();
  } catch (e) {
    toast(e.status === 409 ? t("lib.nothingToUndo") : e.message, e.status === 409 ? "info" : "error");
  }
}

// ------------------------------------------------------------------ new from clipboard (2026-12-29)
/** Is there an image on the system clipboard (screenshot, copied picture)? Short wait, false on any error. */
async function clipboardHasImage() {
  try {
    const r = await Promise.race([api("/api/clipboard/status"), new Promise((res) => setTimeout(() => res(null), 800))]);
    return !!(r && r.image);
  } catch { return false; }
}

/** The clipboard image becomes a file in the current folder ("Appunti 2026-12-29 17.05.12.png"), then selected. */
export async function newFromClipboard() {
  const folder = getFolderPath();
  if (!folder) return;
  try {
    const r = await api("/api/clipboard/save", { folder, prefix: t("lib.clipPrefix") });
    await refresh();
    if (getItem(r.path)) { select(r.path, "single"); ensureVisible(r.path); }
    toast(t("lib.clipCreated", { name: r.path.split(/[\\/]/).pop() }), "success");
  } catch (e) {
    toast(e.status === 409 ? t("lib.clipNone") : e.message, e.status === 409 ? "info" : "error");
  }
}

// ------------------------------------------------------------------ variants and develop
async function newVariant(path, clone) {
  try {
    devSession.flush();
    const r = await api("/api/develop/variant", { path, clone });
    await refresh();
    if (getItem(r.path)) { select(r.path, "single"); ensureVisible(r.path); }
    toast(t("lib.variantCreated"), "success");
  } catch (e) {
    toast(e.message, "error");
  }
}

async function resetDevelop(paths) {
  for (const p of paths) {
    try {
      const cur = devSession.current();
      if (cur && cur.path === p) await devSession.resetAll();
      else await api("/api/develop/reset", { path: p });
    } catch (e) {
      toast(e.message, "error");
      return;
    }
  }
  await refresh();
}

// ------------------------------------------------------------------ regenerate previews (phase 9)
let regenerating = false;
/**
 * Regenerate previews: the server forgets the cached thumbnails, previews and develop sources of these files; the
 * developed thumbnails are rendered again with the engine; the grid reloads them with a new cache buster.
 * No paths = the selection, or every file in the view when nothing is selected.
 */
export async function regeneratePreviews(paths) {
  if (regenerating) return;
  const list = (paths && paths.length ? paths : getSelection().length ? getSelection() : getVisible().map((x) => x.path))
    .filter((p) => { const it = getItem(p); return it && !it.isDir; });
  if (!list.length) return;
  regenerating = true;
  const tm = toast(t("lib.regen.running", { n: list.length }), "info", 0);
  try {
    let now = Date.now() / 1000;
    for (let i = 0; i < list.length; i += 2000) now = (await api("/api/thumbs/regenerate", { paths: list.slice(i, i + 2000) })).v || now;
    const plain = [];
    let done = 0, failed = 0;
    for (const p of list) {
      const it = getItem(p);
      if (it && it.developed) {
        try { await devSession.rebuildThumb(p); } catch { failed++; }
        if (++done % 5 === 0 && tm && tm.update) tm.update(t("lib.regen.progress", { i: done, n: list.length }));
      } else {
        patchItem(p, { v: now });
        plain.push(p);
      }
    }
    if (plain.length) bus.emit("lib:thumbs", plain);
    // the photo open in Develop is decoded again from the file
    const cur = devSession.current();
    if (cur && list.includes(cur.path)) { const it = getItem(cur.path); if (it) await devSession.load(it); }
    toast(failed ? t("lib.regen.doneErrors", { n: list.length, e: failed }) : t("lib.regen.done", { n: list.length }), failed ? "error" : "info");
  } catch (e) {
    toast(e.message, "error");
  } finally {
    regenerating = false;
    if (tm && tm.close) tm.close();
  }
}

// ------------------------------------------------------------------ context menu
async function contextMenu({ x, y, path }) {
  const at = { x, y };
  // "New from clipboard" only when the clipboard holds an image
  const clip = getFolderPath() ? await clipboardHasImage() : false;
  const clipItem = clip && { label: t("lib.newFromClipboard"), shortcut: "⌥⌘N", onClick: newFromClipboard };
  if (!path) {
    openMenu(at, [
      { label: t("lib.newFolder") + "…", shortcut: "⇧⌘N", onClick: newFolderDialog },
      clipItem,
      { label: t("lib.refresh"), onClick: () => refresh().catch(() => {}) },
      { label: t("lib.regen.folder"), onClick: () => regeneratePreviews(getVisible().map((x) => x.path)) },
      { label: t("lib.selectAll"), onClick: selectAll },
      "-",
      { label: t("lib.undoRename"), onClick: undoRename },
    ].filter(Boolean));
    return;
  }
  const it = getItem(path);
  const ps = targets();
  const single = ps.length === 1;
  const m = single ? getMeta(path) || {} : {};
  openMenu(at, [
    it.isDir ? { label: t("lib.open"), onClick: () => openFolder(path).catch(() => {}) }
      : { label: t("lib.openViewer"), onClick: () => bus.emit("lib:open", path) },
    { label: t(isMac ? "lib.revealMac" : "lib.revealWin"), onClick: () => reveal(path) },
    !it.isDir && { label: t("lib.openDefault"), onClick: () => api("/api/open-default", { path }).catch((e) => toast(e.message, "error")) },
    ...(!it.isDir ? openWithItems(ps.filter((p) => !(getItem(p) || {}).isDir), path) : []),
    "-",
    { label: t("lib.rating"), submenu: [
      ...[0, 1, 2, 3, 4, 5].map((n) => ({ label: n ? "★".repeat(n) : t("lib.noRating"), shortcut: String(n), checked: single && m.rating === n, onClick: () => rate(n) })),
      { label: t("lib.f.rejected"), shortcut: "X", checked: single && m.rating === -1, onClick: () => rate(-1) },
    ] },
    { label: t("lib.labelMenu"), submenu: [
      ...LABELS.map((id) => ({ label: t("lib.label." + id), checked: single && m.label === id, onClick: () => setMeta(targets(), { label: id }) })),
      "-",
      { label: t("meta.noLabel"), onClick: () => setMeta(targets(), { label: "" }) },
    ] },
    "-",
    { label: t("lib.rename") + "…", shortcut: "F2", onClick: renameSelection },
    ps.length > 1 && { label: t("lib.batchRename") + "…", onClick: renameSelection },
    { label: t("lib.undoRename"), onClick: undoRename },
    "-",
    ps.length > 1 && { label: t("mg.menu"), submenu: MERGE_KINDS.map((k) => ({ label: t("mg." + k), onClick: () => openMergeDialog(k, ps) })) },
    !it.isDir && ["raw", "image"].includes(it.kind) && { label: t("lib.newVariant"), onClick: () => newVariant(path, true) },
    !it.isDir && ["raw", "image"].includes(it.kind) && { label: t("lib.newVariantOriginal"), onClick: () => newVariant(path, false) },
    !it.isDir && { label: t("lib.regen.selected"), shortcut: "⇧⌘P", onClick: () => regeneratePreviews(ps) },
    ps.some((p) => (getItem(p) || {}).developed) && { label: t("lib.resetDevelop"), onClick: () => resetDevelop(ps.filter((p) => (getItem(p) || {}).developed)) },
    "-",
    { label: t("lib.copyTo"), submenu: destSubmenu("copy") },
    { label: t("lib.moveTo"), submenu: destSubmenu("move") },
    { label: t("lib.newFolder") + "…", onClick: newFolderDialog },
    clipItem,
    "-",
    it.variant ? { label: t("lib.deleteVariant"), onClick: trashSelection }
      : { label: t("lib.trash"), shortcut: isMac ? "⌘⌫" : "Del", onClick: trashSelection },
  ].filter(Boolean));
}

// ------------------------------------------------------------------ init
export function initActions() {
  loadApps();
  const d = (k) => ({ description: t(k) });
  for (let n = 0; n <= 5; n++) registerShortcut(String(n), () => rate(n), { description: t("lib.sc.rate", { n }) });
  registerShortcut("x", toggleReject, d("lib.sc.reject"));
  const LABEL_KEYS = { 6: "Red", 7: "Yellow", 8: "Green", 9: "Blue" };
  for (const [k, id] of Object.entries(LABEL_KEYS)) registerShortcut(k, () => label(id), { description: t("lib.sc.label", { label: t("lib.label." + id) }) });
  registerShortcut("minus", () => { const ps = targets(); if (ps.length) setMeta(ps, { label: "" }); }, d("meta.noLabel"));
  registerShortcut("left", () => nav(-1, false), d("lib.sc.prev"));
  registerShortcut("right", () => nav(1, false), d("lib.sc.next"));
  registerShortcut("up", () => nav(-getColumns(), false), d("lib.sc.up"));
  registerShortcut("down", () => nav(getColumns(), false), d("lib.sc.down"));
  registerShortcut("shift+left", () => nav(-1, true), d("lib.sc.extend"));
  registerShortcut("shift+right", () => nav(1, true), d("lib.sc.extend"));
  registerShortcut("shift+up", () => nav(-getColumns(), true), d("lib.sc.extend"));
  registerShortcut("shift+down", () => nav(getColumns(), true), d("lib.sc.extend"));
  registerShortcut("home", () => nav(-1e9, false), d("lib.sc.first"));
  registerShortcut("end", () => nav(1e9, false), d("lib.sc.last"));
  registerShortcut("shift+home", () => nav(-1e9, true), d("lib.sc.extend"));
  registerShortcut("shift+end", () => nav(1e9, true), d("lib.sc.extend"));
  registerShortcut("mod+a", selectAll, d("lib.selectAll"));
  registerShortcut("mod+d", selectNone, d("lib.selectNone"));
  registerShortcut("enter", openPrimary, d("lib.open"));
  registerShortcut("mod+up", goParent, d("lib.up"));
  registerShortcut("mod+backspace", trashSelection, d("lib.trash"));
  registerShortcut("delete", trashSelection, d("lib.trash"));
  registerShortcut("f2", renameSelection, d("lib.rename"));
  registerShortcut("shift+mod+r", () => reveal(getPrimary()), d(isMac ? "lib.revealMac" : "lib.revealWin"));
  registerShortcut("shift+mod+n", newFolderDialog, d("lib.newFolder"));
  registerShortcut("alt+mod+n", () => { newFromClipboard(); }, d("lib.newFromClipboard"));
  registerShortcut("mod+r", () => refresh().catch(() => {}), d("lib.refresh"));
  registerShortcut("shift+mod+p", () => regeneratePreviews(), d("lib.regen.title"));

  bus.on("lib:context", contextMenu);
  bus.on("lib:newFolder", newFolderDialog);
  bus.on("lib:drop", ({ paths, dest, copy }) => {
    const op = copy ? "copy" : "move";
    const cur = getFolderPath();
    const parentOf = (p) => p.replace(/[\\/][^\\/]+[\\/]?$/, "");
    const moving = paths.filter((p) => p !== dest && !(op === "move" && parentOf(p) === dest));
    if (!moving.length || (op === "move" && dest === cur)) return;
    transfer(moving, dest, op);
  });
}
