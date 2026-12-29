// BagBridge 3 — work spaces (Library, Develop, Capture) and their layout, phase 9 block 1 (Claude).
// Like BagBridge 2.x: Library = navigation on the left, thumbnail grid in the centre, preview and metadata on the right;
// Develop and Capture = vertical thumbnails on the left, viewer in the centre, tools on the right. Every space keeps
// its own browser position (left | bottom | right | fill | hidden) and panel sizes in "spaces.<space>"; tools.js
// keeps the docks in the same object. Named work spaces save the whole "spaces" object.
import { getState, setState } from "/js/state.js";
import { bus } from "/js/bus.js";
import { registerStrings } from "/js/i18n.js";
import { SPACES, renderSpace } from "/js/tools.js";

registerStrings("it", {
  "space.library": "Libreria", "space.develop": "Sviluppo", "space.capture": "Cattura",
  "ws.browserLeft": "Miniature a sinistra", "ws.browserFill": "Solo griglia (tutto lo spazio)", "ws.swapDocks": "Scambia i pannelli",
});
registerStrings("en", {
  "space.library": "Library", "space.develop": "Develop", "space.capture": "Capture",
  "ws.browserLeft": "Thumbnails on the left", "ws.browserFill": "Grid only (whole area)", "ws.swapDocks": "Swap the panels",
});

const BROWSER_POS = ["left", "bottom", "right", "fill", "hidden"];
const SPACE_DEFAULTS = {
  library: { browser: "fill", leftW: 250, rightW: 300, browserW: 200, browserH: 220 },
  develop: { browser: "left", leftW: 260, rightW: 330, browserW: 180, browserH: 200 },
  capture: { browser: "left", leftW: 260, rightW: 330, browserW: 180, browserH: 200 },
};
const LIMITS = { leftW: [200, 520], rightW: [240, 560], browserW: [120, 0.5], browserH: [100, 0.6] };
const DEFAULT_VIEW = { viewerBg: "grey", toolsHidden: false };

let active = "develop";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function sp(id = active) {
  return { ...SPACE_DEFAULTS[id], ...(getState("spaces." + id, {}) || {}) };
}

function view() {
  return { ...DEFAULT_VIEW, ...(getState("view", {}) || {}) };
}

function limit(key, v) {
  const [mn, mx] = LIMITS[key];
  if (mx >= 1) return clamp(v, mn, mx);
  const r = document.getElementById("center").getBoundingClientRect();
  const total = key === "browserW" ? r.width : r.height;
  return clamp(v, mn, Math.max(mn, Math.floor(total * mx)));
}

/** Apply the active space to the DOM (persist=false while resizing the window). */
function apply() {
  const s = sp();
  const v = view();
  const app = document.getElementById("app");
  const center = document.getElementById("center");
  app.dataset.space = active;
  app.dataset.browser = BROWSER_POS.includes(s.browser) ? s.browser : "left";
  app.dataset.toolsHidden = v.toolsHidden ? "1" : "0";
  app.style.setProperty("--left-w", `${clamp(s.leftW, ...LIMITS.leftW)}px`);
  app.style.setProperty("--right-w", `${clamp(s.rightW, ...LIMITS.rightW)}px`);
  center.style.setProperty("--browser-w", `${limit("browserW", s.browserW)}px`);
  center.style.setProperty("--browser-h", `${limit("browserH", s.browserH)}px`);
  const split = document.getElementById("split-browser");
  const vertical = s.browser === "left" || s.browser === "right";
  split.classList.toggle("v", vertical);
  split.classList.toggle("h", !vertical);
  split.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
  document.getElementById("viewer").dataset.viewerBg = v.viewerBg;
  document.querySelectorAll("#ws-switch .ws-tab").forEach((b) => b.classList.toggle("active", b.dataset.space === active));
  bus.emit("layout", getLayout());
}

