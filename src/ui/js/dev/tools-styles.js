// BagBridge 3 — Styles & presets (phase 9): the library of styles imported from Capture One (.costyle, .costylepack
// with their ICC film looks), Lightroom / Camera Raw (.xmp, .lrtemplate) and LUT folders (.cube). Folders and packs
// become collections; pointing at a style shows it on the photo (not saved), a click applies it to the selected photos
// (or the one being developed). Conversions are approximate: the engines differ. Written by Claude.
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, openMenu, toast, toggle } from "/js/ui-kit.js";
import * as L from "/js/dev/layers.js";
import { registerTool } from "/js/tools.js";
import { getState, setState } from "/js/state.js";
import { getSelection } from "/js/lib/store.js";
import * as dev from "/js/dev/session.js";
import { body } from "/js/dev/tools.js";
import { MAX_LAYERS } from "/js/dev/engine.js";
import { icon } from "/js/icons.js";

registerStrings("it", {
  "dev.styles.lib": "Stili e preset",
  "sty.search": "Cerca stile…",
  "sty.import": "Importa…",
  "sty.importFolder": "Cartella di stili o preset…",
  "sty.importFile": "Singolo file o pacchetto…",
  "sty.known": "Da {label}",
  "sty.empty": "Nessuno stile importato. Usa «Importa…» per aggiungere gli stili di Capture One, i preset e i profili DCP di Lightroom / Camera Raw o una cartella di LUT .cube.",
  "sty.count": "{n} stili in {c} raccolte",
  "sty.found": "{n} trovati",
  "sty.hint": "Passa sopra uno stile per vederlo sulla foto, clic per applicarlo (alle foto selezionate). Conversione approssimata: i motori sono diversi.",
  "sty.importing": "Importazione: {done} di {total} file",
  "sty.scanning": "Ricerca dei file: {n}",
  "sty.cancel": "Annulla",
  "sty.done": "Importati {n} stili in {c} raccolte",
  "sty.doneSkip": "{s} saltati",
  "sty.doneFail": "{f} non leggibili",
  "sty.cancelled": "Importazione annullata",
  "sty.remove": "Rimuovi dalla libreria",
  "sty.removeSource": "Rimuovi «{name}» dalla libreria",
  "sty.reimport": "Importa di nuovo",
  "sty.builtin": "Stili inclusi in BagBridge",
  "sty.applied": "Stile «{name}» applicato a {n} foto",
  "sty.asLayer": "Su un nuovo livello (dosabile)",
  "sty.asLayerHint": "Lo stile va su un livello separato: l'opacità del livello ne dosa l'effetto, la gomma o una maschera lo limitano a una zona.",
  "sty.applyHere": "Applica", "sty.applyLayer": "Applica su un nuovo livello",
  "sty.appliedLayer": "Stile «{name}» su un nuovo livello in {n} foto: dosalo con l'opacità nel pannello Livelli",
  "sty.layerFull": "{file}: già {n} livelli, lo stile non è stato aggiunto",
  "sty.layerLocal": "I filtri locali dello stile non vengono aggiunti al livello",
  "sty.noPhoto": "Apri o seleziona una foto",
  "sty.kind.c1": "Capture One",
  "sty.kind.lr": "Lightroom",
  "sty.kind.lut": "LUT",
  "sty.notes": "Non identico all'originale:",
  "sty.note.dehaze": "foschia approssimata",
  "sty.note.colorEditor": "editor colore approssimato",
  "sty.note.detail": "nitidezza e rumore non importati",
  "sty.note.filmCurve": "curva pellicola approssimata",
  "sty.note.calibration": "calibrazione non importata",
  "sty.note.profile": "profilo fotocamera non importato",
  "sty.note.look": "profilo creativo non importato",
  "sty.note.geometry": "obiettivo e prospettiva non importati",
  "sty.note.localOther": "maschere a pennello o AI non importate",
  "sty.note.iccMissing": "profilo ICC mancante",
  "sty.note.wbRelative": "bilanciamento relativo non importato",
  "sty.note.dcp": "profilo DCP applicato come look (resta la matrice colore di BagBridge)",
  "sty.kind.dcp": "Profilo DCP",
  "sty.dcpOther": "Profilo fatto per {camera}: su questa fotocamera ({here}) i colori sono approssimati",
  "sty.dcpFor": "Profilo per {camera}",
});
registerStrings("en", {
  "dev.styles.lib": "Styles & presets",
  "sty.search": "Search styles…",
  "sty.import": "Import…",
  "sty.importFolder": "Folder of styles or presets…",
  "sty.importFile": "Single file or pack…",
  "sty.known": "From {label}",
  "sty.empty": "No styles imported yet. Use “Import…” to add Capture One styles, Lightroom / Camera Raw presets and DCP profiles or a folder of .cube LUTs.",
  "sty.count": "{n} styles in {c} collections",
  "sty.found": "{n} found",
  "sty.hint": "Point at a style to see it on the photo, click to apply it (to the selected photos). Approximate conversion: the engines differ.",
  "sty.importing": "Importing: {done} of {total} files",
  "sty.scanning": "Looking for files: {n}",
  "sty.cancel": "Cancel",
  "sty.done": "Imported {n} styles in {c} collections",
  "sty.doneSkip": "{s} skipped",
  "sty.doneFail": "{f} unreadable",
  "sty.cancelled": "Import cancelled",
  "sty.remove": "Remove from the library",
  "sty.removeSource": "Remove “{name}” from the library",
  "sty.reimport": "Import again",
  "sty.builtin": "Styles included with BagBridge",
  "sty.applied": "Style “{name}” applied to {n} photos",
  "sty.asLayer": "On a new layer (adjustable)",
  "sty.asLayerHint": "The style goes on a separate layer: the layer's opacity sets how strong it is, the eraser or a mask limit it to an area.",
  "sty.applyHere": "Apply", "sty.applyLayer": "Apply on a new layer",
  "sty.appliedLayer": "Style “{name}” on a new layer in {n} photos: set its strength with the opacity in the Layers panel",
  "sty.layerFull": "{file}: already {n} layers, the style was not added",
  "sty.layerLocal": "The style's local filters are not added to the layer",
  "sty.noPhoto": "Open or select a photo",
  "sty.kind.c1": "Capture One",
  "sty.kind.lr": "Lightroom",
  "sty.kind.lut": "LUT",
  "sty.notes": "Not identical to the original:",
  "sty.note.dehaze": "dehaze approximated",
  "sty.note.colorEditor": "colour editor approximated",
  "sty.note.detail": "sharpening and noise not imported",
  "sty.note.filmCurve": "film curve approximated",
  "sty.note.calibration": "calibration not imported",
  "sty.note.profile": "camera profile not imported",
  "sty.note.look": "creative profile not imported",
  "sty.note.geometry": "lens and perspective not imported",
  "sty.note.localOther": "brush or AI masks not imported",
  "sty.note.iccMissing": "ICC profile missing",
  "sty.note.wbRelative": "relative white balance not imported",
  "sty.note.dcp": "DCP profile applied as a look (BagBridge's colour matrix is kept)",
  "sty.kind.dcp": "DCP profile",
  "sty.dcpOther": "Profile made for {camera}: on this camera ({here}) the colours are approximate",
  "sty.dcpFor": "Profile for {camera}",
});

