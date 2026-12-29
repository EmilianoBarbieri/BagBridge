// BagBridge 3 — tool docks of the three work spaces (Library, Develop, Capture), phase 9 block 1 (Claude).
// Layout of BagBridge 2.x: every space has a left and a right dock; Develop's right dock is split in modules
// (All, Layers, Tone, Color, Effects, Optics, Output) like 2.x/Capture One; Histogram and Layers are pinned on top in
// Develop and Capture. Any tool can be reordered (grip), moved to the other dock, detached into a floating window and
// docked again, and shown in other spaces too (menu ⋯). A tool's DOM card is built once and re-parented: only one
// space is visible at a time, so the same tool can live in several spaces.
// State: "spaces.<space>.{left,right,floats,removed,module}" (layout.js keeps the sizes and the browser position in
// the same object), "tools.collapsed.<toolId>".
import { getState, setState } from "/js/state.js";
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, openMenu, tooltip } from "/js/ui-kit.js";

export const SPACES = ["library", "develop", "capture"];
export const MODULES = ["all", "layers", "tone", "color", "effects", "optics", "output"];
const MODULE_ICONS = { all: "grid", layers: "layers", tone: "tone", color: "palette", effects: "effects", optics: "lens", output: "export" };
const MODULE_ORDER = ["library", "metadata", "capture", "layers", "tone", "color", "effects", "optics", "output"];
const PINNED = { develop: ["dev.histogram", "dev.layers"], capture: ["dev.histogram", "dev.layers"], library: ["lib.preview"] };
// where a tool registered with the old tab ids lives by default
const TAB_HOME = {
  library: ["library", "left", "library"], metadata: ["library", "right", "metadata"], capture: ["capture", "right", "capture"],
  exposure: ["develop", "right", "tone"], color: ["develop", "right", "color"], details: ["develop", "right", "effects"],
  lens: ["develop", "right", "optics"], layers: ["develop", "right", "layers"], output: ["develop", "right", "output"],
};
// 2.x grouping: film/LUT, vignette and grain are Effects, the camera profile and copy/paste are Tone
const MODULE_OVERRIDE = { "dev.film": "effects", "dev.lut": "effects", "dev.vignette": "effects", "dev.grain": "effects",
  "dev.base": "tone", "dev.adjust": "tone" };

registerStrings("it", {
  "mod.all": "Tutti", "mod.layers": "Livelli", "mod.tone": "Tono", "mod.color": "Colore", "mod.effects": "Effetti",
  "mod.optics": "Ottica", "mod.output": "Uscita", "mod.library": "Libreria", "mod.metadata": "Metadati", "mod.capture": "Cattura",
  "dock.detach": "Stacca in una finestra", "dock.attach": "Aggancia al pannello", "dock.toLeft": "Sposta nel pannello sinistro",
  "dock.toRight": "Sposta nel pannello destro", "dock.showIn": "Mostra negli spazi di lavoro", "dock.remove": "Togli da questo spazio",
  "dock.add": "Aggiungi strumento", "dock.addNone": "Tutti gli strumenti sono già presenti", "dock.drop": "Rilascia qui",
  "dock.pinned": "Sempre in cima", "dock.menu": "Opzioni dello strumento", "tools.empty": "Nessuno strumento",
});
registerStrings("en", {
  "mod.all": "All", "mod.layers": "Layers", "mod.tone": "Tone", "mod.color": "Color", "mod.effects": "Effects",
  "mod.optics": "Optics", "mod.output": "Output", "mod.library": "Library", "mod.metadata": "Metadata", "mod.capture": "Capture",
  "dock.detach": "Detach into a window", "dock.attach": "Dock to the panel", "dock.toLeft": "Move to the left panel",
  "dock.toRight": "Move to the right panel", "dock.showIn": "Show in work spaces", "dock.remove": "Remove from this space",
  "dock.add": "Add tool", "dock.addNone": "Every tool is already here", "dock.drop": "Drop here",
  "dock.pinned": "Always on top", "dock.menu": "Tool options", "tools.empty": "No tools",
});

