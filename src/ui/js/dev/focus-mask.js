// BagBridge 3 — focus mask (the 2.x "Focus Mask", F, as in Capture One). Written by Claude, 2026-12-29.
// Paints the sharpest areas of the photo in a colour, on the screen only (never in exports or thumbnails). The
// sharpness is measured by the engine on the 2560 px preview source (engine.js FS_FOCUS), so the mask does not change
// with the zoom. Threshold and colour are kept between sessions.
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, iconButton, slider, select } from "/js/ui-kit.js";
import { getState, setState } from "/js/state.js";
import { registerShortcut } from "/js/shortcuts.js";
import * as dev from "/js/dev/session.js";
import { viewerRoot } from "/js/lib/viewer.js";

registerStrings("it", {
  "fm.title": "Maschera di messa a fuoco (F)", "fm.thr": "Soglia", "fm.color": "Colore",
  "fm.c.green": "Verde", "fm.c.red": "Rosso", "fm.c.yellow": "Giallo", "fm.c.blue": "Blu", "fm.c.white": "Bianco",
  "fm.hint": "Le zone colorate sono le più nitide. Alza la soglia per vedere solo il punto di fuoco.",
});
registerStrings("en", {
  "fm.title": "Focus mask (F)", "fm.thr": "Threshold", "fm.color": "Colour",
  "fm.c.green": "Green", "fm.c.red": "Red", "fm.c.yellow": "Yellow", "fm.c.blue": "Blue", "fm.c.white": "White",
  "fm.hint": "Coloured areas are the sharpest. Raise the threshold to see only the point of focus.",
});

const COLORS = { green: [0.13, 0.88, 0.37], red: [1, 0.22, 0.22], yellow: [1, 0.86, 0.12], blue: [0.25, 0.6, 1], white: [1, 1, 1] };
let on = false;
let btn = null;
let panel = null;

const cfg = () => ({ thr: Number(getState("view.focusThr", 48)) || 48, color: getState("view.focusColor", "green") });

function push() {
  const c = cfg();
  dev.setFocus({ on, thr: Math.max(0.02, Math.min(0.98, c.thr / 100)), color: COLORS[c.color] || COLORS.green });
  bus.emit("view:focus", on);          // live view (cap/liveview.js) redraws with the new threshold / colour
}

function buildPanel() {
  const c = cfg();
  const thr = slider({ label: t("fm.thr"), min: 0, max: 100, step: 1, value: c.thr, defaultValue: 48,
    onInput: (v) => { setState("view.focusThr", v); push(); }, onChange: (v) => { setState("view.focusThr", v); push(); } });
  const col = select({ items: Object.keys(COLORS).map((k) => ({ value: k, label: t("fm.c." + k) })), value: c.color,
    onChange: (v) => { setState("view.focusColor", v); push(); } });
  const p = el("div", { class: "focus-panel", title: t("fm.hint") },
    el("span", { class: "focus-panel-title" }, t("fm.title")), thr.el, el("label", { class: "focus-panel-col" }, t("fm.color"), col.el || col));
  p.addEventListener("pointerdown", (e) => e.stopPropagation());
  p.addEventListener("wheel", (e) => e.stopPropagation());
  return p;
}

function showPanel() {
  if (panel) { panel.remove(); panel = null; }
  if (!on) return;
  const canvas = dev.available() ? dev.getCanvas() : null;
  const host = viewerRoot() || (canvas && (canvas.closest(".lib-viewer") || canvas.parentElement));
  if (!host) return;
  panel = buildPanel();
  host.appendChild(panel);
}

export function setFocusMask(v) {
  on = !!v;
  if (btn) btn.setAttribute("aria-pressed", String(on));
  push();
  showPanel();
}
/** Threshold (0..100) and colour [r, g, b] 0..1, for the live view (cap/liveview.js). */
export function focusSettings() { const c = cfg(); return { thr: c.thr, color: COLORS[c.color] || COLORS.green }; }
export const focusMaskOn = () => on;

/** Toolbar button (app.js). */
export function focusButton() {
  btn = iconButton({ icon: "focus", title: t("fm.title"), toggle: true, onClick: (v) => setFocusMask(v) });
  return btn;
}

registerShortcut("f", () => setFocusMask(!on), { description: t("fm.title") });
// the viewer canvas moves between spaces / photos: keep the panel on it
bus.on("dev:loaded", () => { if (on) { push(); if (!panel || !panel.isConnected) showPanel(); } });
bus.on("space", () => { if (on) setTimeout(showPanel, 0); });
bus.on("lang", () => { if (btn) btn.setAttribute("aria-label", t("fm.title")); if (on) showPanel(); });
