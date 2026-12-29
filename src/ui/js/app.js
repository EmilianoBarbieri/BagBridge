// BagBridge 3 — UI bootstrap (Qwen draft, rewritten in review; see _dev/REVIEW_LOG.md)
import { toggleSplit } from "/js/dev/split-view.js";
import { focusButton } from "/js/dev/focus-mask.js";
import { api, startHeartbeat, installGlobalErrorHandlers } from "/js/api.js";
import { bus } from "/js/bus.js";
import { loadState, getState, setState, flushState } from "/js/state.js";
import { t, initLang, getLang, setLang, applyI18n, registerStrings } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, iconButton, openMenu, dialog, toast, segmented, svgNode } from "/js/ui-kit.js";
import {
  initLayout, setBrowserPosition, toggleGrid, toggleTools, swapDocks, setViewerBg, getLayout, setSpace, getSpace,
  saveWorkspace, loadWorkspace, deleteWorkspace, listWorkspaces, resetWorkspace,
  setStartupWorkspace, getStartupWorkspace,
} from "/js/layout.js";
import { initTools, SPACES, MODULES, setModule } from "/js/tools.js";
import { registerShortcut, listShortcuts } from "/js/shortcuts.js";
import { initLibrary } from "/js/lib/index.js";

registerStrings("it", {
  "tb.cycleBrowser": "Cambia posizione del browser", "tb.swapTools": "Sposta gli strumenti sull'altro lato",
  "tb.grid": "Griglia ⇄ foto singola", "tb.showSpace": "Spazio di lavoro {n}", "tb.showModule": "Modulo di Sviluppo {n}", "tb.browserPos": "Posizione del browser",
  "settings.platform": "Sistema", "settings.dataDir": "Cartella dati", "ws.none": "Nessuna",
  "donate.title": "Sostieni BagBridge", "donate.btn": "♥ Sostieni BagBridge con una donazione",
  "donate.text": "BagBridge è gratuito e open source. Se ti è utile, puoi sostenerne lo sviluppo con una donazione su PayPal (importo libero).",
  "donate.opened": "Pagina delle donazioni aperta nel browser. Grazie!",
  "ws.saved": "Area di lavoro salvata", "ws.deleted": "Area di lavoro eliminata", "ws.invalid": "Nome non valido (1–40 caratteri)",
});
registerStrings("en", {
  "tb.cycleBrowser": "Change browser position", "tb.swapTools": "Move tools to the other side",
  "tb.grid": "Grid ⇄ single photo", "tb.showSpace": "Work space {n}", "tb.showModule": "Develop module {n}", "tb.browserPos": "Browser position",
  "settings.platform": "System", "settings.dataDir": "Data folder", "ws.none": "None",
  "donate.title": "Support BagBridge", "donate.btn": "♥ Support BagBridge with a donation",
  "donate.text": "BagBridge is free and open source. If you find it useful, you can support its development with a PayPal donation (any amount).",
  "donate.opened": "Donation page opened in your browser. Thank you!",
  "ws.saved": "Workspace saved", "ws.deleted": "Workspace deleted", "ws.invalid": "Invalid name (1–40 characters)",
});

const SPACE_ICONS = { library: "grid", develop: "aperture", capture: "camera" };
const CURSOR_TOOLS = [["pan", "v"], ["zoom", "z"], ["crop", "c"], ["straighten", "r"], ["picker", "w"], ["brush", "b"]];
const VIEWER_BGS = ["black", "dark", "grey", "mid", "light", "white"];
const BROWSER_ICON = { left: "filmstrip", bottom: "browser-bottom", right: "browser-right", fill: "grid", hidden: "image" };

let info = null;
const cursorButtons = new Map();
let beforeAfterBtn = null;
let browserBtn = null;

function sep() {
  return el("div", { class: "tb-sep" });
}

function setCursorTool(name) {
  setState("cursorTool", name);
  for (const [n, b] of cursorButtons) b.classList.toggle("active", n === name);
  bus.emit("cursor", name);
}

/** Order of the work space tabs (phase 9: reorderable by dragging), always containing every space once. */
function spaceOrder() {
  const saved = (getState("spaceOrder", []) || []).filter((x) => SPACES.includes(x));
  return [...new Set([...saved, ...SPACES])];
}