const tools = new Map();     // id -> tool {id, title, render, order, module, home: [space, dock]}
const cards = new Map();     // id -> section.tool
let space = null;            // visible space
let initialized = false;
const scrollPos = new Map(); // "<space>.<dock>" -> scrollTop
let dragging = false;        // a tool is being dragged: both docks stay open as drop targets

// ------------------------------------------------------------------ registration
export function registerTool(tool) {
  const [sp, dock, mod] = TAB_HOME[tool.tab] || [tool.space || "develop", tool.dock || "right", tool.module || "all"];
  tools.set(tool.id, { ...tool, module: MODULE_OVERRIDE[tool.id] || tool.module || mod, home: [tool.space || sp, tool.dock || dock] });
  if (initialized && space) scheduleRender();
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => { renderQueued = false; if (space) renderSpace(space); });
}

/** Compatibility: tools registered before phase 9 call registerTab; tabs no longer exist. */
export function registerTab() {}

// ------------------------------------------------------------------ state helpers
function spaceState(sp) {
  const s = getState("spaces." + sp, {}) || {};
  return { left: s.left || [], right: s.right || [], floats: s.floats || [], removed: s.removed || [], module: s.module || "all" };
}

function saveSpace(sp, st) {
  for (const k of ["left", "right", "floats", "removed", "module"]) setState(`spaces.${sp}.${k}`, st[k]);
}

const pinnedOf = (sp) => (PINNED[sp] || []).filter((id) => tools.has(id));
const isPinned = (sp, id) => (PINNED[sp] || []).includes(id);
const rank = (tool) => [MODULE_ORDER.indexOf(tool.module) + 1 || 99, tool.order ?? 0];
const before = (a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1]; };

/** Place tools never seen by their home space (first start, or a tool added by an update) in their default dock. */
function assignNew(sp, st) {
  const known = new Set([...st.left, ...st.right, ...st.removed, ...st.floats.map((f) => f.id), ...(PINNED[sp] || [])]);
  let changed = false;
  for (const tool of [...tools.values()].sort(before)) {
    if (tool.home[0] !== sp || known.has(tool.id)) continue;
    const list = st[tool.home[1] === "left" ? "left" : "right"];
    const at = list.findIndex((id) => tools.has(id) && before(tool, tools.get(id)) < 0);
    list.splice(at < 0 ? list.length : at, 0, tool.id);
    changed = true;
  }
  // a pinned tool is never in a list of its space
  for (const k of ["left", "right"]) {
    const keep = st[k].filter((id) => !isPinned(sp, id));
    if (keep.length !== st[k].length) { st[k] = keep; changed = true; }
  }
  return changed;
}

function visibleIn(sp, st, id) {
  return isPinned(sp, id) || st.left.includes(id) || st.right.includes(id) || st.floats.some((f) => f.id === id);
}

