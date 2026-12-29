// BagBridge 3 — Library preview (pinned on top of the Library's right panel, like BagBridge 2.x). Phase 9, Claude.
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import { getState, setState } from "/js/state.js";
import { getPrimary, getItem, getSelection, getExif } from "/js/lib/store.js";
import { thumbUrl } from "/js/lib/thumbs.js";

registerStrings("it", { "lib.previewResize": "Trascina per cambiare l'altezza (doppio clic: automatica)", "lib.preview": "Anteprima", "lib.previewNone": "Seleziona una foto nella griglia", "lib.previewMany": "{n} elementi selezionati" });
registerStrings("en", { "lib.previewResize": "Drag to change the height (double click: automatic)", "lib.preview": "Preview", "lib.previewNone": "Select a photo in the grid", "lib.previewMany": "{n} items selected" });

export function registerPreviewTool() {
  registerTool({ id: "lib.preview", space: "library", dock: "right", module: "library", title: "lib.preview", order: 1,
    render(c) {
      const img = el("img", { class: "lib-pv-img", alt: "", draggable: "false" });
      const empty = el("div", { class: "lib-pv-empty muted" });
      const cap = el("div", { class: "lib-pv-cap muted" });
      // resizable (phase 9): drag the bottom edge; double click = automatic height (3:2)
      const box = el("div", { class: "lib-pv-box" }, img, empty);
      const grip = el("div", { class: "lib-pv-resize", title: t("lib.previewResize") });
      const applyH = (h) => { if (h) { box.style.aspectRatio = "auto"; box.style.height = `${h}px`; } else { box.style.aspectRatio = ""; box.style.height = ""; } };
      applyH(getState("lib.previewH", 0));
      grip.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const y0 = e.clientY, h0 = box.getBoundingClientRect().height;
        try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
        const move = (ev) => applyH(Math.round(Math.max(100, Math.min(window.innerHeight * 0.8, h0 + ev.clientY - y0))));
        const up = () => {
          grip.removeEventListener("pointermove", move);
          grip.removeEventListener("pointerup", up);
          setState("lib.previewH", Math.round(box.getBoundingClientRect().height));
        };
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", up);
      });
      grip.addEventListener("dblclick", () => { applyH(0); setState("lib.previewH", 0); });
      c.append(box, grip, cap);
      let shown = "";
      const update = () => {
        const p = getPrimary();
        const item = p ? getItem(p) : null;
        const n = getSelection().length;
        if (!item || item.isDir) {
          img.hidden = true;
          shown = "";
          empty.hidden = false;
          empty.textContent = n > 1 ? t("lib.previewMany", { n }) : t("lib.previewNone");
          cap.textContent = "";
          return;
        }
        const url = thumbUrl(item, 1024);
        if (url !== shown) { img.src = url; shown = url; }
        img.hidden = false;
        empty.hidden = true;
        const x = getExif(item.path) || {};
        cap.textContent = [item.name, x.camera || x.model, n > 1 ? t("lib.previewMany", { n }) : ""].filter(Boolean).join(" · ");
      };
      bus.on("lib:selection", update);
      bus.on("lib:items", update);
      bus.on("lang", update);
      update();
    } });
}
