// BagBridge 3 — History tool (phase 9, restored from 2.x): every committed change of the photo being developed, newest
// first, named after what changed ("Exposure +1.00", "Retouch", "Layers"…); a click goes back to that state, later
// states stay available until a new change is made (like undo / redo). Written by Claude.
import { bus } from "/js/bus.js";
import { t, registerStrings, getLang } from "/js/i18n.js";
import { el } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import * as dev from "/js/dev/session.js";
import { body } from "/js/dev/tools.js";

const NAMES = {
  it: {
    open: "Apertura", multi: "{a} e altre {n}", exposure: "Esposizione", contrast: "Contrasto", brightness: "Luminosità",
    saturation: "Saturazione", vibrance: "Vividezza", hdrHighlights: "Alte luci", hdrShadows: "Ombre", whites: "Bianchi",
    blacks: "Neri", wb: "Bilanciamento del bianco", clarity: "Chiarezza", structure: "Struttura", curve: "Curva",
    colorEditor: "Editor colore", colorEditorSel: "Selezione colore", colorBalance: "Bilanciamento colore", bw: "Bianco e nero",
    filmSim: "Pellicola", lut: "LUT", grain: "Grana", vignettePro: "Vignettatura", sharpen: "Nitidezza", denoise: "Riduzione rumore",
    lens: "Correzione obiettivo", geometry: "Prospettiva", crop: "Ritaglio", layers: "Livelli", retouch: "Ritocco",
    skinTone: "Incarnato", cameraProfile: "Profilo", reset: "Ripristino",
  },
  en: {
    open: "Opened", multi: "{a} and {n} more", exposure: "Exposure", contrast: "Contrast", brightness: "Brightness",
    saturation: "Saturation", vibrance: "Vibrance", hdrHighlights: "Highlights", hdrShadows: "Shadows", whites: "Whites",
    blacks: "Blacks", wb: "White balance", clarity: "Clarity", structure: "Structure", curve: "Curve",
    colorEditor: "Colour editor", colorEditorSel: "Colour selection", colorBalance: "Colour balance", bw: "Black & white",
    filmSim: "Film", lut: "LUT", grain: "Grain", vignettePro: "Vignette", sharpen: "Sharpening", denoise: "Noise reduction",
    lens: "Lens correction", geometry: "Perspective", crop: "Crop", layers: "Layers", retouch: "Retouch",
    skinTone: "Skin tone", cameraProfile: "Profile", reset: "Reset",
  },
};
registerStrings("it", { "dev.history": "Cronologia", "hist.count": "{n} passi · clic per tornare a un passo", "hist.empty": "Nessuna modifica" });
registerStrings("en", { "dev.history": "History", "hist.count": "{n} steps · click to go back to a step", "hist.empty": "No changes" });

const GROUP = { wbMode: "wb", wbKelvin: "wb", wbTintC: "wb", wbTemp: "wb", wbTint: "wb", rgbCurve: "curve", lumaCurve: "curve",
  rCurve: "curve", gCurve: "curve", bCurve: "curve" };

function lang() { return getLang() === "en" ? "en" : "it"; }
function nameOf(k) { const n = NAMES[lang()]; return n[GROUP[k] || k] || k; }

/** Label of the step from state a to state b (parsed objects). */
export function stepLabel(a, b) {
  const n = NAMES[lang()];
  if (!a) return n.open;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  if (!keys.length) return n.reset;
  const groups = [...new Set(keys.map((k) => GROUP[k] || k))];
  if (groups.length === 1 && keys.length === 1 && typeof b[keys[0]] === "number") {
    const v = b[keys[0]], fmt = keys[0] === "exposure" ? v.toFixed(2) : String(Math.round(v * 100) / 100);
    return `${nameOf(keys[0])} ${v > 0 ? "+" : ""}${fmt.replace(".", lang() === "it" ? "," : ".")}`;
  }
  if (groups.length === 1) return nameOf(keys[0]);
  return n.multi.replace("{a}", nameOf(keys[0])).replace("{n}", String(groups.length - 1));
}

function historyTool(container) {
  const list = el("div", { class: "hist-list" });
  const info = el("div", { class: "dev-note muted" });
  let labels = [];                 // cached labels for the current list of states
  let cacheFor = null;
  function refresh() {
    const { list: states, hi } = dev.historyInfo();
    if (cacheFor !== states || labels.length !== states.length) {
      // states only grow at the end or are cut after hi: reuse the labels that still match
      const parsed = [];
      labels = states.map((s, i) => {
        parsed[i] = JSON.parse(s);
        return stepLabel(i ? parsed[i - 1] : null, parsed[i]);
      });
      cacheFor = states;
    }
    const rows = labels.map((lab, i) => {
      const r = el("button", { class: "hist-row" + (i === hi ? " current" : i > hi ? " future" : ""), onclick: () => dev.goTo(i) },
        el("span", { class: "hist-n" }, String(i)), el("span", { class: "hist-label" }, lab));
      return r;
    }).reverse();
    list.replaceChildren(...rows);
    info.textContent = states.length > 1 ? t("hist.count", { n: states.length - 1 }) : t("hist.empty");
  }
  let raf = 0;
  const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; refresh(); }); };
  bus.on("dev:history", later);
  bus.on("dev:loaded", later);
  body(container, (b) => b.append(info, list));
  later();
}

export function registerHistoryTools() {
  registerTool({ id: "dev.history", tab: "layers", title: "dev.history", order: 40, render: historyTool });
}