// ------------------------------------------------------------------ cards
function buildCard(tool) {
  const card = el("section", { class: "tool", "data-tool": tool.id });
  const head = el("div", { class: "tool-head" });
  head.innerHTML = `<span class="tool-grip">${icon("grip", 12)}</span><span class="tool-chev">${icon("chevron-down", 12)}</span>` +
    `<span class="tool-title"></span><div class="tool-actions"></div><div class="tool-own"></div>`;
  head.querySelector(".tool-title").textContent = t(tool.title);
  const own = head.querySelector(".tool-own");
  const detach = el("button", { type: "button", class: "icon-btn tool-detach", "aria-label": t("dock.detach") });
  detach.innerHTML = icon("detach", 13);
  tooltip(detach, () => detach.getAttribute("aria-label"));
  detach.addEventListener("click", (e) => { e.stopPropagation(); toggleFloat(tool.id); });
  const menu = el("button", { type: "button", class: "icon-btn tool-menu", "aria-label": t("dock.menu") });
  menu.innerHTML = icon("dots", 13);
  tooltip(menu, () => t("dock.menu"));
  menu.addEventListener("click", (e) => { e.stopPropagation(); openMenu(menu, toolMenu(tool.id)); });
  own.append(detach, menu);
  const body = el("div", { class: "tool-body" });
  card.append(head, body);
  head.addEventListener("click", (e) => {
    if (e.target.closest(".tool-actions, .tool-own, .tool-grip")) return;
    if (card.closest(".tool-float") && card.closest(".tool-float").dataset.moved === "1") return;
    toggleCollapse(card, e.altKey);
  });
  head.querySelector(".tool-grip").addEventListener("pointerdown", (e) => startDrag(e, tool.id));
  cards.set(tool.id, card);          // before render(): tools call setToolActions() while rendering
  try {
    tool.render(body);
  } catch (err) {
    console.error("[tools] render failed for", tool.id, err);
    body.textContent = String(err && err.message || err);
  }
  return card;
}

function cardOf(id) {
  return cards.get(id) || buildCard(tools.get(id));
}

function toggleCollapse(card, collapseOthers) {
  const collapsed = getState("tools.collapsed", {}) || {};
  if (collapseOthers) {
    // Alt+click: open this one, collapse the other tools of the same dock
    card.parentElement.querySelectorAll(":scope > .tool").forEach((c) => {
      const on = c !== card;
      c.classList.toggle("collapsed", on);
      collapsed[c.dataset.tool] = on;
    });
  } else {
    const now = !card.classList.contains("collapsed");
    card.classList.toggle("collapsed", now);
    collapsed[card.dataset.tool] = now;
  }
  setState("tools.collapsed", collapsed);
}

// ------------------------------------------------------------------ rendering
function dockEl(side) {
  return document.getElementById(side === "left" ? "dock-left" : "dock-right");
}

function buildDock(side) {
  const d = dockEl(side);
  d.replaceChildren(
    el("div", { class: "dock-modules" }),
    el("div", { class: "dock-scroll" }, el("div", { class: "dock-pinned" }), el("div", { class: "dock-list", "data-side": side }),
      el("div", { class: "dock-drop-hint" }, t("dock.drop"))),
    el("div", { class: "dock-foot" }));
  const foot = d.querySelector(".dock-foot");
  const add = el("button", { type: "button", class: "dock-add" });
  add.innerHTML = icon("plus", 12) + `<span>${t("dock.add")}</span>`;
  add.addEventListener("click", () => openMenu(add, addMenu(side)));
  foot.appendChild(add);
  d.querySelector(".dock-scroll").addEventListener("scroll", (e) => {
    if (space) scrollPos.set(`${space}.${side}`, e.currentTarget.scrollTop);
  }, { passive: true });
}

export function renderSpace(sp) {
  if (!initialized) return;
  space = sp;
  const st = spaceState(sp);
  if (assignNew(sp, st)) saveSpace(sp, st);
  const collapsed = getState("tools.collapsed", {}) || {};
  const app = document.getElementById("app");
  // cards of the previous space go back to a detached state before being placed again
  for (const card of cards.values()) card.remove();
  document.getElementById("floats").replaceChildren();

  const counts = {};
  for (const side of ["left", "right"]) {
    const d = dockEl(side);
    const pinnedBox = d.querySelector(".dock-pinned");
    const list = d.querySelector(".dock-list");
    const mods = d.querySelector(".dock-modules");
    const withModules = sp === "develop" && side === "right";
    mods.hidden = !withModules;
    if (withModules) renderModules(mods, st.module);
    const pinned = side === "right" ? pinnedOf(sp) : [];
    pinnedBox.replaceChildren(...pinned.map((id) => {
      const c = cardOf(id);
      c.classList.add("pinned");
      c.classList.toggle("collapsed", !!collapsed[id]);
      return c;
    }));
    const ids = st[side].filter((id) => tools.has(id));
    const shown = ids.filter((id) => !withModules || st.module === "all" || tools.get(id).module === st.module);
    list.replaceChildren(...shown.map((id) => {
      const c = cardOf(id);
      c.classList.remove("pinned");
      c.classList.toggle("collapsed", collapsed[id] ?? !!tools.get(id).defaultCollapsed);
      return c;
    }));
    counts[side] = pinned.length + ids.length;
    d.querySelector(".dock-scroll").scrollTop = scrollPos.get(`${sp}.${side}`) || 0;
  }
  app.dataset.leftDock = counts.left || dragging ? "1" : "0";
  app.dataset.rightDock = counts.right || dragging ? "1" : "0";
  for (const f of st.floats) if (tools.has(f.id)) placeFloat(f, collapsed);
  bus.emit("tools:tab", sp + ":" + st.module);
  bus.emit("docks", counts);
}

