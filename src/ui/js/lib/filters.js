// BagBridge 3 — "Filters" tool and the browser toolbar (crumbs, count, search, sort, thumbnail size).
// (Qwen's task looped without output; written in review, see _dev/REVIEW_LOG.md.)
import { bus } from "/js/bus.js";
import { regeneratePreviews } from "/js/lib/actions.js";
import { t } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, iconButton, openMenu, segmented, toggle } from "/js/ui-kit.js";
import { registerTool, showTab } from "/js/tools.js";
import {
  LABELS, getFilter, setFilter, getSort, setSort, getVisible, getItems, getSelection, getFolder, openFolder,
  getThumbSize, setThumbSize,
} from "/js/lib/store.js";
import { getMode } from "/js/lib/grid.js";

const KINDS = ["raw", "image", "video", "other"];
const SORT_KEYS = ["name", "captured", "mtime", "size", "rating", "kind"];
let filterBody = null;
let countEl = null;
let searchEl = null;
let filterBtn = null;
let sizeEl = null;
let crumbsEl = null;
let textTimer = 0;

const fileCount = (list) => list.reduce((n, i) => n + (i.isDir ? 0 : 1), 0);

function filterActive(f = getFilter()) {
  return f.minRating !== 0 || f.labels.length > 0 || f.kinds.length > 0 || !!f.text || f.hideRejected;
}

function setText(v) {
  clearTimeout(textTimer);
  textTimer = setTimeout(() => setFilter({ text: v.trim() }), 200);
}

