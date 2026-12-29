// BagBridge 3 — Metadata tab tools: rating & label, keywords, description, EXIF info, file.
// (Written by Claude, see _dev/REVIEW_LOG.md.)
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t, getLang } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, toast } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import { isMac } from "/js/shortcuts.js";
import { LABELS, getSelection, getPrimary, getItem, getItems, getMeta, setMeta } from "/js/lib/store.js";

const bodies = {};
const details = new Map();
let notesFocused = false;

function targets() {
  const sel = getSelection();
  if (sel.length) return sel;
  const p = getPrimary();
  return p ? [p] : [];
}

/** Common value of a field over the targets, or undefined when mixed. */
function common(paths, field) {
  let val;
  for (let i = 0; i < paths.length; i++) {
    const m = getMeta(paths[i]);
    const v = m ? m[field] : (field === "rating" ? 0 : "");
    if (i === 0) val = v;
    else if (v !== val) return undefined;
  }
  return val;
}

const none = () => el("div", { class: "meta-empty" }, t("meta.noSelection"));

// ------------------------------------------------------------------ rating & label
function renderRating() {
  const b = bodies.rating;
  if (!b) return;
  const paths = targets();
  if (!paths.length) return b.replaceChildren(none());
  const r = common(paths, "rating");
  const l = common(paths, "label");
  const stars = el("div", { class: "meta-row" + (r === undefined ? " mixed" : "") });
  for (let n = 1; n <= 5; n++) {
    stars.appendChild(el("button", { class: "meta-star" + (r !== undefined && r >= n ? " on" : ""), title: t("meta.stars", { n }),
      onclick: () => setMeta(targets(), { rating: r === n ? 0 : n }) }, icon("star", 16)));
  }
  stars.appendChild(el("button", { class: "meta-reject" + (r === -1 ? " on" : ""), title: t("meta.reject"),
    onclick: () => setMeta(targets(), { rating: r === -1 ? 0 : -1 }) }, icon("reject", 16)));
  const dots = el("div", { class: "meta-row" + (l === undefined ? " mixed" : "") },
    LABELS.map((id) => el("button", { class: "meta-dot" + (l === id ? " on" : ""), dataset: { label: id }, title: t("lib.label." + id),
      onclick: () => setMeta(targets(), { label: l === id ? "" : id }) })),
    el("button", { class: "meta-nolabel", title: t("meta.noLabel"), onclick: () => setMeta(targets(), { label: "" }) }, icon("close", 14)));
  b.replaceChildren(...[stars, dots, (r === undefined || l === undefined) && el("div", { class: "meta-mixed" }, t("meta.mixed"))].filter(Boolean));
}

// ------------------------------------------------------------------ keywords
function addKeywords(raw) {
  const tags = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (tags.length) setMeta(targets(), { addTags: tags });
}

function renderKeywords() {
  const b = bodies.keywords;
  if (!b) return;
  const paths = targets();
  if (!paths.length) return b.replaceChildren(none());
  const count = new Map();
  for (const p of paths) {
    for (const k of (getMeta(p) || {}).tags || []) {
      const key = k.toLowerCase();
      const c = count.get(key) || { name: k, n: 0 };
      c.n++;
      count.set(key, c);
    }
  }
  const chips = el("div", { class: "meta-chips" }, [...count.values()].map(({ name, n }) => {
    const partial = n < paths.length;
    return el("span", { class: "meta-chip" + (partial ? " partial" : ""), title: partial ? t("meta.partial", { n, total: paths.length }) : name },
      name,
      partial && el("button", { title: t("meta.addToAll"), onclick: () => setMeta(targets(), { addTags: [name] }) }, icon("plus", 10)),
      el("button", { title: t("meta.removeKeyword"), onclick: () => setMeta(targets(), { removeTags: [name] }) }, icon("close", 10)));
  }));
  const listId = "meta-kw-suggest";
  const all = new Set();
  for (const it of getItems()) for (const k of (getMeta(it.path) || {}).tags || []) { all.add(k); if (all.size >= 300) break; }
  const datalist = el("datalist", { id: listId }, [...all].sort().map((k) => el("option", { value: k })));
  const input = el("input", { class: "input meta-kw-input", type: "text", placeholder: t("meta.addKeyword"), list: listId });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addKeywords(input.value);
      input.value = "";
    } else if (e.key === "Backspace" && !input.value && count.size) {
      const last = [...count.values()].pop();
      setMeta(targets(), { removeTags: [last.name] });
    }
  });
  input.addEventListener("blur", () => { if (input.value.trim()) { addKeywords(input.value); input.value = ""; } });
  const hadFocus = b.contains(document.activeElement);
  b.replaceChildren(chips, input, datalist);
  if (hadFocus) input.focus();
}