const enc = encodeURIComponent;
const clone = (v) => JSON.parse(JSON.stringify(v));
const KIND = { c1: "C1", lr: "LR", lut: "LUT", dcp: "DCP", bagbridge: "BB" };
let library = null;                 // {sources: [...]} from the server
let loading = null;
const cache = new Map();            // "cid:sid" → style
let job = null;                     // running import {id, timer}
const views = new Set();            // mounted tool instances (refresh callbacks)

export async function loadLibrary(force = false) {
  if (library && !force) return library;
  if (!loading) loading = api("/api/styles").then((r) => { library = r; return r; }).finally(() => { loading = null; });
  return loading;
}

export async function getStyle(cid, sid) {
  const k = `${cid}:${sid}`;
  if (!cache.has(k)) cache.set(k, api(`/api/styles/get?c=${enc(cid)}&s=${enc(sid)}`).then((r) => r.style).catch((e) => { cache.delete(k); throw e; }));
  return cache.get(k);
}

const newId = () => `lyr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Settings patch of a style for a photo whose settings are `cur`: the style's layers are added on top of its own. */
export function stylePatch(style, cur = {}) {
  const p = clone(style.settings || {});
  if (Array.isArray(p.layers)) {
    const own = Array.isArray(cur.layers) ? cur.layers : [];
    p.layers = [...own, ...p.layers.map((l) => ({ ...l, id: newId() }))].slice(0, MAX_LAYERS);
  }
  return p;
}

const targets = () => {
  const sel = getSelection();
  const c = dev.current();
  return sel.length ? sel : (c ? [c.path] : []);
};

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const cameras = new Map();          // real path → camera name (EXIF)
async function cameraOf(path) {
  const real = String(path).split("::")[0];
  if (!cameras.has(real)) {
    cameras.set(real, api(`/api/meta/details?path=${enc(real)}`).then((d) => (d.exif && d.exif.camera) || "").catch(() => ""));
  }
  return cameras.get(real);
}
/** Name of the photo's camera when a DCP profile was made for another camera ("" when it matches or is unknown). */
export async function cameraMismatch(style, path) {
  if (!style.camera || !path) return "";
  const here = await cameraOf(path);
  if (!here) return "";
  const a = norm(style.camera), b = norm(here);
  return a.includes(b) || b.includes(a) ? "" : here;
}

export async function applyStyle(style, paths = targets()) {
  if (!paths.length) { toast(t("sty.noPhoto"), "info"); return 0; }
  const other = style.camera ? (await Promise.all(paths.slice(0, 20).map((p) => cameraMismatch(style, p)))).find(Boolean) : "";
  if (other) toast(t("sty.dcpOther", { camera: style.camera, here: other }), "info", 6000);
  const c = dev.current();
  let n = 0;
  for (const p of paths) {
    try {
      if (c && p === c.path) dev.set(stylePatch(style, dev.settings()), true);
      else {
        const st = Array.isArray(style.settings.layers) ? (await api(`/api/develop/settings?path=${enc(p)}`)).settings : {};
        await api("/api/develop/settings", { path: p, settings: stylePatch(style, st) });
        await dev.rebuildThumb(p);
      }
      n++;
    } catch (e) {
      toast(`${p.split(/[\\/]/).pop()}: ${e.message}`, "warning");
    }
  }
  if (n) toast(t("sty.applied", { name: style.name, n }), "success");
  return n;
}

/** The style on a new layer of each photo (2026-12-29): whole picture, opacity 100 %, dosed with the layer opacity. */
export function styleLayer(style) {
  const st = clone(style.settings || {});
  delete st.layers;
  return { id: newId(), name: style.name, kind: "adjust", visible: true, opacity: 100, inverted: false, fill: true, raster: false,
    maskFile: "", gradients: [], settings: {}, style: { name: style.name, settings: st } };
}

export async function applyStyleAsLayer(style, paths = targets()) {
  if (!paths.length) { toast(t("sty.noPhoto"), "info"); return 0; }
  const c = dev.current();
  let n = 0;
  for (const p of paths) {
    try {
      const own = c && p === c.path ? dev.settings() : (await api(`/api/develop/settings?path=${enc(p)}`)).settings || {};
      const layers = Array.isArray(own.layers) ? own.layers : [];
      if (layers.length >= MAX_LAYERS) { toast(t("sty.layerFull", { file: p.split(/[\\/]/).pop(), n: MAX_LAYERS }), "warning"); continue; }
      const layer = styleLayer(style);
      if (c && p === c.path) {
        dev.set({ layers: [...layers, layer] }, true);
        L.setActive(layer.id);
      } else {
        await api("/api/develop/settings", { path: p, settings: { ...own, layers: [...layers, layer] } });
        await dev.rebuildThumb(p);
      }
      n++;
    } catch (e) {
      toast(`${p.split(/[\\/]/).pop()}: ${e.message}`, "warning");
    }
  }
  if (n) toast(t("sty.appliedLayer", { name: style.name, n }) + (Array.isArray(style.settings && style.settings.layers) && style.settings.layers.length ? " · " + t("sty.layerLocal") : ""), "success", 6000);
  return n;
}

const asLayer = () => !!getState("dev.styles.asLayer", false);

// ------------------------------------------------------------------ import
export async function startImport(paths) {
  if (job) return;
  try {
    const r = await api("/api/styles/import", { paths });
    job = { id: r.job, state: null };
    poll();
  } catch (e) { toast(e.message, "error"); }
}

async function poll() {
  if (!job) return;
  try {
    const s = await api(`/api/styles/import/status?job=${job.id}`);
    job.state = s;
    views.forEach((f) => f());
    if (s.state === "running") { setTimeout(poll, 400); return; }
    job = null;
    if (s.state === "done") {
      const parts = [t("sty.done", { n: s.imported, c: s.collections })];
      if (s.skipped) parts.push(t("sty.doneSkip", { s: s.skipped }));
      if (s.failed) parts.push(t("sty.doneFail", { f: s.failed }));
      toast(parts.join(" · "), s.imported ? "success" : "warning", 8000);
    } else if (s.state === "cancelled") toast(t("sty.cancelled"), "info");
    else toast(s.error || "Import failed", "error");
    await loadLibrary(true);
    bus.emit("styles:changed");
  } catch (e) {
    job = null;
    toast(e.message, "error");
  }
  views.forEach((f) => f());
}

async function importMenu(anchor) {
  let places = [];
  try { places = (await api("/api/styles/known")).places; } catch (e) { /* none */ }
  openMenu(anchor, [
    ...places.map((p) => ({ label: t("sty.known", { label: p.label }), onClick: () => startImport([p.path]) })),
    places.length && "-",
    { label: t("sty.importFolder"), onClick: async () => {
      const r = await api("/api/dialog/pick-folder", { title: t("sty.importFolder") });
      if (!r.canceled && r.folder) startImport([r.folder]);
    } },
    { label: t("sty.importFile"), onClick: async () => {
      const r = await api("/api/dialog/pick-file", { title: t("sty.importFile"),
        extensions: [".costyle", ".costylepack", ".xmp", ".lrtemplate", ".cube", ".dcp", ".zip"] });
      if (!r.canceled && r.file) startImport([r.file]);
    } },
  ].filter(Boolean));
}

// ------------------------------------------------------------------ tool
function notesText(style) {
  if (!style.notes || !style.notes.length) return "";
  return `${t("sty.notes")} ${style.notes.map((n) => t("sty.note." + n)).join(", ")}`;
}

function stylesTool(container) {
  const search = el("input", { class: "input sty-search", type: "search", placeholder: t("sty.search") });
  const importBtn = el("button", { class: "btn", onclick: (e) => importMenu(e.currentTarget) }, t("sty.import"));
  const list = el("div", { class: "sty-list" });
  const info = el("div", { class: "dev-note muted" });
  const progress = el("div", { class: "sty-progress", hidden: true });
  const open = new Set(getState("dev.styles.open", []));
  let hoverTimer = 0, hoverKey = "";

  const setOpen = (k, v) => {
    if (v) open.add(k); else open.delete(k);
    setState("dev.styles.open", [...open].slice(-200));
  };

  function hoverStyle(cid, s) {
    clearTimeout(hoverTimer);
    const key = `${cid}:${s.id}`;
    hoverKey = key;
    hoverTimer = setTimeout(async () => {
      if (!dev.current()) return;
      try {
        const st = await getStyle(cid, s.id);
        if (hoverKey === key) dev.setHover(stylePatch(st, dev.settings()));
      } catch (e) { /* ignore */ }
    }, 90);
  }
  function leave() { clearTimeout(hoverTimer); hoverKey = ""; dev.setHover(null); }
  list.addEventListener("pointerleave", leave);

  function styleRow(cid, s, path) {
    const tip = [path || s.name, s.camera && t("sty.dcpFor", { camera: s.camera })].filter(Boolean).join("\n");
    const row = el("div", { class: "sty-row", title: tip, dataset: { c: cid, s: s.id } },
      el("span", { class: "sty-name" }, s.name),
      s.n ? el("span", { class: "sty-approx", title: "" }, "≈") : null,
      el("span", { class: `sty-kind sty-${s.kind}` }, KIND[s.kind] || ""));
    row.addEventListener("pointerenter", () => hoverStyle(cid, s));
    const apply = async (layer) => {
      leave();
      try {
        const st = await getStyle(cid, s.id);
        await (layer ? applyStyleAsLayer(st) : applyStyle(st));
      } catch (e) { toast(e.message, "error"); }
    };
    row.addEventListener("click", () => apply(asLayer()));
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openMenu({ x: e.clientX, y: e.clientY }, [
        { label: t("sty.applyHere"), onClick: () => apply(false) },
        { label: t("sty.applyLayer"), onClick: () => apply(true) },
      ]);
    });
    if (s.n) row.querySelector(".sty-approx").addEventListener("pointerenter", async (e) => {
      const tgt = e.currentTarget;
      try { tgt.title = notesText(await getStyle(cid, s.id)); } catch (err) { /* ignore */ }
    });
    return row;
  }

  function sourceMenu(e, src) {
    e.preventDefault();
    openMenu({ x: e.clientX, y: e.clientY }, [
      { label: t("sty.reimport"), disabled: !!job, onClick: () => startImport([src.path]) },
      { label: t("sty.removeSource", { name: src.name }), onClick: async () => {
        await api("/api/styles/delete", { source: src.path });
        await loadLibrary(true);
        render();
      } },
    ]);
  }
  function collMenu(e, c) {
    e.preventDefault();
    openMenu({ x: e.clientX, y: e.clientY }, [{ label: t("sty.remove"), onClick: async () => {
      await api("/api/styles/delete", { collection: c.id });
      await loadLibrary(true);
      render();
    } }]);
  }

  let mounted = false;
  function render() {
    if (mounted && !list.isConnected) { views.delete(render); return; }
    const lib = library || { sources: [] };
    const q = search.value.trim().toLowerCase();
    const nStyles = lib.sources.reduce((a, s) => a + s.collections.reduce((b, c) => b + c.styles.length, 0), 0);
    const nColl = lib.sources.reduce((a, s) => a + s.collections.length, 0);
    const rows = [];
    if (!nStyles) rows.push(el("div", { class: "dev-note muted" }, t("sty.empty")));
    else if (q) {
      let found = 0;
      for (const src of lib.sources) for (const c of src.collections) for (const s of c.styles) {
        if (!s.name.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q)) continue;
        found++;
        if (found <= 400) rows.push(styleRow(c.id, s, `${src.name} / ${c.rel || c.name}`));
      }
      info.textContent = t("sty.found", { n: found });
    } else {
      for (const src of lib.sources) {
        const sk = "src:" + src.path, so = open.has(sk);
        const n = src.collections.reduce((b, c) => b + c.styles.length, 0);
        const head = el("div", { class: "sty-src" + (so ? " open" : ""), title: src.builtin ? t("sty.builtin") : src.path },
          el("span", { class: "sty-arrow" }, icon(so ? "chevron-down" : "chevron-right", 12)), el("span", { class: "sty-name" }, src.name), el("span", { class: "sty-n" }, String(n)));
        head.addEventListener("click", () => { setOpen(sk, !so); render(); });
        if (!src.builtin) head.addEventListener("contextmenu", (e) => sourceMenu(e, src));
        rows.push(head);
        if (!so) continue;
        const single = src.collections.length === 1;
        for (const c of src.collections) {
          const ck = "c:" + c.id, co = single || open.has(ck);
          if (!single) {
            const ch = el("div", { class: "sty-coll" + (co ? " open" : ""), title: c.rel || c.name },
              el("span", { class: "sty-arrow" }, icon(co ? "chevron-down" : "chevron-right", 12)), el("span", { class: "sty-name" }, c.name), el("span", { class: "sty-n" }, String(c.styles.length)));
            ch.addEventListener("click", () => { setOpen(ck, !co); render(); });
            if (!src.builtin) ch.addEventListener("contextmenu", (e) => collMenu(e, c));
            rows.push(ch);
          }
          if (co) for (const s of c.styles) rows.push(styleRow(c.id, s));
        }
      }
      info.textContent = t("sty.count", { n: nStyles, c: nColl });
    }
    if (!nStyles) info.textContent = "";
    list.replaceChildren(...rows);
    renderProgress();
  }

  function renderProgress() {
    const s = job && job.state;
    progress.hidden = !job;
    importBtn.disabled = !!job;
    if (!job) return;
    const frac = s && s.total ? s.done / s.total : 0;
    progress.replaceChildren(
      el("div", { class: "sty-bar" }, el("div", { style: { width: `${Math.round(frac * 100)}%` } })),
      el("div", { class: "sty-prog-row" },
        el("span", { class: "muted" }, s && s.total ? t("sty.importing", { done: s.done, total: s.total }) : t("sty.scanning", { n: s ? s.scanned : 0 })),
        el("button", { class: "btn btn-small", onclick: () => api("/api/styles/import/cancel", { job: job.id }) }, t("sty.cancel"))));
  }

  let st = 0;
  search.addEventListener("input", () => { clearTimeout(st); st = setTimeout(render, 120); });
  views.add(render);
  const off = bus.on("styles:changed", render);
  const layerToggle = toggle({ label: t("sty.asLayer"), value: asLayer(), onChange: (v) => setState("dev.styles.asLayer", v) });
  layerToggle.el.title = t("sty.asLayerHint");
  body(container, (b) => b.append(
    el("div", { class: "dev-row sty-top" }, search, importBtn), layerToggle.el, progress, list, info,
    el("div", { class: "dev-note muted" }, t("sty.hint"))));
  mounted = true;
  loadLibrary().then(render).catch((e) => { list.replaceChildren(el("div", { class: "dev-note" }, e.message)); });
  render();
  return () => { views.delete(render); if (typeof off === "function") off(); };
}

export function registerStylesTools() {
  registerTool({ id: "dev.styles.lib", tab: "color", title: "dev.styles.lib", order: 3, render(c) { return stylesTool(c); } });
}
