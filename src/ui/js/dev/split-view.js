// BagBridge 3 — split before / after in the Develop viewer (phase 9, Claude): a vertical line with "Before" on the
// left and "After" on the right, dragged with the mouse; the engine renders both halves (session.setSplit).
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el } from "/js/ui-kit.js";
import { getState, setState } from "/js/state.js";
import * as dev from "/js/dev/session.js";
import { viewerRoot } from "/js/lib/viewer.js";

registerStrings("it", { "split.before": "Prima", "split.after": "Dopo", "tb.split": "Prima / dopo diviso (Maiusc+Y)" });
registerStrings("en", { "split.before": "Before", "split.after": "After", "tb.split": "Split before / after (Shift+Y)" });

let box = null, line = null;

function place() {
  const x = dev.getSplit();
  if (!box || x == null) return;
  line.style.left = `${(x * 100).toFixed(3)}%`;
}

function show(on) {
  const root = viewerRoot();
  if (on && !box && root) {
    line = el("div", { class: "split-line" }, el("div", { class: "split-handle" }, "⟷"),
      el("span", { class: "split-label before" }, t("split.before")), el("span", { class: "split-label after" }, t("split.after")));
    box = el("div", { class: "split-layer" }, line);
    line.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      try { line.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      const move = (ev) => {
        const b = root.getBoundingClientRect();
        dev.setSplit((ev.clientX - b.left) / b.width);
      };
      const up = () => { line.removeEventListener("pointermove", move); line.removeEventListener("pointerup", up); setState("dev.splitX", dev.getSplit()); };
      line.addEventListener("pointermove", move);
      line.addEventListener("pointerup", up);
    });
    root.appendChild(box);
  } else if (!on && box) {
    box.remove();
    box = line = null;
  }
  place();
}

/** Turn the split view on / off (the full Before view is turned off by it). */
export function toggleSplit(on = dev.getSplit() == null) {
  if (on && !dev.current()) return;
  if (on) bus.emit("view:beforeAfterOff");
  dev.setSplit(on ? (getState("dev.splitX", 0.5) ?? 0.5) : null);
}

export function initSplitView() {
  bus.on("dev:split", (x) => show(x != null));
  bus.on("dev:loaded", (c) => { if (!c && dev.getSplit() != null) dev.setSplit(null); else place(); });
  bus.on("space", (sp) => { if (sp !== "develop" && dev.getSplit() != null) dev.setSplit(null); });
  // the full Before view and the split are exclusive
  bus.on("view:beforeAfter", (v) => { if (v && dev.getSplit() != null) dev.setSplit(null); });
}
