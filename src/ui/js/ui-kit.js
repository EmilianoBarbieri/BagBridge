// BagBridge 3 — reusable UI controls (structure by Qwen, largely rewritten in review; see _dev/REVIEW_LOG.md)
import { icon } from "/js/icons.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";

const overlays = () => document.getElementById("overlays") || document.body;

/** Parse a trusted SVG string (from icons.js) into a node. */
export function svgNode(svgString) {
  const tpl = document.createElement("template");
  tpl.innerHTML = svgString.trim();
  return tpl.content.firstElementChild;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === null || val === undefined || val === false) continue;
    if (key === "class") node.className = val;
    else if (key === "dataset" && typeof val === "object") Object.assign(node.dataset, val);
    else if (key === "style" && typeof val === "object") Object.assign(node.style, val);
    else if (key.startsWith("on") && typeof val === "function") node.addEventListener(key.slice(2).toLowerCase(), val);
    else if (key === "html") node.innerHTML = val;
    else node.setAttribute(key, val === true ? "" : String(val));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "string" && child.startsWith("<svg")) node.appendChild(svgNode(child));
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
  return node;
}

function decimalsOf(step) {
  const s = String(step);
  return s.includes(".") ? s.length - s.indexOf(".") - 1 : 0;
}

// ---------------------------------------------------------------- slider
export function slider(opts) {
  const { label = "", min = 0, max = 100, step = 1, format, onInput, onChange } = opts;
  const defaultValue = opts.defaultValue ?? opts.value ?? min;
  const centered = min < 0 && max > 0;
  const dec = decimalsOf(step);
  const fmt = format || ((v) => (dec === 0 ? String(Math.round(v)) : v.toFixed(Math.min(2, dec))));
  const show = (v) => (centered && v > 0 ? "+" : "") + fmt(v);
  const norm = (v) => Number((Math.round((Math.min(max, Math.max(min, v)) - min) / step) * step + min).toFixed(dec));

  const labelEl = el("label", { class: "bb-slider-label" }, label);
  const range = el("input", { type: "range", class: "bb-range", min, max, step, value: norm(opts.value ?? defaultValue) });
  const valEl = el("span", { class: "bb-slider-value" });
  const root = el("div", { class: "bb-slider" + (centered ? " centered" : "") }, labelEl, range, valEl);
  let value = norm(opts.value ?? defaultValue);

  function paint() {
    const pos = ((value - min) / (max - min)) * 100;
    if (centered) {
      const zero = ((0 - min) / (max - min)) * 100;
      root.style.setProperty("--fill-from", Math.min(zero, pos) + "%");
      root.style.setProperty("--fill-to", Math.max(zero, pos) + "%");
    } else {
      root.style.setProperty("--fill", pos + "%");
    }
    valEl.textContent = show(value);
    valEl.classList.toggle("changed", value !== defaultValue);
  }
  function setValue(v, fireInput, fireChange) {
    const nv = norm(v);
    const changed = nv !== value;
    value = nv;
    range.value = String(nv);
    paint();
    if (fireInput && changed && onInput) onInput(nv);
    if (fireChange && onChange) onChange(nv);
  }
  paint();

  range.addEventListener("input", () => setValue(parseFloat(range.value), true, false));
  range.addEventListener("change", () => setValue(parseFloat(range.value), false, true));
  const reset = (e) => { e.preventDefault(); setValue(defaultValue, true, true); };
  labelEl.addEventListener("dblclick", reset);
  range.addEventListener("dblclick", reset);

  range.addEventListener("keydown", (e) => {
    const dir = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    setValue(value + dir * step * mult, true, true);
  });

  // inline numeric edit
  valEl.addEventListener("dblclick", () => {
    const input = el("input", { type: "text", class: "bb-slider-edit", value: fmt(value) });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const raw = parseFloat(String(input.value).replace(",", "."));
      input.replaceWith(valEl);
      if (commit && !Number.isNaN(raw)) setValue(raw, true, true);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    input.addEventListener("blur", () => finish(true));
    valEl.replaceWith(input);
    input.focus();
    input.select();
  });

  // scrub on the label: 1 px = 1 step (Shift x10, Alt /10)
  let scrub = null;
  labelEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    scrub = { x: e.clientX, v: value, moved: false, id: e.pointerId };
    labelEl.setPointerCapture(e.pointerId);
  });
  labelEl.addEventListener("pointermove", (e) => {
    if (!scrub) return;
    const dx = e.clientX - scrub.x;
    if (!scrub.moved && Math.abs(dx) < 3) return;
    scrub.moved = true;
    document.body.classList.add("scrubbing");
    const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    setValue(scrub.v + dx * step * mult, true, false);
  });
  const endScrub = () => {
    if (!scrub) return;
    const moved = scrub.moved;
    if (labelEl.hasPointerCapture(scrub.id)) labelEl.releasePointerCapture(scrub.id);
    scrub = null;
    document.body.classList.remove("scrubbing");
    if (moved && onChange) onChange(value);
  };
  labelEl.addEventListener("pointerup", endScrub);
  labelEl.addEventListener("pointercancel", endScrub);

  return {
    el: root,
    get: () => value,
    set: (v, silent = true) => setValue(v, !silent, !silent),
    setDisabled: (b) => { range.disabled = !!b; root.classList.toggle("disabled", !!b); },
  };
}

