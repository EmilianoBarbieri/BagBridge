// BagBridge 3 — simple look tools (Qwen; missing brace fixed in review).
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { el, select, toggle, dialog, toast } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import { getState, setState } from "/js/state.js";
import * as dev from "/js/dev/session.js";
import { bound, body, resetAction, track, getPath, setPath } from "/js/dev/tools.js";
import { PROFILES } from "/js/dev/looks.js";
import { MATCH_VERSION } from "/js/dev/camera-match.js";

// B&W presets (phase 9): the six of 2.x (same values) plus the classic contrast filters, an infrared-like look and
// the user's own presets (saved in the UI state). Each shows a preview of the current photo.
export const BW_PRESETS = {
  neutral: { red: 0, yellow: 0, green: 0, cyan: 0, blue: 0, magenta: 0, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  yellow_filter: { red: 18, yellow: 28, green: 4, cyan: -18, blue: -30, magenta: 0, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  orange_filter: { red: 32, yellow: 26, green: -10, cyan: -40, blue: -52, magenta: 6, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  red_filter: { red: 42, yellow: 24, green: -22, cyan: -58, blue: -68, magenta: 10, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  green_filter: { red: -24, yellow: 18, green: 40, cyan: 10, blue: -20, magenta: -26, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  blue_filter: { red: -40, yellow: -30, green: -10, cyan: 30, blue: 46, magenta: 12, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  portrait: { red: 28, yellow: 18, green: -8, cyan: -12, blue: -16, magenta: 12, hiHue: 40, hiSat: 0, shHue: 215, shSat: 0 },
  high_contrast: { red: 30, yellow: 20, green: -14, cyan: -34, blue: -46, magenta: -8, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  infrared: { red: 20, yellow: 60, green: 80, cyan: -30, blue: -80, magenta: 0, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
  sepia: { red: 16, yellow: 12, green: -4, cyan: -18, blue: -24, magenta: 4, hiHue: 38, hiSat: 34, shHue: 30, shSat: 26 },
  selenium: { red: 14, yellow: 8, green: -6, cyan: -24, blue: -32, magenta: 8, hiHue: 44, hiSat: 10, shHue: 238, shSat: 28 },
  cyanotype: { red: 0, yellow: 0, green: 0, cyan: 10, blue: 10, magenta: 0, hiHue: 200, hiSat: 30, shHue: 215, shSat: 46 },
};
const BW_KEYS = ["red", "yellow", "green", "cyan", "blue", "magenta", "hiHue", "hiSat", "shHue", "shSat"];

registerStrings("it", {
  "bw.presets": "Preset", "bw.p.neutral": "Neutro", "bw.p.yellow_filter": "Filtro giallo", "bw.p.orange_filter": "Filtro arancio",
  "bw.p.red_filter": "Filtro rosso", "bw.p.green_filter": "Filtro verde", "bw.p.blue_filter": "Filtro blu", "bw.p.portrait": "Ritratto",
  "bw.p.high_contrast": "Contrasto", "bw.p.infrared": "Infrarosso", "bw.p.sepia": "Seppia", "bw.p.selenium": "Selenio",
  "bw.p.cyanotype": "Cianotipia", "bw.save": "+ Salva preset", "bw.saveTitle": "Nome del preset", "bw.mine": "I miei preset",
  "bw.deleteHint": "Alt+clic per eliminare il preset", "bw.deleted": "Preset eliminato",
});
registerStrings("en", {
  "bw.presets": "Presets", "bw.p.neutral": "Neutral", "bw.p.yellow_filter": "Yellow filter", "bw.p.orange_filter": "Orange filter",
  "bw.p.red_filter": "Red filter", "bw.p.green_filter": "Green filter", "bw.p.blue_filter": "Blue filter", "bw.p.portrait": "Portrait",
  "bw.p.high_contrast": "Contrast", "bw.p.infrared": "Infrared", "bw.p.sepia": "Sepia", "bw.p.selenium": "Selenium",
  "bw.p.cyanotype": "Cyanotype", "bw.save": "+ Save preset", "bw.saveTitle": "Preset name", "bw.mine": "My presets",
  "bw.deleteHint": "Alt+click to delete the preset", "bw.deleted": "Preset deleted",
});

function bwPresets() {
  const grid = el("div", { class: "dev-film-grid bw-grid" });
  const tiles = [];          // {node, img, values}
  let thumbsFor = "";
  const user = () => getState("bw.userPresets", []) || [];
  const same = (a, b) => BW_KEYS.every((k) => Math.round(Number(a[k]) || 0) === Math.round(Number(b[k]) || 0));
  const apply = (values) => dev.set({ bw: { ...(dev.get("bw") || {}), ...values, enabled: true } }, true);
  const tile = (label, values, onAlt) => {
    const img = el("img", { class: "dev-film-img", alt: "" });
    const node = el("button", { class: "dev-film", title: onAlt ? t("bw.deleteHint") : label, onclick: (e) => { if (e.altKey && onAlt) onAlt(); else apply(values); } },
      img, el("span", { class: "dev-film-name" }, label));
    tiles.push({ node, img, values });
    return node;
  };
  function build() {
    tiles.length = 0;
    const nodes = Object.entries(BW_PRESETS).map(([id, v]) => tile(t("bw.p." + id), v));
    const mine = user();
    if (mine.length) {
      nodes.push(el("div", { class: "dev-film-group" }, t("bw.mine")));
      mine.forEach((p, i) => nodes.push(tile(p.name, p.values, () => {
        setState("bw.userPresets", user().filter((_x, j) => j !== i));
        toast(t("bw.deleted"), "info");
        build(); thumbsFor = ""; previews(); sync();
      })));
    }
    grid.replaceChildren(...nodes);
  }
  const sync = () => {
    const bw = dev.get("bw") || {};
    for (const tl of tiles) tl.node.classList.toggle("on", !!bw.enabled && same(bw, tl.values));
  };
  async function previews() {
    const c = dev.current();
    if (!c || thumbsFor === c.path || !grid.isConnected || grid.offsetParent === null) return;
    thumbsFor = c.path;
    for (const tl of tiles) {
      if (dev.current() !== c) return;
      tl.img.src = dev.previewWith({ bw: { ...tl.values, enabled: true } }, 140) || "";
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  const saveAs = (name) => {
    const bw = dev.get("bw") || {};
    const values = Object.fromEntries(BW_KEYS.map((k) => [k, Number(bw[k]) || 0]));
    setState("bw.userPresets", [...user(), { name: String(name || "").trim().slice(0, 40) || t("bw.mine"), values }]);
    build(); thumbsFor = ""; previews(); sync();
  };
  const save = el("button", { class: "btn bw-save", onclick: () => {
    const input = el("input", { class: "input", value: t("bw.mine") + " " + (user().length + 1) });
    dialog({ title: t("bw.saveTitle"), body: input, buttons: [{ label: t("common.cancel") }, { label: t("common.save"), primary: true, onClick: () => saveAs(input.value) }] });
  } }, t("bw.save"));
  build();
  track(["bw"], sync);
  bus.on("dev:loaded", () => { thumbsFor = ""; setTimeout(previews, 400); });
  bus.on("tools:tab", () => setTimeout(previews, 100));
  setTimeout(previews, 400);
  return el("div", { class: "bw-presets" }, el("div", { class: "dev-sub" }, t("bw.presets")), grid, el("div", { class: "dev-row dev-buttons" }, save));
}

export function registerLookTools() {
  // ------------------------------------------------------------------ vignette
  registerTool({ id: "dev.vignette", tab: "exposure", title: "dev.vignette", order: 40, render(c) {
    body(c, (b) => b.append(
      bound("vignettePro.amount", "dev.vig.amount", { min: -100, max: 100, step: 1, def: 0 }),
      bound("vignettePro.midpoint", "dev.vig.midpoint", { min: 0, max: 100, step: 1, def: 50 }),
      bound("vignettePro.roundness", "dev.vig.roundness", { min: -100, max: 100, step: 1, def: 0 }),
      bound("vignettePro.feather", "dev.vig.feather", { min: 0, max: 100, step: 1, def: 50 }),
      bound("vignettePro.highlights", "dev.vig.highlights", { min: 0, max: 100, step: 1, def: 0 }),
    ));
    resetAction("dev.vignette", ["vignettePro"], {
      vignettePro: { amount: 0, midpoint: 50, roundness: 0, feather: 50, highlights: 0 },
    });
  } });

  // ------------------------------------------------------------------ grain
  registerTool({ id: "dev.grain", tab: "details", title: "dev.grain", order: 50, render(c) {
    body(c, (b) => b.append(
      bound("grain.impact", "dev.grain.impact", { min: 0, max: 100, step: 1, def: 0 }),
      bound("grain.granularity", "dev.grain.size", { min: 0, max: 100, step: 1, def: 35 }),
      bound("grain.seed", "dev.grain.seed", { min: 1, max: 100, step: 1, def: 1 }),
    ));
    resetAction("dev.grain", ["grain"], {
      grain: { type: "fine", impact: 0, granularity: 35, seed: 1 },
    });
  } });

  // ------------------------------------------------------------------ bw
  registerTool({ id: "dev.bw", tab: "color", title: "dev.bw", order: 40, render(c) {
    const bwToggle = toggle({
      label: t("dev.bw.enabled"),
      value: false,
      onChange: (v) => setPath("bw.enabled", v, true),
    });
    track(["bw"], () => { bwToggle.set(getPath("bw.enabled") ?? false); });

    body(c, (b) => {
      b.append(bwToggle.el, bwPresets());
      b.append(
        bound("bw.red", "dev.bw.red", { min: -100, max: 100, step: 1, def: 0 }),
        bound("bw.yellow", "dev.bw.yellow", { min: -100, max: 100, step: 1, def: 0 }),
        bound("bw.green", "dev.bw.green", { min: -100, max: 100, step: 1, def: 0 }),
        bound("bw.cyan", "dev.bw.cyan", { min: -100, max: 100, step: 1, def: 0 }),
        bound("bw.blue", "dev.bw.blue", { min: -100, max: 100, step: 1, def: 0 }),
        bound("bw.magenta", "dev.bw.magenta", { min: -100, max: 100, step: 1, def: 0 }),
      );
      b.append(el("div", { class: "dev-sub" }, t("dev.bw.split")));
      b.append(
        bound("bw.hiHue", "dev.bw.hiHue", { min: 0, max: 360, step: 1, def: 42, format: (v) => Math.round(v) + "°" }),
        bound("bw.hiSat", "dev.bw.hiSat", { min: 0, max: 100, step: 1, def: 0 }),
        bound("bw.shHue", "dev.bw.shHue", { min: 0, max: 360, step: 1, def: 215, format: (v) => Math.round(v) + "°" }),
        bound("bw.shSat", "dev.bw.shSat", { min: 0, max: 100, step: 1, def: 0 }),
      );
    });
    resetAction("dev.bw", ["bw"], {
      bw: { enabled: false, red: 0, yellow: 0, green: 0, cyan: 0, blue: 0, magenta: 0, hiHue: 42, hiSat: 0, shHue: 215, shSat: 0 },
    });
  } });

  // ------------------------------------------------------------------ base
  registerTool({ id: "dev.base", tab: "color", title: "dev.base", order: 5, render(c) {
    const profSelect = select({
      items: PROFILES.map((id) => ({ value: id, label: t("dev.profile." + id) })),
      value: "standard",
      onChange: async (v) => {
        if (v === "camera") {
          const cp = dev.get("cameraProfile") || {};
          // measured with the current method: just switch; older measurement (curve only) or none: measure again
          if (cp.match && (cp.match.v || 1) >= MATCH_VERSION) setPath("cameraProfile.profile", v, true); else await dev.applyCameraMatch();
          profSelect.set(dev.get("cameraProfile")?.profile ?? "standard");
          return;
        }
        setPath("cameraProfile.profile", v, true);
      },
    });
    // default for RAWs never edited (thumbnails = camera JPEG): start from the camera look, or from Standard
    const defSelect = select({
      items: ["camera", "standard"].map((id) => ({ value: id, label: t("dev.profile." + id) })),
      value: "camera",
      onChange: (v) => dev.setRawBaseProfile(v).catch(() => {}),
    });
    dev.rawBaseProfile().then((v) => defSelect.set(v));
    track(["cameraProfile"], () => { profSelect.set(getPath("cameraProfile.profile") ?? "standard"); });

    body(c, (b) => b.append(
      el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.profile")), profSelect.el),
      bound("cameraProfile.strength", "dev.profile.strength", { min: 0, max: 100, step: 1, def: 100 }),
      el("div", { class: "dev-row" }, el("span", { class: "dev-label", title: t("dev.profile.defaultHint") }, t("dev.profile.default")), defSelect.el),
      el("div", { class: "dev-note muted" }, t("dev.profile.cameraHint")),
    ));
    resetAction("dev.base", ["cameraProfile"], {
      cameraProfile: { auto: false, profile: "standard", strength: 100 },
    });
  } });
}