function toggleIn(list, v) {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function renderFilters() {
  if (!filterBody) return;
  if (filterBody.contains(document.activeElement)) {        // typing in the search field: refresh only the count
    const c = filterBody.querySelector(".lib-fcount");
    if (c) c.textContent = t("lib.f.count", { shown: fileCount(getVisible()), total: fileCount(getItems()) });
    return;
  }
  const f = getFilter();
  const rating = segmented({
    items: [{ value: 0, label: t("lib.f.all") },
      ...[1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n}★`, title: t("lib.f.minStars", { n }) })),
      { value: -1, icon: "reject", title: t("lib.f.rejected") }],
    value: f.minRating,
    onChange: (v) => setFilter({ minRating: v }),
  });
  const labels = el("div", { class: "lib-flabels" }, LABELS.map((id) => el("button", {
    class: "lib-fdot" + (f.labels.includes(id) ? " on" : ""), dataset: { label: id }, title: t("lib.label." + id),
    onclick: () => setFilter({ labels: toggleIn(getFilter().labels, id) }),
  })));
  const kinds = el("div", { class: "lib-chips" }, KINDS.map((k) => el("button", {
    class: "lib-chip" + (f.kinds.includes(k) ? " on" : ""),
    onclick: () => setFilter({ kinds: toggleIn(getFilter().kinds, k) }),
  }, t("lib.kind." + k))));
  const text = el("input", { class: "input lib-ftext", type: "search", placeholder: t("lib.f.search"), value: f.text });
  text.addEventListener("input", () => setText(text.value));
  const reset = el("button", { class: "btn lib-freset", disabled: !filterActive(f),
    onclick: () => setFilter({ minRating: 0, labels: [], kinds: [], text: "", hideRejected: false }) }, t("lib.f.reset"));
  const vis = getVisible();
  filterBody.replaceChildren(
    el("div", { class: "lib-frow" }, el("div", { class: "lib-flabel" }, t("lib.f.rating")), rating.el),
    el("div", { class: "lib-frow" }, el("div", { class: "lib-flabel" }, t("lib.f.labels")), labels),
    el("div", { class: "lib-frow" }, el("div", { class: "lib-flabel" }, t("lib.f.kinds")), kinds),
    toggle({ label: t("lib.f.hideRejected"), value: f.hideRejected, onChange: (v) => setFilter({ hideRejected: v }) }).el,
    text,
    el("div", { class: "lib-frow lib-fend" }, el("span", { class: "lib-fcount muted" },
      t("lib.f.count", { shown: fileCount(vis), total: fileCount(getItems()) })), reset),
  );
}

export function registerFilterTool() {
  registerTool({ id: "lib.filters", tab: "library", title: "lib.filters", order: 30, render(container) {
    filterBody = el("div", { class: "lib-filters" });
    container.appendChild(filterBody);
    renderFilters();
  } });
}

// ------------------------------------------------------------------ browser toolbar
function renderCrumbs() {
  if (!crumbsEl) return;
  const f = getFolder();
  const crumbs = f ? f.crumbs : [];
  const btn = (c, last) => el("button", { class: "lib-crumb" + (last ? " last" : ""), title: c.path,
    onclick: () => openFolder(c.path).catch(() => {}) }, c.name);
  let nodes;
  if (crumbs.length > 4) {
    const hidden = crumbs.slice(1, -2);
    const more = el("button", { class: "lib-crumb", title: t("lib.morePath"), onclick: (e) => openMenu(e.currentTarget,
      hidden.map((c) => ({ label: c.name, onClick: () => openFolder(c.path).catch(() => {}) }))) }, "…");
    nodes = [btn(crumbs[0]), more, ...crumbs.slice(-2).map((c, i) => btn(c, i === 1))];
  } else {
    nodes = crumbs.map((c, i) => btn(c, i === crumbs.length - 1));
  }
  crumbsEl.replaceChildren(...nodes);
}

function renderCount() {
  if (!countEl) return;
  const n = getVisible().length;
  const s = getSelection().length;
  countEl.textContent = t("lib.count", { n }) + (s > 1 ? " · " + t("lib.selected", { n: s }) : "");
  if (filterBtn) filterBtn.classList.toggle("active", filterActive());
}

function sortMenu(anchor) {
  const s = getSort();
  openMenu(anchor, [
    ...SORT_KEYS.map((k) => ({ label: t("lib.sort." + k), checked: s.key === k, onClick: () => setSort(k, getSort().dir) })),
    "-",
    { label: t("lib.sort.asc"), checked: s.dir === "asc", onClick: () => setSort(getSort().key, "asc") },
    { label: t("lib.sort.desc"), checked: s.dir === "desc", onClick: () => setSort(getSort().key, "desc") },
  ]);
}

function syncSize() {
  if (!sizeEl) return;
  sizeEl.value = String(getThumbSize());
  sizeEl.hidden = getMode() === "strip";
}

export function initBrowserBar() {
  const bar = document.getElementById("browser-toolbar");
  bar.classList.add("lib-bar");
  crumbsEl = el("div", { class: "lib-crumbs" });
  countEl = el("span", { class: "lib-count muted" });
  filterBtn = iconButton({ icon: "filter", title: t("lib.filters"), onClick: () => showTab("library") });
  searchEl = el("input", { class: "input lib-search", type: "search", placeholder: t("lib.f.search") });
  searchEl.addEventListener("input", () => setText(searchEl.value));
  const sortBtn = iconButton({ icon: "sort", title: t("lib.sort.title"), onClick: () => sortMenu(sortBtn) });
  sizeEl = el("input", { class: "lib-size", type: "range", min: "64", max: "400", step: "8", title: t("lib.thumbSize") });
  sizeEl.addEventListener("input", () => setThumbSize(Number(sizeEl.value)));
  const regenBtn = iconButton({ icon: "refresh", title: t("lib.regen.button"), onClick: () => regeneratePreviews() });
  bar.replaceChildren(crumbsEl, el("div", { class: "lib-bar-right" }, countEl, filterBtn, searchEl, sortBtn, regenBtn, sizeEl));
  syncSize();

  const onView = () => {
    renderCount();
    renderFilters();
    if (document.activeElement !== searchEl) searchEl.value = getFilter().text;
  };
  bus.on("lib:folder", () => { renderCrumbs(); renderCount(); });
  bus.on("lib:items", onView);
  bus.on("lib:view", onView);
  bus.on("lib:meta", () => { renderCount(); renderFilters(); });
  bus.on("lib:selection", renderCount);
  bus.on("lib:thumbsize", syncSize);
  bus.on("layout", () => setTimeout(syncSize, 0));
  bus.on("lang", () => {
    searchEl.placeholder = t("lib.f.search");
    renderCount();
    renderFilters();
  });
  renderCrumbs();
  renderCount();
}
