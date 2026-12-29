// BagBridge 3 — "Open with" (phase 9): the photo editors found on this computer (Photoshop, Lightroom, Bridge,
// Capture One, Affinity, ArtCraft, GIMP, darktable…) plus the user's own. Original files, or — for the photo being
// developed — a 16-bit Adobe RGB TIFF of the developed picture saved next to the original ("<name>_BB.tif", like
// Lightroom's "Edit in"). Written by Claude.
import { api } from "/js/api.js";
import { t, registerStrings } from "/js/i18n.js";
import { toast } from "/js/ui-kit.js";
import * as dev from "/js/dev/session.js";

registerStrings("it", {
  "ow.menu": "Apri con",
  "ow.developed": "Apri sviluppata con (TIFF 16 bit)",
  "ow.other": "Altra applicazione…",
  "ow.none": "Nessun programma trovato",
  "ow.forget": "Togli dall'elenco",
  "ow.exporting": "Preparazione del TIFF 16 bit per {app}…",
  "ow.opened": "Aperto con {app}",
});
registerStrings("en", {
  "ow.menu": "Open with",
  "ow.developed": "Open developed with (16-bit TIFF)",
  "ow.other": "Other application…",
  "ow.none": "No application found",
  "ow.forget": "Remove from the list",
  "ow.exporting": "Preparing the 16-bit TIFF for {app}…",
  "ow.opened": "Opened with {app}",
});

let apps = [];
export async function loadApps() {
  try { apps = (await api("/api/openwith/apps")).apps || []; } catch (e) { apps = []; }
  return apps;
}

export async function openWith(app, paths) {
  try {
    await api("/api/openwith", { app: app.path, paths });
    toast(t("ow.opened", { app: app.name }), "info", 2000);
  } catch (e) { toast(e.message, "error"); }
}

async function pickOther() {
  try {
    const r = await api("/api/openwith/add", {});
    if (r.canceled) return null;
    await loadApps();
    return r.app;
  } catch (e) { toast(e.message, "error"); return null; }
}

async function openDeveloped(app) {
  const d = dev.current();
  if (!d) return;
  const { exportCurrent } = await import("/js/dev/export.js");
  const stem = d.path.split(/[\\/]/).pop().replace(/::.*$/, "").replace(/\.[^.]+$/, "");
  const tm = toast(t("ow.exporting", { app: app.name }), "info", 0);
  try {
    const file = await exportCurrent({ format: "tiff16", colorSpace: "adobe", quality: 100, longSide: 0, name: `${stem}_BB` },
      (f) => tm && tm.update && tm.update(`${t("ow.exporting", { app: app.name })} ${Math.round(f * 100)} %`));
    await openWith(app, [file]);
  } catch (e) { toast(e.message, "error"); }
  finally { if (tm && tm.close) tm.close(); }
}

/** Context-menu entries: "Open with ▸" for paths, and "Open developed with ▸" when `path` is being developed. */
export function openWithItems(paths, path) {
  loadApps();                                  // refreshed for next time (newly installed programs)
  const list = (fn) => [
    ...(apps.length ? apps.map((a) => ({ label: a.name, onClick: () => fn(a) })) : [{ label: t("ow.none"), disabled: true }]),
    "-",
    { label: t("ow.other"), onClick: async () => { const a = await pickOther(); if (a) fn(a); } },
    apps.some((a) => a.user) && { label: t("ow.forget"), submenu: apps.filter((a) => a.user).map((a) => ({ label: a.name,
      onClick: () => api("/api/openwith/remove", { path: a.path }).then(loadApps) })) },
  ].filter(Boolean);
  const d = dev.current();
  const developing = d && path && d.path === path && paths.length === 1;
  return [
    { label: t("ow.menu"), submenu: list((a) => openWith(a, paths)) },
    developing && { label: t("ow.developed"), submenu: list((a) => openDeveloped(a)) },
  ].filter(Boolean);
}