// ---------------------------------------------------------------- segmented / toggle / select
export function segmented(opts) {
  const { items = [], onChange } = opts;
  let value = opts.value;
  const root = el("div", { class: "bb-seg", role: "group" });
  const buttons = items.map((item) => {
    const btn = el("button", {
      type: "button", class: "bb-seg-item", "data-value": String(item.value), "aria-label": item.title || item.label || null,
    }, item.icon ? icon(item.icon, 14) : null, item.label || null);
    if (item.title) tooltip(btn, item.title);
    btn.addEventListener("click", () => { if (item.value !== value) { set(item.value); onChange && onChange(item.value); } });
    root.appendChild(btn);
    return [item.value, btn];
  });
  function set(v) {
    value = v;
    for (const [val, btn] of buttons) {
      btn.classList.toggle("active", val === v);
      btn.setAttribute("aria-pressed", val === v ? "true" : "false");
    }
  }
  set(value);
  return { el: root, get: () => value, set };
}

export function toggle(opts) {
  const { label, onChange } = opts;
  let value = !!opts.value;
  const sw = el("button", { type: "button", class: "bb-toggle", role: "switch" });
  const root = el("div", { class: "bb-toggle-row" }, sw, label ? el("span", { class: "bb-toggle-label" }, label) : null);
  const set = (v) => { value = !!v; sw.classList.toggle("on", value); sw.setAttribute("aria-checked", String(value)); };
  sw.addEventListener("click", () => { set(!value); onChange && onChange(value); });
  set(value);
  return { el: root, get: () => value, set };
}

export function select(opts) {
  const { items = [], value, onChange } = opts;
  const root = el("select", { class: "select" });
  for (const item of items) {
    const o = el("option", { value: String(item.value) }, item.label);
    if (item.value === value) o.selected = true;
    root.appendChild(o);
  }
  root.addEventListener("change", () => onChange && onChange(root.value));
  return { el: root, get: () => root.value, set: (v) => { root.value = String(v); } };
}

export function iconButton(opts) {
  const { icon: iconName, title = "", onClick, toggle: isToggle = false, active = false, id } = opts;
  const btn = el("button", { class: "icon-btn", type: "button", "aria-label": title, id: id || null }, icon(iconName));
  if (isToggle) {
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("aria-pressed") !== "true";
      btn.setAttribute("aria-pressed", String(next));
      onClick && onClick(next);
    });
  } else {
    btn.addEventListener("click", (e) => onClick && onClick(e));
  }
  tooltip(btn, () => btn.getAttribute("aria-label") || title);
  return btn;
}

// ---------------------------------------------------------------- menus
let menuStack = []; // [{menu, close}] root first

function placeAt(menu, x, y, flipX) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const r = menu.getBoundingClientRect();
  let fx = x, fy = y;
  if (fx + r.width > vw - 4) fx = flipX !== undefined ? flipX - r.width : vw - r.width - 4;
  if (fy + r.height > vh - 4) fy = Math.max(4, vh - r.height - 4);
  menu.style.left = Math.max(4, fx) + "px";
  menu.style.top = Math.max(4, fy) + "px";
}