/** Drag a work space tab horizontally to reorder; a plain click still switches the space. */
function dragTab(b, bar) {
  b.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    let moving = false;
    const move = (ev) => {
      if (!moving && Math.abs(ev.clientX - x0) < 5) return;
      if (!moving) { moving = true; b.classList.add("dragging"); try { b.setPointerCapture(e.pointerId); } catch { /* synthetic */ } }
      const others = [...bar.querySelectorAll(".ws-tab")].filter((x) => x !== b);
      const before = others.find((x) => { const r = x.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2; }) || null;
      bar.insertBefore(b, before);
    };
    const up = () => {
      b.removeEventListener("pointermove", move);
      b.removeEventListener("pointerup", up);
      if (!moving) return;
      b.classList.remove("dragging");
      b.dataset.dragged = "1";
      setTimeout(() => { b.dataset.dragged = "0"; }, 0);
      setState("spaceOrder", [...bar.querySelectorAll(".ws-tab")].map((x) => x.dataset.space));
    };
    b.addEventListener("pointermove", move);
    b.addEventListener("pointerup", up);
  });
}

function buildToolbar() {
  const left = document.getElementById("tb-left");
  const center = document.getElementById("tb-center");
  const right = document.getElementById("tb-right");
  left.replaceChildren();
  center.replaceChildren();
  right.replaceChildren();
  cursorButtons.clear();

  const sw = el("div", { id: "ws-switch", role: "tablist" });
  for (const id of spaceOrder()) {
    const b = el("button", { type: "button", class: "ws-tab" + (id === getSpace() ? " active" : ""), role: "tab", "data-space": id },
      icon(SPACE_ICONS[id] || "dot", 15), el("span", null, t("space." + id)));
    b.addEventListener("click", () => { if (b.dataset.dragged === "1") { b.dataset.dragged = "0"; return; } setSpace(id); });
    dragTab(b, sw);
    sw.appendChild(b);
  }
  left.append(sw, sep(), iconButton({ icon: "sidebar", title: t("tb.toggleTools"), onClick: () => toggleTools() }), sep());
  const current = getState("cursorTool", "pan");
  for (const [name] of CURSOR_TOOLS) {
    const b = iconButton({ icon: name, title: t("tb." + name), onClick: () => setCursorTool(name) });
    b.classList.toggle("active", name === current);
    cursorButtons.set(name, b);
    left.append(b);
  }

  beforeAfterBtn = iconButton({ icon: "before-after", title: t("tb.beforeAfter"), toggle: true, onClick: (v) => bus.emit("view:beforeAfter", v) });
  const splitBtn = iconButton({ icon: "split", title: t("tb.split"), toggle: true, onClick: (v) => toggleSplit(v) });
  bus.on("dev:split", (x) => splitBtn.setAttribute("aria-pressed", x != null ? "true" : "false"));
  // the split view turns the full Before view off
  bus.on("view:beforeAfterOff", () => { if (beforeAfterBtn.getAttribute("aria-pressed") === "true") beforeAfterBtn.click(); });
  center.append(
    iconButton({ icon: "undo", title: t("tb.undo"), onClick: () => bus.emit("undo") }),
    iconButton({ icon: "redo", title: t("tb.redo"), onClick: () => bus.emit("redo") }),
    sep(),
    beforeAfterBtn,
    splitBtn,
    iconButton({ icon: "clipping", title: t("tb.clipping"), toggle: true, onClick: (v) => bus.emit("view:clipping", v) }),
    focusButton(),
  );

  browserBtn = iconButton({ icon: BROWSER_ICON[getLayout().browser] || "filmstrip", title: t("tb.browserPos"),
    onClick: (e) => openMenu(e.currentTarget, browserItems()) });
  right.append(
    browserBtn,
    iconButton({ id: "btn-workspace", icon: "workspace", title: t("tb.workspace"), onClick: (e) => openMenu(e.currentTarget, workspaceItems()) }),
    iconButton({ id: "btn-donate", icon: "heart", title: t("donate.title"), onClick: () => donate() }),
    iconButton({ id: "btn-settings", icon: "settings", title: t("tb.settings"), onClick: () => openSettings() }),
  );
}

function browserItems() {
  const pos = getLayout().browser;
  return [
    { label: t("ws.browserLeft"), checked: pos === "left", onClick: () => setBrowserPosition("left") },
    { label: t("ws.browserBottom"), checked: pos === "bottom", onClick: () => setBrowserPosition("bottom") },
    { label: t("ws.browserRight"), checked: pos === "right", onClick: () => setBrowserPosition("right") },
    { label: t("ws.browserFill"), checked: pos === "fill", onClick: () => setBrowserPosition("fill") },
    { label: t("ws.browserHidden"), checked: pos === "hidden", onClick: () => setBrowserPosition("hidden") },
  ];
}