// ------------------------------------------------------------------ splitters
function makeSplitter(node, cfg) {
  node.tabIndex = 0;
  node.setAttribute("role", "separator");
  let drag = null, frame = 0, pending = null;
  const set = (v) => cfg.css(v);
  node.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const axis = cfg.axis();
    drag = { id: e.pointerId, start: axis === "x" ? e.clientX : e.clientY, size: cfg.get(), axis };
    node.setPointerCapture(e.pointerId);
    node.classList.add("dragging");
    document.body.classList.add("resizing", axis === "x" ? "resizing-x" : "resizing-y");
  });
  node.addEventListener("pointermove", (e) => {
    if (!drag) return;
    let d = (drag.axis === "x" ? e.clientX : e.clientY) - drag.start;
    if (cfg.invert()) d = -d;
    pending = Math.round(cfg.limit(drag.size + d));      // kept now: the release can come before the next frame
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (pending !== null) set(pending); bus.emit("layout", getLayout()); });
  });
  const end = () => {
    if (!drag) return;
    if (node.hasPointerCapture(drag.id)) node.releasePointerCapture(drag.id);
    drag = null;
    node.classList.remove("dragging");
    document.body.classList.remove("resizing", "resizing-x", "resizing-y");
    if (pending !== null) cfg.save(pending);
    pending = null;
    apply();
  };
  node.addEventListener("pointerup", end);
  node.addEventListener("pointercancel", end);
  node.addEventListener("lostpointercapture", end);
  node.addEventListener("dblclick", (e) => { e.preventDefault(); cfg.save(cfg.reset()); apply(); });
  node.addEventListener("keydown", (e) => {
    const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    cfg.save(cfg.limit(cfg.get() + dir * 16 * (cfg.invert() ? -1 : 1)));
    apply();
  });
}

const save = (key) => (v) => setState(`spaces.${active}.${key}`, Math.round(v));

export function initLayout() {
  const app = document.getElementById("app");
  const center = document.getElementById("center");
  makeSplitter(document.getElementById("split-left"), {
    axis: () => "x", invert: () => false, get: () => sp().leftW, limit: (v) => clamp(v, ...LIMITS.leftW),
    css: (v) => app.style.setProperty("--left-w", `${v}px`), save: save("leftW"), reset: () => SPACE_DEFAULTS[active].leftW,
  });
  makeSplitter(document.getElementById("split-right"), {
    axis: () => "x", invert: () => true, get: () => sp().rightW, limit: (v) => clamp(v, ...LIMITS.rightW),
    css: (v) => app.style.setProperty("--right-w", `${v}px`), save: save("rightW"), reset: () => SPACE_DEFAULTS[active].rightW,
  });
  const horiz = () => ["left", "right"].includes(sp().browser);
  makeSplitter(document.getElementById("split-browser"), {
    axis: () => (horiz() ? "x" : "y"),
    invert: () => sp().browser !== "left",            // left: dragging right widens it; bottom/right: the opposite
    get: () => (horiz() ? sp().browserW : sp().browserH),
    limit: (v) => limit(horiz() ? "browserW" : "browserH", v),
    css: (v) => center.style.setProperty(horiz() ? "--browser-w" : "--browser-h", `${v}px`),
    save: (v) => save(horiz() ? "browserW" : "browserH")(v),
    reset: () => (horiz() ? SPACE_DEFAULTS[active].browserW : SPACE_DEFAULTS[active].browserH),
  });
  let rf = 0;
  window.addEventListener("resize", () => {
    if (rf) cancelAnimationFrame(rf);
    rf = requestAnimationFrame(() => { rf = 0; apply(); });
  });
  bus.on("space:request", (id) => setSpace(id));
  // opening a photo from the Library grid (double click / Enter) continues in Develop, like 2.x
  bus.on("lib:open", () => {
    if (active === "library") setSpace("develop");
    else if (sp().browser === "fill") toggleGrid();
  });

  const startup = getStartupWorkspace();
  if (!getState("spaces", null) && startup && getState("workspaces3", {})[startup]) {
    loadWorkspace(startup);
    return;
  }
  setSpace(getState("spaces.active", "develop"), true);
}

