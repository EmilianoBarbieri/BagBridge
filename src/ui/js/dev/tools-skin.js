// BagBridge 3 — Skin Tone tool (phase 9, restored from 2.x, Capture One style). Settings in the 2.x `skinTone` group:
// reference colour (HSL 0..1), hue range and feather, uniformity (pull hue / saturation / lightness of the skin
// towards the reference: evens out blotches), amount (shift hue / saturation / lightness) and skin smoothing.
// "Skin only" shows the selection in colour and the rest in grey (view only). Written by Claude.
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, slider, toggle } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import * as dev from "/js/dev/session.js";
import { body, track, resetAction } from "/js/dev/tools.js";
import { SKIN_DEF } from "/js/dev/engine.js";
import { pick } from "/js/dev/picker.js";

registerStrings("it", {
  "dev.skin": "Incarnato", "skin.enabled": "Attivo", "skin.pick": "Campiona pelle", "skin.pickPrompt": "Clic su una zona di pelle uniforme e ben esposta (Esc annulla)",
  "skin.view": "Solo pelle", "skin.viewHint": "Mostra a colori solo la pelle selezionata, il resto in grigio",
  "skin.ref": "Riferimento", "skin.manual": "Clic per scegliere il colore di riferimento a mano",
  "skin.range": "Ampiezza", "skin.feather": "Sfumatura", "skin.uniformity": "Uniformità (uniforma le macchie)",
  "skin.unifHue": "Tonalità", "skin.unifSat": "Saturazione", "skin.unifLuma": "Luminosità",
  "skin.amount": "Quantità", "skin.amtHue": "Tonalità", "skin.amtSat": "Saturazione", "skin.amtLuma": "Luminosità",
  "skin.smooth": "Leviga pelle",
});
registerStrings("en", {
  "dev.skin": "Skin Tone", "skin.enabled": "On", "skin.pick": "Pick skin", "skin.pickPrompt": "Click an even, well exposed patch of skin (Esc cancels)",
  "skin.view": "Skin only", "skin.viewHint": "Show only the selected skin in colour, the rest in grey",
  "skin.ref": "Reference", "skin.manual": "Click to choose the reference colour by hand",
  "skin.range": "Range", "skin.feather": "Feather", "skin.uniformity": "Uniformity (evens out blotches)",
  "skin.unifHue": "Hue", "skin.unifSat": "Saturation", "skin.unifLuma": "Lightness",
  "skin.amount": "Amount", "skin.amtHue": "Hue", "skin.amtSat": "Saturation", "skin.amtLuma": "Lightness",
  "skin.smooth": "Skin smoothing",
});

const get = () => ({ ...SKIN_DEF, ...(dev.get("skinTone") || {}) });
/** Change the skin settings; moving an effect slider switches the tool on, as in 2.x. */
function setSkin(patch, commit) {
  const cur = get();
  const effect = Object.keys(patch).some((k) => !["hueRange", "feather", "enabled"].includes(k));
  dev.set({ skinTone: { ...cur, ...patch, ...(effect && !("enabled" in patch) ? { enabled: true } : {}) } }, commit);
}

export function rgbToHsl(r, g, b) {             // 0..1 → [h, s, l] 0..1
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
  if (d < 1e-6) return [0.055, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslHex(h, s, l) {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (x) => { x = ((x % 1) + 1) % 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < 0.5 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p; };
  return "#" + [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}
const enc = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** Sample the skin reference at fx, fy of the developed image, without the skin tool's own effect. */
export function pickSkinAt(fx, fy) {
  const lin = dev.sampleRendered(fx, fy, { patch: { skinTone: { ...get(), enabled: false } } });
  if (!lin) return null;
  const [h, s, l] = rgbToHsl(...lin.map(enc));
  setSkin({ targetHue: h, targetSat: s, targetLuma: l, enabled: true }, true);
  return { h, s, l };
}

function skinTool(container) {
  const on = toggle({ label: t("skin.enabled"), value: false, onChange: (v) => setSkin({ enabled: v }, true) });
  const sw = el("input", { type: "color", class: "norm-color-inp", title: t("skin.manual") });
  sw.addEventListener("input", () => {
    const v = sw.value, rgb = [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
    const [h, s, l] = rgbToHsl(...rgb);
    setSkin({ targetHue: h, targetSat: s, targetLuma: l, enabled: true }, true);
  });
  const pickBtn = el("button", { class: "btn", onclick: async () => {
    const p = await pick(t("skin.pickPrompt"));
    if (p) pickSkinAt(p.fx, p.fy);
  } }, t("skin.pick"));
  const view = toggle({ label: t("skin.view"), value: dev.getSkinView(), onChange: (v) => dev.setSkinView(v) });
  view.el.title = t("skin.viewHint");
  const mk = (key, label, min, max, fmt) => {
    const sl = slider({ label: t(label), min, max, step: 1, value: SKIN_DEF[key], defaultValue: SKIN_DEF[key],
      format: fmt || ((v) => (min < 0 && v > 0 ? "+" : "") + Math.round(v)),
      onInput: (v) => setSkin({ [key]: v }, false), onChange: (v) => setSkin({ [key]: v }, true) });
    return [key, sl];
  };
  const sliders = [
    mk("hueRange", "skin.range", 4, 60, (v) => Math.round(v) + "°"), mk("feather", "skin.feather", 0, 100),
    mk("unifHue", "skin.unifHue", 0, 100), mk("unifSat", "skin.unifSat", 0, 100), mk("unifLuma", "skin.unifLuma", 0, 100),
    mk("amtHue", "skin.amtHue", -100, 100), mk("amtSat", "skin.amtSat", -100, 100), mk("amtLuma", "skin.amtLuma", -100, 100),
    mk("smooth", "skin.smooth", 0, 100),
  ];
  const S = Object.fromEntries(sliders);
  track(["skinTone"], () => {
    const k = get();
    on.set(!!k.enabled);
    sw.value = hslHex(k.targetHue, k.targetSat, k.targetLuma);
    for (const [key, sl] of sliders) sl.set(Number(k[key]) || 0);
  });
  bus.on("dev:skinView", (v) => view.set(v));
  bus.on("dev:loaded", () => { if (dev.getSkinView()) dev.setSkinView(false); });
  body(container, (b) => b.append(
    el("div", { class: "dev-row skin-head" }, on.el, el("div", { class: "skin-ref", title: t("skin.manual") }, sw, el("span", { class: "muted" }, t("skin.ref")))),
    el("div", { class: "dev-row dev-buttons" }, pickBtn, view.el),
    S.hueRange.el, S.feather.el,
    el("div", { class: "dev-sub" }, t("skin.uniformity")), S.unifHue.el, S.unifSat.el, S.unifLuma.el,
    el("div", { class: "dev-sub" }, t("skin.amount")), S.amtHue.el, S.amtSat.el, S.amtLuma.el, S.smooth.el));
}

export function registerSkinTools() {
  registerTool({ id: "dev.skin", tab: "color", title: "dev.skin", order: 9, render(c) {
    skinTool(c);
    resetAction("dev.skin", ["skinTone"], { skinTone: { ...SKIN_DEF } });
  } });
}