function renderModules(box, current) {
  box.replaceChildren(...MODULES.map((m) => {
    const b = el("button", { type: "button", class: "dock-mod" + (m === current ? " active" : ""), "data-module": m, title: t("mod." + m) },
      icon(MODULE_ICONS[m] || "dot", 15), el("span", { class: "dock-mod-label" }, t("mod." + m)));
    b.addEventListener("click", () => setModule(m));
    return b;
  }));
}

export function setModule(m) {
  if (!MODULES.includes(m) || !space) return;
  setState(`spaces.${space}.module`, m);
  renderSpace(space);
}

export function getModule() {
  return space ? spaceState(space).module : "all";
}

// ------------------------------------------------------------------ floating windows
function placeFloat(f, collapsed) {
  const card = cardOf(f.id);
  card.classList.remove("pinned");
  card.classList.toggle("collapsed", !!collapsed[f.id]);
  const win = el("div", { class: "tool-float", "data-tool": f.id });
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = Math.min(Math.max(f.w || 300, 220), vw - 20);
  win.style.width = `${w}px`;
  win.style.left = `${Math.min(Math.max(f.x ?? 200, 0), vw - 80)}px`;
  win.style.top = `${Math.min(Math.max(f.y ?? 120, 44), vh - 40)}px`;
  if (f.h) win.style.height = `${Math.min(f.h, vh - 60)}px`;
  const grow = el("div", { class: "tool-float-resize" });
  win.append(card, grow);
  document.getElementById("floats").appendChild(win);
  // move by the title bar, resize by the corner; positions are saved on release
  const head = card.querySelector(".tool-head");
  const drag = (handle, onMove) => handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest(".tool-actions, .tool-own, .tool-grip")) return;
    e.preventDefault();
    const r = win.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
    win.dataset.moved = "0";
    try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic events (tests) */ }
    const move = (ev) => { if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 3) win.dataset.moved = "1"; onMove(r, ev.clientX - x0, ev.clientY - y0); };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      const b = win.getBoundingClientRect();
      updateFloat(f.id, { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: win.style.height ? Math.round(b.height) : 0 });
      setTimeout(() => { win.dataset.moved = "0"; }, 0);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
  // title bar: move the window; released over a dock (highlighted, insertion line shown) it docks there
  head.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest(".tool-actions, .tool-own, .tool-grip")) return;
    e.preventDefault();
    const r = win.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
    const line = el("div", { class: "tool-drop" });
    let target = null, restore = null;
    win.dataset.moved = "0";
    try { head.setPointerCapture(e.pointerId); } catch { /* synthetic events (tests) */ }
    const move = (ev) => {
      if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 3 && win.dataset.moved !== "1") { win.dataset.moved = "1"; restore = openDocks(); }
      if (win.dataset.moved !== "1") return;
      win.style.left = `${r.left + ev.clientX - x0}px`;
      win.style.top = `${Math.max(44, r.top + ev.clientY - y0)}px`;
      win.style.pointerEvents = "none";                     // let the docks under the window be found
      const dock = dockAt(ev.clientX, ev.clientY);
      target = dock ? showDrop(dock, ev.clientY, card, line) : null;
      if (!dock) clearDrop(line);
      win.classList.toggle("will-dock", !!dock);
    };
    const up = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      win.style.pointerEvents = "";
      clearDrop(line);
      if (restore) restore();
      if (target) { moveTo(f.id, target.side, target.beforeId, target.afterVisible); return; }
      const b = win.getBoundingClientRect();
      updateFloat(f.id, { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: win.style.height ? Math.round(b.height) : 0 });
      setTimeout(() => { win.dataset.moved = "0"; }, 0);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
  });
  drag(grow, (r, dx, dy) => { win.style.width = `${Math.max(220, r.width + dx)}px`; win.style.height = `${Math.max(80, r.height + dy)}px`; });
}

