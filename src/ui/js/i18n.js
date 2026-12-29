import { api } from "/js/api.js";
import { bus } from "/js/bus.js";

const dicts = {
  it: {
    "app.name": "BagBridge",
    "viewer.empty.title": "Nessuna immagine selezionata",
    "viewer.empty.hint": "Scegli una cartella nella scheda Libreria",
    "tab.library": "Libreria",
    "tab.capture": "Scatto",
    "tab.exposure": "Esposizione",
    "tab.color": "Colore",
    "tab.lens": "Ottica",
    "tab.details": "Dettagli",
    "tab.layers": "Livelli",
    "tab.metadata": "Metadati",
    "tab.output": "Esporta",
    "tools.empty": "Gli strumenti di questa scheda arriveranno nelle prossime fasi",
    "tb.undo": "Annulla",
    "tb.redo": "Ripeti",
    "tb.workspace": "Area di lavoro",
    "tb.settings": "Impostazioni",
    "tb.pan": "Sposta",
    "tb.zoom": "Zoom",
    "tb.crop": "Ritaglia",
    "tb.straighten": "Raddrizza",
    "tb.picker": "Contagocce bilanciamento",
    "tb.brush": "Pennello maschera",
    "tb.beforeAfter": "Prima/Dopo",
    "tb.clipping": "Avvisi esposizione",
    "tb.toggleBrowser": "Mostra/nascondi browser",
    "tb.toggleTools": "Mostra/nascondi strumenti",
    "ws.save": "Salva area di lavoro…",
    "ws.reset": "Ripristina predefinita",
    "ws.delete": "Elimina",
    "ws.startup": "Usa all'avvio",
    "ws.name": "Nome dell'area di lavoro",
    "ws.browserBottom": "Browser in basso",
    "ws.browserRight": "Browser a destra",
    "ws.browserHidden": "Nascondi browser",
    "ws.toolsLeft": "Strumenti a sinistra",
    "ws.toolsRight": "Strumenti a destra",
    "ws.viewerBg": "Sfondo del visore",
    "bg.black": "Nero",
    "bg.dark": "Grigio scuro",
    "bg.grey": "Grigio",
    "bg.mid": "Grigio medio 18%",
    "bg.light": "Grigio chiaro",
    "bg.white": "Bianco",
    "settings.title": "Impostazioni",
    "settings.language": "Lingua",
    "settings.theme": "Tema",
    "settings.dark": "Scuro",
    "settings.light": "Chiaro",
    "settings.shortcuts": "Scorciatoie da tastiera",
    "settings.about": "Informazioni",
    "settings.version": "Versione {v}",
    "common.ok": "OK",
    "common.cancel": "Annulla",
    "common.close": "Chiudi",
    "common.save": "Salva",
    "err.network": "Connessione al motore interrotta",
    "browser.empty": "Nessuna cartella aperta",
    "viewer.title": "Visore"
  },
  en: {
    "app.name": "BagBridge",
    "viewer.empty.title": "No image selected",
    "viewer.empty.hint": "Choose a folder in the Library tab",
    "tab.library": "Library",
    "tab.capture": "Capture",
    "tab.exposure": "Exposure",
    "tab.color": "Color",
    "tab.lens": "Lens",
    "tab.details": "Details",
    "tab.layers": "Layers",
    "tab.metadata": "Metadata",
    "tab.output": "Output",
    "tools.empty": "Tools for this tab are coming in the next phases",
    "tb.undo": "Undo",
    "tb.redo": "Redo",
    "tb.workspace": "Workspace",
    "tb.settings": "Settings",
    "tb.pan": "Pan",
    "tb.zoom": "Zoom",
    "tb.crop": "Crop",
    "tb.straighten": "Straighten",
    "tb.picker": "White balance picker",
    "tb.brush": "Mask brush",
    "tb.beforeAfter": "Before/After",
    "tb.clipping": "Exposure warnings",
    "tb.toggleBrowser": "Show/hide browser",
    "tb.toggleTools": "Show/hide tools",
    "ws.save": "Save workspace…",
    "ws.reset": "Reset to default",
    "ws.delete": "Delete",
    "ws.startup": "Use at startup",
    "ws.name": "Workspace name",
    "ws.browserBottom": "Browser at bottom",
    "ws.browserRight": "Browser on the right",
    "ws.browserHidden": "Hide browser",
    "ws.toolsLeft": "Tools on the left",
    "ws.toolsRight": "Tools on the right",
    "ws.viewerBg": "Viewer background",
    "bg.black": "Black",
    "bg.dark": "Dark grey",
    "bg.grey": "Grey",
    "bg.mid": "Mid grey 18%",
    "bg.light": "Light grey",
    "bg.white": "White",
    "settings.title": "Settings",
    "settings.language": "Language",
    "settings.theme": "Theme",
    "settings.dark": "Dark",
    "settings.light": "Light",
    "settings.shortcuts": "Keyboard shortcuts",
    "settings.about": "About",
    "settings.version": "Version {v}",
    "common.ok": "OK",
    "common.cancel": "Cancel",
    "common.close": "Close",
    "common.save": "Save",
    "err.network": "Lost connection to the engine",
    "browser.empty": "No folder open",
    "viewer.title": "Viewer"
  }
};

let lang = "it";

export function t(key, vars = {}) {
  const val = dicts[lang]?.[key] ?? dicts.en?.[key] ?? key;
  return val.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}

export function getLang() {
  return lang;
}

export function initLang(newLang) {
  if (newLang === "it" || newLang === "en") {
    lang = newLang;
  }
  document.documentElement.lang = lang;
}

export async function setLang(newLang) {
  if (newLang !== "it" && newLang !== "en") return;
  lang = newLang;
  document.documentElement.lang = lang;
  try {
    await api("/api/prefs", { updates: { language: lang } });
  } catch (_) {
    // ignore
  }
  applyI18n();
  bus.emit("lang", lang);
}

export function applyI18n(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll("[data-i18n-title]").forEach((el) => {
    const translated = t(el.dataset.i18nTitle);
    el.title = translated;
    el.setAttribute("aria-label", translated);
  });
  root.querySelectorAll("[data-i18n-ph]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPh);
  });
}

export function registerStrings(lng, dict) {
  if (!dicts[lng]) dicts[lng] = {};
  Object.assign(dicts[lng], dict);
}