// ------------------------------------------------------------------ description
function renderNotes() {
  const b = bodies.notes;
  if (!b || notesFocused) return;
  const paths = targets();
  if (!paths.length) return b.replaceChildren(none());
  const v = common(paths, "notes");
  const ta = el("textarea", { class: "input meta-notes", rows: "4", placeholder: v === undefined ? t("meta.mixed") : t("meta.notesHint") });
  ta.value = v || "";
  const initial = ta.value;
  const save = () => {
    if (ta.value !== initial || (v === undefined && ta.value)) setMeta(targets(), { notes: ta.value });
  };
  ta.addEventListener("focus", () => { notesFocused = true; });
  ta.addEventListener("blur", () => { notesFocused = false; save(); });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (isMac ? e.metaKey : e.ctrlKey)) { e.preventDefault(); ta.blur(); }
  });
  b.replaceChildren(ta);
}

// ------------------------------------------------------------------ info & file
async function loadDetails(path) {
  const item = getItem(path);
  const key = `${path}|${item ? item.mtime : 0}`;
  if (details.has(key)) return details.get(key);
  const d = await api(`/api/meta/details?path=${encodeURIComponent(path)}`);
  if (details.size > 50) details.delete(details.keys().next().value);
  details.set(key, d);
  return d;
}

function fmtSize(n) {
  if (!n) return "0 B";
  const u = ["B", "kB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1000)));
  return `${(n / 1000 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

function dl(rows) {
  return el("dl", { class: "meta-info" }, rows.filter(([, v]) => v !== "" && v != null).flatMap(([k, v]) => [el("dt", null, t("meta.f." + k)), el("dd", null, String(v))]));
}

async function renderInfo() {
  const bi = bodies.info, bf = bodies.file;
  if (!bi && !bf) return;
  const p = getPrimary();
  if (!p) {
    if (bi) bi.replaceChildren(none());
    if (bf) bf.replaceChildren(none());
    return;
  }
  let d;
  try {
    d = await loadDetails(p);
  } catch (e) {
    return;
  }
  if (getPrimary() !== p) return;
  const ex = d.exif || {};
  if (bi) {
    if (d.file.kind === "folder" || !Object.keys(ex).length) bi.replaceChildren(el("div", { class: "meta-empty" }, t("meta.noExif")));
    else {
      const mp = ex.width && ex.height ? ` · ${(ex.width * ex.height / 1e6).toFixed(1)} MP` : "";
      bi.replaceChildren(dl([
        ["camera", ex.camera], ["lens", ex.lens],
        ["exposure", ex.exposure && (ex.exposure.endsWith("s") ? ex.exposure : `${ex.exposure} s`)], ["aperture", ex.fnumber && `f/${ex.fnumber}`], ["iso", ex.iso],
        ["focal", ex.focal && `${Math.round(ex.focal)} mm` + (ex.focal35 && Math.round(ex.focal35) !== Math.round(ex.focal) ? ` (${ex.focal35} mm eq.)` : "")],
        ["captured", ex.captured && new Date(ex.captured).toLocaleString(getLang())],
        ["dimensions", ex.width && `${ex.width} × ${ex.height}${mp}`],
        ["software", ex.software], ["artist", ex.artist], ["copyright", ex.copyright],
      ]));
    }
  }
  if (bf) {
    const f = d.file;
    const reveal = el("button", { class: "btn", onclick: () => api("/api/reveal", { path: f.path }).catch((e) => toast(e.message, "error")) }, t(isMac ? "lib.revealMac" : "lib.revealWin"));
    const open = el("button", { class: "btn", onclick: () => api("/api/open-default", { path: f.path }).catch((e) => toast(e.message, "error")) }, t("lib.openDefault"));
    bf.replaceChildren(dl([
      ["name", f.name], ["kind", t("lib.kindName." + f.kind)], ["size", f.kind === "folder" ? "" : fmtSize(f.size)],
      ["modified", new Date(f.mtime * 1000).toLocaleString(getLang())], ["path", f.path],
      ["storage", t("meta.storage." + ((d.meta && d.meta.storage) || "none"))],
    ]), el("div", { class: "meta-actions" }, reveal, f.kind === "folder" ? null : open));
  }
}

function renderAll() {
  renderRating();
  renderKeywords();
  renderNotes();
  renderInfo();
}

export function registerMetaTools() {
  const reg = (id, key, order, fn) => registerTool({ id: "meta." + id, tab: "metadata", title: "meta." + id, order, render(c) {
    bodies[key] = el("div", { class: "meta-body" });
    c.appendChild(bodies[key]);
    fn();
  } });
  reg("rating", "rating", 10, renderRating);
  reg("keywords", "keywords", 20, renderKeywords);
  reg("description", "notes", 30, renderNotes);
  reg("info", "info", 40, renderInfo);
  reg("file", "file", 50, renderInfo);
  let timer = 0;
  bus.on("lib:selection", () => { clearTimeout(timer); timer = setTimeout(renderAll, 40); });
  bus.on("lib:meta", (paths) => {
    const sel = new Set(targets());
    if (!paths.some((p) => sel.has(p))) return;
    renderRating();
    renderKeywords();
    renderNotes();
    if (bodies.file) renderInfo();
  });
  bus.on("lang", renderAll);
}