function updateFloat(id, patch) {
  const st = spaceState(space);
  const f = st.floats.find((x) => x.id === id);
  if (!f) return;
  Object.assign(f, patch);
  setState(`spaces.${space}.floats`, st.floats);
}

function toggleFloat(id) {
  const st = spaceState(space);
  if (isPinned(space, id)) return;
  const f = st.floats.find((x) => x.id === id);
  if (f) {
    st.floats = st.floats.filter((x) => x.id !== id);
    st[f.from === "left" ? "left" : "right"].push(id);
  } else {
    const card = cards.get(id);
    const r = card ? card.getBoundingClientRect() : { left: 240, top: 120, width: 300 };
    const from = st.left.includes(id) ? "left" : "right";
    st.left = st.left.filter((x) => x !== id);
    st.right = st.right.filter((x) => x !== id);
    const x = from === "right" ? r.left - Math.max(r.width, 280) - 24 : r.left + r.width + 24;
    st.floats.push({ id, from, x: Math.round(x), y: Math.round(Math.max(60, r.top)), w: Math.round(Math.max(r.width, 280)), h: 0 });
  }
  saveSpace(space, st);
  renderSpace(space);
}

// ------------------------------------------------------------------ moving tools
/** Put a tool in a dock of the current space, before `beforeId` (null: after the last visible card). */
function moveTo(id, side, beforeId, afterVisible) {
  const st = spaceState(space);
  st.left = st.left.filter((x) => x !== id);
  st.right = st.right.filter((x) => x !== id);
  st.floats = st.floats.filter((x) => x.id !== id);
  st.removed = st.removed.filter((x) => x !== id);
  const list = st[side];
  let at = beforeId ? list.indexOf(beforeId) : -1;
  if (at < 0 && afterVisible) at = list.indexOf(afterVisible) + 1;
  list.splice(at < 0 ? list.length : at, 0, id);
  saveSpace(space, st);
  renderSpace(space);
}

function setInSpace(id, sp, on) {
  const st = spaceState(sp);
  assignNew(sp, st);
  if (isPinned(sp, id)) return;
  st.left = st.left.filter((x) => x !== id);
  st.right = st.right.filter((x) => x !== id);
  st.floats = st.floats.filter((x) => x.id !== id);
  st.removed = st.removed.filter((x) => x !== id);
  if (on) st.right.push(id);
  else st.removed.push(id);
  saveSpace(sp, st);
  if (sp === space) renderSpace(space);
}