// ------------------------------------------------------------------ spaces
export function setSpace(id, force = false) {
  if (!SPACES.includes(id)) id = "develop";
  if (id === active && !force) return;
  active = id;
  setState("spaces.active", id);
  apply();
  renderSpace(id);
  bus.emit("space", id);
}

export function getSpace() {
  return active;
}

export function getLayout() {
  const s = sp();
  const v = view();
  return { space: active, browser: s.browser, viewerBg: v.viewerBg, toolsHidden: v.toolsHidden,
    leftW: s.leftW, rightW: s.rightW, browserW: s.browserW, browserH: s.browserH };
}

export function setBrowserPosition(pos) {
  if (!BROWSER_POS.includes(pos)) return;
  setState(`spaces.${active}.browser`, pos);
  apply();
}

/**
 * G (phase 9): from the single picture to the thumbnail grid filling the space and back, in every space. The browser
 * position before the grid is remembered per space; double-click / Enter on a thumbnail also goes back (Develop,
 * Capture; in the Library they open Develop as before).
 */
export function toggleGrid() {
  const s = sp();
  if (s.browser !== "fill") {
    setState(`spaces.${active}.gridPrev`, s.browser);
    setBrowserPosition("fill");
  } else {
    const prev = getState(`spaces.${active}.gridPrev`, null);
    setBrowserPosition(prev && prev !== "fill" ? prev : active === "library" ? "bottom" : "left");
  }
  bus.emit("browser:gridToggled", sp().browser === "fill");
}

export function toggleTools() {
  setState("view.toolsHidden", !view().toolsHidden);
  apply();
}

/** Swap the left and right docks of the active space. */
export function swapDocks() {
  const s = getState("spaces." + active, {}) || {};
  setState(`spaces.${active}.left`, s.right || []);
  setState(`spaces.${active}.right`, s.left || []);
  renderSpace(active);
}

export function setViewerBg(name) {
  setState("view.viewerBg", name);
  apply();
}

/** Kept for older callers: applies a {browser, viewerBg} object to the active space. */
export function applyLayout(obj) {
  if (obj && obj.browser) setState(`spaces.${active}.browser`, obj.browser);
  if (obj && obj.viewerBg) setState("view.viewerBg", obj.viewerBg);
  apply();
}

// ------------------------------------------------------------------ named work spaces
function validateName(name) {
  if (typeof name !== "string") throw new Error("invalid name");
  const n = name.trim();
  if (n.length < 1 || n.length > 40) throw new Error("invalid name");
  return n;
}

export function saveWorkspace(name) {
  const n = validateName(name);
  const all = getState("workspaces3", {}) || {};
  all[n] = { spaces: getState("spaces", {}), view: view() };
  setState("workspaces3", all);
}

export function loadWorkspace(name) {
  const n = validateName(name);
  const ws = (getState("workspaces3", {}) || {})[n];
  if (!ws) throw new Error("workspace not found");
  setState("spaces", ws.spaces || {});
  setState("view", ws.view || DEFAULT_VIEW);
  setSpace(getState("spaces.active", "develop"), true);
}

export function deleteWorkspace(name) {
  const n = validateName(name);
  const all = getState("workspaces3", {}) || {};
  delete all[n];
  setState("workspaces3", all);
  if (getStartupWorkspace() === n) setStartupWorkspace(null);
}

export function listWorkspaces() {
  return Object.keys(getState("workspaces3", {}) || {}).sort();
}

/** Back to the 2.x-like default arrangement (keeps the active space). */
export function resetWorkspace() {
  setState("spaces", { active });
  setState("view", { ...DEFAULT_VIEW, viewerBg: view().viewerBg });
  setSpace(active, true);
}

export function setStartupWorkspace(name) {
  if (name === null) { setState("startupWorkspace3", null); return; }
  const n = validateName(name);
  if (!(getState("workspaces3", {}) || {})[n]) throw new Error("workspace not found");
  setState("startupWorkspace3", n);
}

export function getStartupWorkspace() {
  return getState("startupWorkspace3", null);
}

/** Kept for older callers (phase 3 shortcut): now swaps the two docks. */
export function setToolsSide() {
  swapDocks();
}