function workspaceItems() {
  const names = listWorkspaces();
  const startup = getStartupWorkspace();
  const layout = getLayout();
  const items = names.map((n) => ({ label: n, onClick: () => loadWorkspace(n) }));
  if (items.length) items.push("-");
  items.push({ label: t("ws.save"), onClick: saveWorkspaceDialog });
  if (names.length) {
    items.push({ label: t("ws.startup"), submenu: [
      { label: t("ws.none"), checked: !startup, onClick: () => setStartupWorkspace(null) },
      ...names.map((n) => ({ label: n, checked: n === startup, onClick: () => setStartupWorkspace(n) })),
    ] });
    items.push({ label: t("ws.delete"), submenu: names.map((n) => ({
      label: n, onClick: () => { deleteWorkspace(n); toast(t("ws.deleted"), "success"); },
    })) });
  }
  items.push("-", ...browserItems(), "-",
    { label: t("ws.swapDocks"), onClick: () => swapDocks() },
    { label: t("ws.viewerBg"), submenu: VIEWER_BGS.map((bg) => ({
      label: t("bg." + bg), checked: layout.viewerBg === bg, onClick: () => setViewerBg(bg),
    })) },
    "-",
    { label: t("ws.reset"), onClick: () => resetWorkspace() });
  return items;
}

function saveWorkspaceDialog() {
  const input = el("input", { class: "input", type: "text", maxlength: "40", style: { width: "100%" } });
  dialog({
    title: t("ws.save"),
    body: el("div", { style: { display: "grid", gap: "6px" } }, el("label", { class: "hint" }, t("ws.name")), input),
    width: 380,
    buttons: [
      { label: t("common.cancel") },
      { label: t("common.save"), primary: true, onClick: () => {
        try {
          saveWorkspace(input.value);
        } catch (e) {
          toast(t("ws.invalid"), "warning");
          return false;
        }
        toast(t("ws.saved"), "success");
        return true;
      } },
    ],
  });
}

function settingsRow(label, control) {
  return el("div", { class: "settings-row" }, el("span", { class: "settings-label" }, label), control);
}

/** Opens the PayPal donation page in the system browser (the URL is fixed in the server). */
function donate() {
  api("/api/donate", {}).then(() => toast(t("donate.opened"), "success")).catch((e) => toast(e.message, "error"));
}

function openSettings() {
  const langSeg = segmented({
    items: [{ value: "it", label: "Italiano" }, { value: "en", label: "English" }],
    value: getLang(),
    onChange: (v) => setLang(v),
  });
  const themeSeg = segmented({
    items: [{ value: "dark", label: t("settings.dark") }, { value: "light", label: t("settings.light") }],
    value: document.documentElement.dataset.theme || "dark",
    onChange: (v) => {
      document.documentElement.dataset.theme = v;
      api("/api/prefs", { updates: { theme: v } }).catch((e) => toast(e.message, "error"));
    },
  });
  const rows = listShortcuts().map((s) => el("tr", null, el("td", { class: "mono sc-key" }, s.label), el("td", { class: "muted" }, s.description)));
  const body = el("div", { class: "settings" },
    settingsRow(t("settings.language"), langSeg.el),
    settingsRow(t("settings.theme"), themeSeg.el),
    el("h4", { class: "settings-h" }, t("settings.shortcuts")),
    el("div", { class: "sc-table-wrap" }, el("table", { class: "sc-table" }, el("tbody", null, rows))),
    el("h4", { class: "settings-h" }, t("settings.about")),
    el("div", { class: "about" },
      el("div", { class: "about-name" }, `${info.app} · ${t("settings.version", { v: info.version })}`),
      el("div", { class: "muted" }, `${t("settings.platform")}: ${info.platform} ${info.arch} · Python ${info.python}`),
      el("div", { class: "muted" }, `${t("settings.dataDir")}: `, el("span", { class: "mono selectable" }, info.dataDir))),
    el("h4", { class: "settings-h" }, t("donate.title")),
    el("div", { class: "about donate" },
      el("div", { class: "muted" }, t("donate.text")),
      el("button", { class: "btn primary donate-btn", type: "button", onclick: () => donate() }, t("donate.btn"))),
  );
  dialog({ title: t("settings.title"), body, width: 520 });
}