function toolMenu(id) {
  const st = spaceState(space);
  const floating = st.floats.some((f) => f.id === id);
  const side = st.left.includes(id) ? "left" : "right";
  const items = [];
  if (!isPinned(space, id)) {
    items.push({ label: t(floating ? "dock.attach" : "dock.detach"), onClick: () => toggleFloat(id) });
    items.push({ label: t(side === "left" || floating ? "dock.toRight" : "dock.toLeft"),
      onClick: () => moveTo(id, side === "left" || floating ? "right" : "left", null) });
  } else {
    items.push({ label: t("dock.pinned"), disabled: true });
  }
  items.push({ label: t("dock.showIn"), submenu: SPACES.map((sp) => {
    const on = visibleIn(sp, (() => { const s = spaceState(sp); assignNew(sp, s); return s; })(), id);
    return { label: t("space." + sp), checked: on, disabled: isPinned(sp, id), onClick: () => setInSpace(id, sp, !on) };
  }) });
  if (!isPinned(space, id)) items.push("-", { label: t("dock.remove"), onClick: () => setInSpace(id, space, false) });
  return items;
}

function addMenu(side) {
  const st = spaceState(space);
  const missing = [...tools.values()].filter((tool) => !visibleIn(space, st, tool.id) && !isPinned(space, tool.id)).sort(before);
  if (!missing.length) return [{ label: t("dock.addNone"), disabled: true }];
  const groups = new Map();
  for (const tool of missing) {
    if (!groups.has(tool.module)) groups.set(tool.module, []);
    groups.get(tool.module).push({ label: t(tool.title), onClick: () => moveTo(tool.id, side, null) });
  }
  return [...groups].map(([m, items]) => ({ label: t("mod." + m), submenu: items }));
}

// ------------------------------------------------------------------ drop targets (shared by grip drag and floating windows)
/** Dock under a point: inside a dock, or near the window edge on that side (also while an empty dock is opening). */
function dockAt(x, y) {
  for (const side of ["left", "right"]) {
    const r = dockEl(side).getBoundingClientRect();
    if (r.width > 20 && x >= r.left - 4 && x <= r.right + 4 && y >= r.top && y <= r.bottom) return dockEl(side);
  }
  const c = document.getElementById("center").getBoundingClientRect();
  if (y < c.top) return null;
  if (x < c.left + 48) return dockEl("left");
  if (x > c.right - 48) return dockEl("right");
  return null;
}

/** Highlight the dock and place the insertion line; returns {side, beforeId, afterVisible}. */
function showDrop(dock, y, card, line) {
  for (const d of document.querySelectorAll(".dock")) d.classList.toggle("drop-target", d === dock);
  const list = dock.querySelector(".dock-list");
  const cardsIn = [...list.querySelectorAll(":scope > .tool")].filter((c) => c !== card);
  const b = cardsIn.find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; }) || null;
  if (b) list.insertBefore(line, b); else list.appendChild(line);
  const last = cardsIn.length ? cardsIn[cardsIn.length - 1].dataset.tool : null;
  return { side: list.dataset.side, beforeId: b ? b.dataset.tool : null, afterVisible: b ? null : last };
}

function clearDrop(line) {
  for (const d of document.querySelectorAll(".dock")) d.classList.remove("drop-target");
  if (line) line.remove();
}

/** Open both docks (also empty ones) as drop targets; returns a function that restores them. */
function openDocks() {
  const app = document.getElementById("app");
  const prev = [app.dataset.leftDock, app.dataset.rightDock];
  dragging = true;
  app.classList.add("dock-dragging");
  app.dataset.leftDock = "1";
  app.dataset.rightDock = "1";
  return () => { dragging = false; app.classList.remove("dock-dragging"); [app.dataset.leftDock, app.dataset.rightDock] = prev; };
}