function buildMenu(items, level) {
  const menu = el("div", { class: "bb-menu", role: "menu" });
  const rows = [];
  for (const item of items) {
    if (item === "-") { menu.appendChild(el("div", { class: "bb-menu-sep" })); continue; }
    const row = el("div", {
      class: "bb-menu-item" + (item.checked ? " checked" : "") + (item.disabled ? " disabled" : "") + (item.submenu ? " has-sub" : ""),
      role: "menuitem",
    },
    el("span", { class: "bb-menu-label" }, item.label),
    item.shortcut ? el("span", { class: "bb-menu-sc" }, item.shortcut) : null,
    item.submenu ? el("span", { class: "bb-menu-arrow" }, "›") : null);
    row._item = item;
    rows.push(row);
    menu.appendChild(row);
  }
  let subTimer = null;
  const highlight = (row) => {
    rows.forEach((r) => r.classList.toggle("highlighted", r === row));
  };
  const openSub = (row) => {
    closeFrom(level + 1);
    if (!row._item.submenu || row.classList.contains("disabled")) return;
    const rr = row.getBoundingClientRect();
    const sub = buildMenu(row._item.submenu, level + 1);
    overlays().appendChild(sub.menu);
    placeAt(sub.menu, rr.right - 2, rr.top - 4, rr.left + 2);
    menuStack.push(sub);
  };
  for (const row of rows) {
    row.addEventListener("mouseenter", () => {
      highlight(row);
      clearTimeout(subTimer);
      subTimer = setTimeout(() => { if (row._item.submenu) openSub(row); else closeFrom(level + 1); }, 150);
    });
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      if (row.classList.contains("disabled")) return;
      if (row._item.submenu) { openSub(row); return; }
      closeMenus();
      if (typeof row._item.onClick === "function") row._item.onClick();
    });
  }
  return { menu, rows, level, highlight, openSub };
}

function closeFrom(level) {
  while (menuStack.length > level) {
    const m = menuStack.pop();
    m.menu.remove();
  }
}

function onDocPointer(e) {
  if (!menuStack.some((m) => m.menu.contains(e.target))) closeMenus();
}
function onKey(e) {
  if (!menuStack.length) return;
  const top = menuStack[menuStack.length - 1];
  const live = top.rows.filter((r) => !r.classList.contains("disabled"));
  const cur = top.rows.find((r) => r.classList.contains("highlighted"));
  let idx = live.indexOf(cur);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!live.length) return;
    idx = e.key === "ArrowDown" ? (idx + 1) % live.length : (idx - 1 + live.length) % live.length;
    top.highlight(live[idx]);
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (cur) cur.click();
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    if (cur && cur._item.submenu) { top.openSub(cur); const sub = menuStack[menuStack.length - 1]; sub.highlight(sub.rows.find((r) => !r.classList.contains("disabled"))); }
  } else if (e.key === "ArrowLeft" || e.key === "Escape") {
    e.preventDefault();
    if (menuStack.length > 1 && e.key === "ArrowLeft") closeFrom(menuStack.length - 1);
    else closeMenus();
  } else {
    return;
  }
  e.stopPropagation();
}

export function openMenu(anchorOrPoint, items) {
  closeMenus();
  const root = buildMenu(items, 0);
  overlays().appendChild(root.menu);
  if (anchorOrPoint instanceof Element) {
    const r = anchorOrPoint.getBoundingClientRect();
    placeAt(root.menu, r.left, r.bottom + 4, r.right);
  } else {
    placeAt(root.menu, anchorOrPoint.x, anchorOrPoint.y);
  }
  menuStack.push(root);
  // defer so the click that opened the menu does not close it
  setTimeout(() => {
    document.addEventListener("pointerdown", onDocPointer, true);
    window.addEventListener("blur", closeMenus);
    window.addEventListener("resize", closeMenus);
  }, 0);
  document.addEventListener("keydown", onKey, true);
  return { close: closeMenus };
}

export function closeMenus() {
  closeFrom(0);
  document.removeEventListener("pointerdown", onDocPointer, true);
  document.removeEventListener("keydown", onKey, true);
  window.removeEventListener("blur", closeMenus);
  window.removeEventListener("resize", closeMenus);
}