function registerShortcuts() {
  registerShortcut("mod+z", () => bus.emit("undo"), { description: t("tb.undo") });
  registerShortcut("shift+mod+z", () => bus.emit("redo"), { description: t("tb.redo") });
  registerShortcut("mod+comma", () => openSettings(), { description: t("tb.settings") });
  registerShortcut("tab", () => toggleTools(), { description: t("tb.toggleTools") });
  registerShortcut("alt+mod+b", () => {
    const order = ["left", "bottom", "right", "fill", "hidden"];
    setBrowserPosition(order[(order.indexOf(getLayout().browser) + 1) % order.length]);
  }, { description: t("tb.cycleBrowser") });
  registerShortcut("alt+mod+t", () => swapDocks(), { description: t("ws.swapDocks") });
  registerShortcut("g", () => toggleGrid(), { description: t("tb.grid") });
  for (const [name, key] of CURSOR_TOOLS) {
    registerShortcut(key, () => setCursorTool(name), { description: t("tb." + name) });
  }
  registerShortcut("y", () => beforeAfterBtn && beforeAfterBtn.click(), { description: t("tb.beforeAfter") });
  registerShortcut("shift+y", () => toggleSplit(), { description: t("tb.split") });
  SPACES.forEach((_id, i) => {
    // follows the order of the tabs (reorderable)
    registerShortcut(`alt+mod+${i + 1}`, () => setSpace(spaceOrder()[i]), { description: t("tb.showSpace", { n: i + 1 }) });
  });
  MODULES.forEach((m, i) => {
    registerShortcut(`alt+${i + 1}`, () => { if (getSpace() !== "develop") setSpace("develop"); setModule(m); },
      { description: t("tb.showModule", { n: i + 1 }) + " — " + t("mod." + m) });
  });
}

function setupEmptyStates() {
  const ico = document.querySelector("#viewer .empty-icon");
  if (ico) ico.innerHTML = icon("image", 40);
  const vt = document.getElementById("viewer-toolbar");
  vt.replaceChildren(el("span", { "data-i18n": "viewer.title" }, t("viewer.title")));
  const browser = document.getElementById("browser");
  browser.replaceChildren(el("div", { class: "hint", "data-i18n": "browser.empty" }, t("browser.empty")));
}

function fatal(message) {
  document.body.replaceChildren(el("div", { class: "fatal" }, el("div", { class: "fatal-title" }, message)));
}

/** Mac window: a press on an empty part of the toolbar moves the window, a double click zooms it (native shell, 2026-12-29). */
const NO_DRAG = "button, input, select, textarea, a, label, [role=button], [contenteditable], .ws-tab, .bb-seg, .icon-btn";
function installWindowDrag() {
  const post = (cmd) => { try { window.webkit.messageHandlers.bbcWindow.postMessage(cmd); } catch { /* not in the native shell */ } };
  const bar = document.getElementById("toolbar");
  if (!bar) return;
  bar.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest(NO_DRAG)) return;
    post(e.detail === 2 ? "zoom" : "drag");
  });
}

let booted = false;
async function boot() {
  if (booted) return;
  booted = true;
  installGlobalErrorHandlers();
  if (new URLSearchParams(location.search).get("shell") === "mac") { document.body.classList.add("shell-mac"); installWindowDrag(); }
  try {
    info = await api("/api/info");
  } catch (e) {
    fatal(t("err.network"));
    return;
  }
  initLang(info.prefs.language);
  document.documentElement.dataset.theme = info.prefs.theme === "light" ? "light" : "dark";
  await loadState();

  initTools();
  initLayout();
  buildToolbar();
  setupEmptyStates();
  registerShortcuts();
  bus.on("cursor:set", (name) => setCursorTool(name));
  applyI18n();

  bus.on("lang", () => { buildToolbar(); applyI18n(); });
  bus.on("layout", (l) => {
    if (browserBtn) browserBtn.replaceChildren(svgNode(icon(BROWSER_ICON[l.browser] || "browser-bottom")));
  });
  startHeartbeat();
  window.addEventListener("pagehide", flushState);

  window.BBC = {
    version: info.version,
    openSettings,
    undo: () => bus.emit("undo"),
    redo: () => bus.emit("redo"),
    tether: { capture: () => bus.emit("tether:capture"), toggleLiveView: () => bus.emit("tether:liveview") },
  };
  bus.emit("app:ready", info);
  initLibrary(info);   // phase 4; never throws, opens the last folder in the background
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
else boot();