// drag by the grip: reorder, move to the other dock, or drop outside the docks to detach
function startDrag(e, id) {
  if (e.button !== 0 || isPinned(space, id)) return;
  e.preventDefault();
  e.stopPropagation();
  const card = cards.get(id);
  const grip = e.currentTarget;
  const app = document.getElementById("app");
  const line = el("div", { class: "tool-drop" });
  const ghost = el("div", { class: "tool-drop-float" });
  let target = null;           // {side, beforeId, afterVisible} or {float: {x, y}}
  card.classList.add("dragging");
  app.classList.add("dock-dragging");
  // both docks open as drop targets, also an empty one (renderSpace sets the real state again at the end)
  const prevDocks = [app.dataset.leftDock, app.dataset.rightDock];
  dragging = true;
  app.dataset.leftDock = "1";
  app.dataset.rightDock = "1";
  try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic events (tests) */ }
  const onMove = (ev) => {
    const dock = dockAt(ev.clientX, ev.clientY);
    if (dock) {
      ghost.remove();
      target = showDrop(dock, ev.clientY, card, line);
    } else {
      clearDrop(line);
      if (!ghost.isConnected) document.body.appendChild(ghost);
      ghost.style.left = `${ev.clientX - 20}px`;
      ghost.style.top = `${ev.clientY - 12}px`;
      ghost.style.width = `${card.offsetWidth || 280}px`;
      target = { float: { x: ev.clientX - 20, y: ev.clientY - 12 } };
    }
  };
  const finish = (commit) => {
    grip.removeEventListener("pointermove", onMove);
    grip.removeEventListener("pointerup", onUp);
    grip.removeEventListener("pointercancel", onCancel);
    document.removeEventListener("keydown", onKey, true);
    card.classList.remove("dragging");
    app.classList.remove("dock-dragging");
    dragging = false;
    clearDrop(line);
    ghost.remove();
    if (!commit || !target) {
      [app.dataset.leftDock, app.dataset.rightDock] = prevDocks;
      return;
    }
    if (target.float) {
      const st = spaceState(space);
      const from = st.left.includes(id) ? "left" : "right";
      st.left = st.left.filter((x) => x !== id);
      st.right = st.right.filter((x) => x !== id);
      const prev = st.floats.find((f) => f.id === id);
      st.floats = st.floats.filter((f) => f.id !== id);
      st.floats.push({ id, from: prev ? prev.from : from, x: Math.round(target.float.x), y: Math.round(target.float.y),
        w: Math.round(Math.max(card.offsetWidth, 280)), h: prev ? prev.h : 0 });
      saveSpace(space, st);
      renderSpace(space);
    } else {
      moveTo(id, target.side, target.beforeId, target.afterVisible);
    }
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
  grip.addEventListener("pointermove", onMove);
  grip.addEventListener("pointerup", onUp);
  grip.addEventListener("pointercancel", onCancel);
  document.addEventListener("keydown", onKey, true);
}

// ------------------------------------------------------------------ public API
export function initTools() {
  if (initialized) return;
  initialized = true;
  buildDock("left");
  buildDock("right");
  bus.on("lang", () => {
    for (const [id, card] of cards) {
      const tool = tools.get(id);
      const title = card.querySelector(".tool-title");
      if (tool && title) title.textContent = t(tool.title);
    }
    buildDock("left");
    buildDock("right");
    if (space) renderSpace(space);
  });
}

/** Compatibility with phase 3–8 code: old tab ids open the matching space (and Develop module). */
export function showTab(id) {
  const map = { library: ["library"], metadata: ["library"], capture: ["capture"], exposure: ["develop", "tone"],
    color: ["develop", "color"], details: ["develop", "effects"], lens: ["develop", "optics"], layers: ["develop", "layers"],
    output: ["develop", "output"] };
  const [sp, mod] = map[id] || [SPACES.includes(id) ? id : null];
  if (!sp) return;
  if (mod) setState(`spaces.${sp}.module`, mod);
  bus.emit("space:request", sp);
}

export function getToolBody(toolId) {
  const card = cards.get(toolId);
  return card ? card.querySelector(".tool-body") : null;
}

export function setToolActions(toolId, nodes) {
  const card = cards.get(toolId);
  if (!card) return;
  const actions = card.querySelector(".tool-actions");
  if (!actions) return;
  actions.replaceChildren(...(Array.isArray(nodes) ? nodes : nodes ? [nodes] : []));
}

export function listTools() {
  return [...tools.values()].map((x) => ({ id: x.id, title: x.title, module: x.module, home: x.home }));
}