// ---------------------------------------------------------------- dialog
export function dialog(opts) {
  const { title = "", body, width = 420 } = opts;
  // buttons: undefined → a Close button; [] → no footer (the body brings its own buttons)
  const buttons = Array.isArray(opts.buttons) ? opts.buttons : [{ label: t("common.close"), primary: true }];
  const backdrop = el("div", { class: "bb-dialog-backdrop" });
  const box = el("div", { class: "bb-dialog", role: "dialog", "aria-modal": "true", style: { width: width + "px" } });
  const content = el("div", { class: "bb-dialog-body" });
  if (body instanceof Node) content.appendChild(body);
  else if (body !== undefined) content.textContent = String(body);
  const foot = el("div", { class: "bb-dialog-foot" });
  let primaryBtn = null, cancelBtn = null, closed = false;
  const prevFocus = document.activeElement;

  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener("keydown", onKeyDialog, true);
    if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus();
  };
  for (const b of buttons) {
    const btn = el("button", { type: "button", class: "btn" + (b.primary ? " primary" : "") + (b.danger ? " danger" : "") }, b.label);
    btn.addEventListener("click", () => {
      const res = typeof b.onClick === "function" ? b.onClick() : undefined;
      if (res !== false) close();
    });
    if (b.primary && !primaryBtn) primaryBtn = btn;
    else if (!b.primary) cancelBtn = btn;
    foot.appendChild(btn);
  }
  function onKeyDialog(e) {
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      if (cancelBtn) cancelBtn.click(); else close();
    } else if (e.key === "Enter" && primaryBtn) {
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (tag === "TEXTAREA" || tag === "BUTTON") return; // a focused button handles Enter itself
      e.preventDefault(); e.stopPropagation();
      primaryBtn.click();
    } else if (e.key === "Tab") {
      const f = Array.from(box.querySelectorAll("button, input, textarea, select, [tabindex]:not([tabindex='-1'])")).filter((n) => !n.disabled);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    e.stopPropagation();
  }
  box.append(el("div", { class: "bb-dialog-title" }, title), content);
  if (buttons.length) box.append(foot);
  backdrop.appendChild(box);
  backdrop.addEventListener("pointerdown", (e) => { if (e.target === backdrop && cancelBtn) cancelBtn.click(); });
  overlays().appendChild(backdrop);
  document.addEventListener("keydown", onKeyDialog, true);
  const firstInput = box.querySelector("input, textarea, select");
  (firstInput || primaryBtn || box).focus();
  return { close, el: box };
}

// ---------------------------------------------------------------- toast
let toastBox = null;
export function toast(message, kind = "info", ms = 3500) {
  if (!toastBox || !toastBox.isConnected) {
    toastBox = el("div", { class: "bb-toasts", role: "status", "aria-live": "polite" });
    overlays().appendChild(toastBox);
  }
  const node = el("div", { class: "bb-toast " + kind }, String(message));
  const remove = () => {
    if (node.classList.contains("leaving")) return;
    node.classList.add("leaving");
    setTimeout(() => node.remove(), 200);
  };
  node.addEventListener("click", remove);
  toastBox.appendChild(node);
  const live = Array.from(toastBox.children).filter((n) => !n.classList.contains("leaving"));
  if (live.length > 4) live.slice(0, live.length - 4).forEach((n) => n.click());
  if (ms > 0) setTimeout(remove, ms);
  // ms = 0: stays until close() (progress messages)
  return { update: (m) => { node.textContent = String(m); }, close: remove };
}
bus.on("toast", (p) => toast(p && p.message, (p && p.kind) || "info"));

// ---------------------------------------------------------------- tooltip
let tipEl = null, tipTimer = null;
function hideTip() {
  clearTimeout(tipTimer);
  if (tipEl) tipEl.classList.remove("show");
}
window.addEventListener("scroll", hideTip, true);
window.addEventListener("blur", hideTip);

export function tooltip(node, text) {
  node.addEventListener("pointerenter", () => {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      const txt = typeof text === "function" ? text() : text;
      if (!txt || !node.isConnected) return;
      if (!tipEl || !tipEl.isConnected) {
        tipEl = el("div", { class: "bb-tip", role: "tooltip" });
        overlays().appendChild(tipEl);
      }
      tipEl.textContent = txt;
      tipEl.classList.add("show");
      const r = node.getBoundingClientRect();
      const tr = tipEl.getBoundingClientRect();
      let top = r.bottom + 6;
      if (top + tr.height > window.innerHeight - 4) top = r.top - tr.height - 6;
      const left = Math.min(window.innerWidth - tr.width - 4, Math.max(4, r.left + r.width / 2 - tr.width / 2));
      tipEl.style.left = left + "px";
      tipEl.style.top = top + "px";
    }, 500);
  });
  node.addEventListener("pointerleave", hideTip);
  node.addEventListener("pointerdown", hideTip);
}
