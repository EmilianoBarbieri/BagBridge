// BagBridge 3 — merge dialog (phase 9, block 3; written by Claude): HDR, focus stacking, panorama of the selected
// pictures. Options, progress and cancel; the result (a DNG next to the first picture) is selected when done.
import { api } from "/js/api.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, dialog, toggle, toast } from "/js/ui-kit.js";
import { refresh, select, getItem } from "/js/lib/store.js";

registerStrings("it", {
  "mg.menu": "Unisci", "mg.hdr": "HDR…", "mg.focus": "Focus stacking…", "mg.panorama": "Panoramica…",
  "mg.title.hdr": "Unione HDR", "mg.title.focus": "Focus stacking", "mg.title.panorama": "Panoramica",
  "mg.desc.hdr": "Unisce esposizioni diverse della stessa scena in un DNG con tutta la gamma dinamica.",
  "mg.desc.focus": "Unisce scatti messi a fuoco a distanze diverse in un'unica foto nitida (macro, paesaggio, prodotti).",
  "mg.desc.panorama": "Unisce scatti in fila, fatti ruotando la fotocamera, in una panoramica (proiezione cilindrica).",
  "mg.align": "Allinea gli scatti (a mano libera)", "mg.deghost": "Elimina i fantasmi (soggetti in movimento)",
  "mg.autocrop": "Ritaglia i bordi vuoti", "mg.count": "{n} foto selezionate", "mg.start": "Unisci", "mg.cancel": "Annulla",
  "mg.close": "Chiudi", "mg.running": "Unione in corso…", "mg.done": "Fatto: {name} ({s} s)", "mg.error": "Unione non riuscita: {e}",
  "mg.cancelled": "Unione annullata", "mg.step.merge": "unione", "mg.step.align": "allineamento", "mg.step.stack": "fusione",
  "mg.step.blend": "fusione", "mg.step.save": "salvataggio", "mg.step.crop": "ritaglio",
  "mg.note": "Il risultato è un DNG lineare accanto alla prima foto: si sviluppa come un RAW, anche in altri programmi.",
});
registerStrings("en", {
  "mg.menu": "Merge", "mg.hdr": "HDR…", "mg.focus": "Focus stacking…", "mg.panorama": "Panorama…",
  "mg.title.hdr": "HDR merge", "mg.title.focus": "Focus stacking", "mg.title.panorama": "Panorama",
  "mg.desc.hdr": "Merges different exposures of the same scene into a DNG with the whole dynamic range.",
  "mg.desc.focus": "Merges shots focused at different distances into one sharp picture (macro, landscape, products).",
  "mg.desc.panorama": "Merges a row of shots taken by turning the camera into a panorama (cylindrical projection).",
  "mg.align": "Align the shots (handheld)", "mg.deghost": "Remove ghosts (moving subjects)",
  "mg.autocrop": "Crop the empty borders", "mg.count": "{n} pictures selected", "mg.start": "Merge", "mg.cancel": "Cancel",
  "mg.close": "Close", "mg.running": "Merging…", "mg.done": "Done: {name} ({s} s)", "mg.error": "Merge failed: {e}",
  "mg.cancelled": "Merge cancelled", "mg.step.merge": "merging", "mg.step.align": "aligning", "mg.step.stack": "fusing",
  "mg.step.blend": "blending", "mg.step.save": "saving", "mg.step.crop": "cropping",
  "mg.note": "The result is a linear DNG next to the first picture: it develops like a raw file, in other programs too.",
});

export const MERGE_KINDS = ["hdr", "focus", "panorama"];

/** Open the merge dialog for `paths` (files in shooting order). */
export function openMergeDialog(kind, paths) {
  // shooting order: camera file numbers (natural sort of the names)
  const files = paths.filter((p) => { const it = getItem(p); return it && !it.isDir && !it.variant && ["raw", "image"].includes(it.kind); })
    .sort((a, b) => a.split(/[\\/]/).pop().localeCompare(b.split(/[\\/]/).pop(), undefined, { numeric: true }));
  if (files.length < 2) { toast(t("mg.count", { n: files.length }), "info"); return null; }
  const opts = { align: true, deghost: true, autocrop: true };
  const rows = [];
  if (kind !== "panorama") rows.push(toggle({ label: t("mg.align"), value: true, onChange: (v) => { opts.align = v; } }).el);
  if (kind === "hdr") rows.push(toggle({ label: t("mg.deghost"), value: true, onChange: (v) => { opts.deghost = v; } }).el);
  if (kind === "panorama") rows.push(toggle({ label: t("mg.autocrop"), value: true, onChange: (v) => { opts.autocrop = v; } }).el);
  const bar = el("div", { class: "mg-bar" }, el("div", { class: "mg-fill" }));
  const state = el("div", { class: "mg-state muted" });
  const prog = el("div", { class: "mg-progress", hidden: true }, bar, state);
  const body = el("div", { class: "mg-body" },
    el("div", { class: "dev-note" }, t("mg.desc." + kind)),
    el("div", { class: "dev-note muted" }, t("mg.count", { n: files.length })),
    ...rows, prog, el("div", { class: "dev-note muted" }, t("mg.note")));
  let job = null, timer = 0, finished = false;
  const startBtn = { label: t("mg.start"), primary: true, onClick: () => { if (!job) start(); return false; } };
  const cancelBtn = { label: t("mg.cancel"), onClick: () => { if (job && !finished) { api("/api/merge/cancel", { job }).catch(() => {}); return false; } clearInterval(timer); return true; } };
  const dlg = dialog({ title: t("mg.title." + kind), body, buttons: [cancelBtn, startBtn], width: 460 });
  const primary = dlg.el.querySelector(".bb-dialog-foot .btn.primary");
  async function start() {
    try {
      const r = await api("/api/merge/start", { kind, paths: files, options: opts });
      job = r.job;
      prog.hidden = false;
      if (primary) primary.disabled = true;
      state.textContent = t("mg.running");
      timer = setInterval(poll, 500);
    } catch (e) { toast(e.message, "error"); }
  }
  async function poll() {
    let s;
    try { s = await api(`/api/merge/status?job=${job}`); } catch (e) { return; }
    bar.firstChild.style.width = `${Math.round((s.progress || 0) * 100)}%`;
    if (s.state === "running") {
      state.textContent = `${t("mg.running")} ${Math.round(s.progress * 100)} %` + (s.text ? ` · ${t("mg.step." + s.text) !== "mg.step." + s.text ? t("mg.step." + s.text) : s.text}` : "");
      return;
    }
    clearInterval(timer);
    finished = true;
    if (s.state === "done") {
      const name = s.out.split(/[\\/]/).pop();
      toast(t("mg.done", { name, s: s.info.seconds }), "info");
      dlg.close();
      await refresh().catch(() => {});
      if (getItem(s.out)) select(s.out, "single");
    } else if (s.state === "cancelled") {
      toast(t("mg.cancelled"), "info");
      dlg.close();
    } else {
      state.textContent = t("mg.error", { e: s.error });
      toast(t("mg.error", { e: s.error }), "error");
      if (primary) { primary.disabled = false; job = null; finished = false; }
    }
  }
  return dlg;
}
