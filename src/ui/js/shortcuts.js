// BagBridge 3 — keyboard shortcuts (Qwen draft, rewritten in review: exact modifier matching, scopes)
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const KEY_NAMES = {
  " ": "space", enter: "enter", escape: "escape", esc: "escape", backspace: "backspace", delete: "delete", tab: "tab",
  arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down",
  ",": "comma", ".": "period", "/": "slash", "+": "plus", "=": "plus", "-": "minus", "[": "bracketleft", "]": "bracketright",
};

function eventKey(e) {
  if (e.code && /^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (e.code && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase(); // layout-independent letters
  const k = (e.key || "").toLowerCase();
  return KEY_NAMES[k] || k;
}

function parse(combo) {
  const parts = combo.toLowerCase().split("+").filter(Boolean);
  const key = parts.pop();
  const mods = new Set(parts);
  return { key, mod: mods.has("mod"), ctrl: mods.has("ctrl"), alt: mods.has("alt"), shift: mods.has("shift") };
}

function matches(p, e) {
  if (p.key !== eventKey(e)) return false;
  const wantMeta = isMac && p.mod;
  const wantCtrl = (!isMac && p.mod) || p.ctrl;
  return e.metaKey === wantMeta && e.ctrlKey === wantCtrl && e.altKey === p.alt && e.shiftKey === p.shift;
}

const entries = [];
let scope = "global";

export function registerShortcut(combo, handler, opts = {}) {
  const entry = {
    combo, handler, parsed: parse(combo),
    scope: opts.scope || "global", allowInInput: !!opts.allowInInput, description: opts.description || "",
  };
  entries.push(entry);
  return () => { const i = entries.indexOf(entry); if (i >= 0) entries.splice(i, 1); };
}

export function setScope(s) { scope = s || "global"; }
export function getScope() { return scope; }

export function prettyCombo(combo) {
  const p = parse(combo);
  const keyLabel = { space: "Space", enter: "↩", escape: "Esc", backspace: "⌫", delete: "⌦", tab: "⇥", left: "←", right: "→",
    up: "↑", down: "↓", comma: ",", period: ".", slash: "/", plus: "+", minus: "−", bracketleft: "[", bracketright: "]" }[p.key]
    || p.key.toUpperCase();
  if (isMac) {
    return (p.ctrl ? "⌃" : "") + (p.alt ? "⌥" : "") + (p.shift ? "⇧" : "") + (p.mod ? "⌘" : "") + keyLabel;
  }
  const out = [];
  if (p.mod || p.ctrl) out.push("Ctrl");
  if (p.alt) out.push("Alt");
  if (p.shift) out.push("Shift");
  out.push(keyLabel);
  return out.join("+");
}

export function listShortcuts() {
  return entries.map((x) => ({ combo: x.combo, label: prettyCombo(x.combo), description: x.description, scope: x.scope }));
}

function isTextTarget(t) {
  if (!t || !t.closest) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !["range", "checkbox", "radio", "button"].includes((t.type || "").toLowerCase());
  return false;
}

window.addEventListener("keydown", (e) => {
  if (e.isComposing || e.defaultPrevented) return;
  const inText = isTextTarget(e.target);
  // current scope first, then global
  const ordered = entries.filter((x) => x.scope === scope && scope !== "global").concat(entries.filter((x) => x.scope === "global"));
  for (const entry of ordered) {
    if (!matches(entry.parsed, e)) continue;
    if (inText && !entry.allowInInput) return;
    if (entry.handler(e) === false) continue; // handler declined: try the next one
    e.preventDefault();
    e.stopPropagation();
    return;
  }
});
