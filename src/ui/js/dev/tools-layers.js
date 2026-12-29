// BagBridge 3 — Layers tool (Capture One style): layer list, mask tools, AI masks, local adjustments (phase 6c).
// Written by Claude (the Qwen task ran out of tokens without output, see _dev/REVIEW_LOG.md).
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { icon } from "/js/icons.js";
import { el, slider, segmented, toggle, iconButton, toast, openMenu } from "/js/ui-kit.js";
import { registerTool, setToolActions } from "/js/tools.js";
import { registerShortcut, isMac } from "/js/shortcuts.js";
import { getSpace } from "/js/layout.js";
import * as dev from "/js/dev/session.js";
import { body } from "/js/dev/tools.js";
import * as L from "/js/dev/layers.js";
import { rangeControls, RANGE_DEF } from "/js/dev/color-range.js";
import { FILM_GROUPS } from "/js/dev/looks.js";
import { lumaControls, LR_DEF } from "/js/dev/luma-range.js";

const TOOLS = ["brush", "erase", "pen", "linear", "radial", "object"];
const AI_MODES = ["subject", "background", "sky", "person", "face"];
const AI_ICONS = { subject: "subject", background: "background", sky: "sky", person: "person", face: "face" };

function layersTool(c) {
  const list = el("div", { class: "lay-list" });
  const details = el("div", { class: "lay-details" });
  let shownFor = "";            // "<active id>|<tool>" the details were built for
  let ctl = null;               // controls of the details, refreshed without rebuilding
  const depth = { near: 0, far: 50 };

  setToolActions("dev.layers", [
    iconButton({ icon: "plus", title: t("lay.add"), onClick: () => { if (dev.current()) L.add(); } }),
    iconButton({ icon: "copy", title: t("lay.duplicate"), onClick: () => { const id = L.active(); if (id) L.duplicate(id); } }),
    iconButton({ icon: "trash", title: t("lay.delete"), onClick: () => { const id = L.active(); if (id) L.remove(id); } }),
  ]);

  function row(layer) {
    const id = layer.id, isActive = L.active() === id;
    // rename (2026-12-29): the list is rebuilt after every click, so the browser's dblclick never arrived; the edit box
    // is now part of the list state (kept across rebuilds), double click detected from the click times, or menu
    const name = renaming && renaming.id === id ? renaming.input : el("span", { class: "lay-name", title: t("lay.renameHint") }, layer.name);
    const stop = (fn) => (e) => { e && e.stopPropagation && e.stopPropagation(); fn(); };
    const r = el("div", { class: "lay-row" + (isActive ? " active" : "") + (L.isSelected(id) ? " picked" : "") + (layer.visible === false ? " hidden-layer" : ""), dataset: { id } },
      iconButton({ icon: layer.visible === false ? "eye-off" : "eye", title: t("lay.visible"), onClick: stop(() => L.update(id, { visible: layer.visible === false }, true)) }),
      maskThumb(layer),
      name,
      iconButton({ icon: "arrow-up", title: t("lay.moveUp"), onClick: stop(() => L.move(id, 1)) }),
      iconButton({ icon: "arrow-down", title: t("lay.moveDown"), onClick: stop(() => L.move(id, -1)) }));
    r.addEventListener("click", (e) => {
      if (renaming && renaming.id === id) return;
      const now = performance.now(), onName = !!e.target.closest(".lay-name");
      if (onName && lastClick.id === id && now - lastClick.t < 500) { lastClick = { id: null, t: 0 }; startRename(id); return; }
      lastClick = { id, t: now };
      L.pick(id, e.shiftKey ? "range" : (isMac ? e.metaKey : e.ctrlKey) ? "toggle" : "");
    });
    r.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openMenu({ x: e.clientX, y: e.clientY }, [
        { label: t("lay.rename"), onClick: () => startRename(id) },
        { label: t("lay.duplicate"), onClick: () => L.duplicate(id) },
        { label: t("lay.delete"), onClick: () => L.remove(id) },
      ]);
    });
    r.title = t("lay.multiHint");
    return r;
  }

  /** Mask preview (phase 9): white = where the layer acts; ◐ badge = limited to a colour range. Click: show the mask. */
  function maskThumb(layer) {
    const d = dev.current();
    const [W, H] = d ? d.meta.fullSize : [3, 2];
    const tw = 38, th = Math.max(14, Math.min(38, Math.round(tw * H / W)));
    const S = 48, data = L.effectiveMask(layer.id, S, true);
    const c = el("canvas", { class: "lay-thumb", width: String(tw), height: String(th), title: t("lay.showMask") });
    const tmp = document.createElement("canvas");
    tmp.width = S; tmp.height = S;
    const ctx = tmp.getContext("2d"), img = ctx.createImageData(S, S);
    for (let k = 0, j = 0; k < data.length; k++, j += 4) { const v = data[k]; img.data[j] = v; img.data[j + 1] = v; img.data[j + 2] = v; img.data[j + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    const out = c.getContext("2d");
    out.imageSmoothingEnabled = true;
    out.drawImage(tmp, 0, 0, tw, th);
    c.addEventListener("click", (e) => { e.stopPropagation(); L.setActive(layer.id); L.showMask(!L.maskShown()); });
    const wrap = el("span", { class: "lay-thumb-wrap" }, c);
    if (layer.colorRange && layer.colorRange.on) wrap.appendChild(el("span", { class: "lay-thumb-badge", title: t("lay.colorRange") }, "◐"));
    if (layer.lumaRange && layer.lumaRange.enabled) wrap.appendChild(el("span", { class: "lay-thumb-badge luma", title: t("lay.luma") }, "L"));
    if (layer.style) wrap.appendChild(el("span", { class: "lay-thumb-badge style", title: t("lay.styleOf", { name: layer.style.name || "" }) }, "S"));
    if (layer.film && layer.film.preset && layer.film.preset !== "none") wrap.appendChild(el("span", { class: "lay-thumb-badge film", title: t("lay.film") + ": " + t("dev.film." + layer.film.preset) }, "F"));
    return wrap;
  }

  let renaming = null;                         // {id, input} while a layer name is edited
  let lastClick = { id: null, t: 0 };
  function startRename(id) {
    const layer = L.list().find((l) => l.id === id);
    if (!layer) return;
    const input = el("input", { class: "input lay-rename", value: layer.name, maxlength: "80" });
    renaming = { id, input };
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      renaming = null;
      if (keep && v && v !== layer.name) L.rename(id, v); else buildList();
    };
    input.addEventListener("keydown", (k) => { if (k.key === "Enter") finish(true); if (k.key === "Escape") finish(false); k.stopPropagation(); });
    // a rebuild of the list moves the box: only a real loss of focus ends the edit
    input.addEventListener("blur", () => setTimeout(() => { if (!done && document.activeElement !== input) finish(true); }, 0));
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("pointerdown", (e) => e.stopPropagation());
    buildList();
    input.focus();
    input.select();
  }

  // Stacking order as in Capture One / Photoshop: the top layer first, the background always last.
  function buildList() {
    const bg = el("div", { class: "lay-row lay-bg" + (L.active() === null ? " active" : "") }, el("span", { class: "lay-name" }, t("lay.background")));
    bg.addEventListener("click", () => L.setActive(null));
    const editing = renaming && document.activeElement === renaming.input;
    list.replaceChildren(...L.list().slice().reverse().map(row), bg);
    if (editing && renaming) renaming.input.focus();
  }

  function buildDetails(id) {
    ctl = null;
    if (!id) {
      // background: quick AI layers (phase 9)
      const box = el("div", { class: "lay-ai lay-ai-new" });
      const go = async (mode) => {
        box.classList.add("busy");
        try { await L.newAiLayer(mode); } catch (e) { toast(e.message, "error"); } finally { box.classList.remove("busy"); }
      };
      box.append(el("div", { class: "dev-sub" }, t("lay.ai.newLayer")),
        el("div", { class: "lay-ai-grid" }, ...AI_MODES.map((m) => el("button", { class: "btn lay-new-btn", onclick: () => go(m) },
          icon(AI_ICONS[m], 16), el("span", null, t("lay.ai." + m))))),
        el("div", { class: "lay-ai-grid lay-luma-new" }, ...["shadows", "midtones", "highlights"].map((m) =>
          el("button", { class: "btn lay-new-btn", title: t("lay.luma.newHint"), onclick: () => L.addLumaLayer(m) }, icon(m, 16), el("span", null, t("lay.luma." + m))))));
      details.replaceChildren(el("div", { class: "dev-note muted" }, t("lay.hintBackground")), box);
      return;
    }
    const layer = L.list().find((l) => l.id === id);
    const tool = L.maskTool();
    const parts = [];
    let sAmt = null;
    if (layer && layer.style) {
      // style layer: its strength (= the layer opacity) right at the top
      sAmt = slider({ label: t("lay.styleAmount"), min: 0, max: 100, step: 1, value: layer.opacity ?? 100, defaultValue: 100,
        format: (v) => Math.round(v) + " %", onInput: (v) => L.update(id, { opacity: v }, false), onChange: (v) => L.update(id, { opacity: v }, true) });
      parts.push(el("div", { class: "dev-note lay-style-note" }, t("lay.styleNote", { name: layer.style.name || layer.name })), sAmt.el);
    }
    parts.push(el("div", { class: "dev-sub" }, t("lay.mask")));
    parts.push(segmented({ items: TOOLS.map((v) => ({ value: v, label: t("lay.tool." + v) })), value: tool, onChange: (v) => L.setMaskTool(v) }).el);
    parts.push(el("div", { class: "dev-note muted" }, t("lay.toolHint." + tool)));
    if (tool === "brush" || tool === "erase") {
      const b = L.brush();
      const mk = (key, label, min, max, def, fmt) => slider({ label: t(label), min, max, step: 1, value: b[key], defaultValue: def, format: fmt,
        onInput: (v) => L.setBrush({ [key]: v }), onChange: (v) => L.setBrush({ [key]: v }) }).el;
      parts.push(mk("size", "lay.brush.size", 2, 600, 80, (v) => Math.round(v) + " px"),
        mk("hardness", "lay.brush.hardness", 0, 100, 50, (v) => String(Math.round(v))),
        mk("flow", "lay.brush.flow", 1, 100, 100, (v) => String(Math.round(v))));
    }
    if (tool === "pen") {
      const b = L.brush();
      parts.push(slider({ label: t("lay.pen.feather"), min: 0, max: 200, step: 1, value: b.penFeather ?? 3, defaultValue: 3,
        format: (v) => Math.round(v) + " px", onInput: (v) => L.setBrush({ penFeather: v }), onChange: (v) => L.setBrush({ penFeather: v }) }).el,
        segmented({ items: ["replace", "add", "subtract", "intersect"].map((v) => ({ value: v, label: t("lay.combine." + v) })),
          value: L.combine(), onChange: (v) => L.setCombine(v) }).el);
    }
    parts.push(el("div", { class: "dev-row dev-buttons" },
      el("button", { class: "btn", onclick: () => L.maskFill(id) }, t("lay.fill")),
      el("button", { class: "btn", onclick: () => L.maskClear(id) }, t("lay.clear")),
      el("button", { class: "btn", onclick: () => L.clearGradients(id) }, t("lay.clearGradients")),
      el("button", { class: "btn", title: t("lay.rasterizeHint"), onclick: () => L.rasterize(id) }, t("lay.rasterize"))));
    // parametric gradients: list, selection, feather of the selected radial
    const grads = el("div", { class: "lay-grads" });
    const gradFeather = slider({ label: t("lay.grad.feather"), min: 1, max: 100, step: 1, value: 50, defaultValue: 50,
      format: (v) => Math.round(v) + " %",
      onInput: (v) => { const i = L.selectedGradient(); if (i >= 0) L.patchGradient(id, i, { feather: v / 100 }, false); },
      onChange: (v) => { const i = L.selectedGradient(); if (i >= 0) L.patchGradient(id, i, { feather: v / 100 }, true); } });
    const buildGrads = () => {
      const gs = L.gradients(id), sel = L.selectedGradient();
      let nl = 0, nr = 0;
      grads.replaceChildren(...gs.map((g, i) => {
        const label = g.type === "radial" ? t("lay.grad.radial", { n: ++nr }) : t("lay.grad.linear", { n: ++nl });
        const row = el("div", { class: "lay-grad" + (i === sel ? " sel" : "") }, el("span", {}, label),
          iconButton({ icon: "trash", title: t("lay.grad.remove"), onClick: (e) => { e && e.stopPropagation && e.stopPropagation(); L.removeGradient(id, i); } }));
        row.addEventListener("click", () => { L.selectGradient(i === sel ? -1 : i); if (tool !== "linear" && tool !== "radial") L.setMaskTool(g.type === "radial" ? "radial" : "linear"); });
        return row;
      }));
      const g = sel >= 0 ? gs[sel] : null;
      gradFeather.el.hidden = !(g && g.type === "radial");
      if (g && g.type === "radial") gradFeather.set(Math.round((g.feather ?? 0.5) * 100));
      gradSub.hidden = !gs.length;
    };
    const gradSub = el("div", { class: "dev-sub" }, t("lay.grad.title"));
    parts.push(gradSub, grads, gradFeather.el, el("div", { class: "dev-note muted lay-grad-hint" }, t("lay.grad.hint")));
    buildGrads();
    const inv = toggle({ label: t("lay.invert"), value: !!layer.inverted, onChange: (v) => L.update(id, { inverted: v }, true) });
    const show = toggle({ label: t("lay.showMask"), value: L.maskShown(), onChange: (v) => L.showMask(v) });
    const op = slider({ label: t("lay.opacity"), min: 0, max: 100, step: 1, value: layer.opacity ?? 100, defaultValue: 100,
      format: (v) => Math.round(v) + " %", onInput: (v) => L.update(id, { opacity: v }, false), onChange: (v) => L.update(id, { opacity: v }, true) });
    parts.push(inv.el, show.el, op.el);
    // colour range (phase 9): limit the layer to a colour, refine a layer made from the Colour Editor
    parts.push(el("div", { class: "dev-sub" }, t("lay.colorRange")));
    const crGet = () => (L.list().find((l) => l.id === id) || {}).colorRange || null;
    const crBox = el("div", { class: "lay-cr" });
    const rc = rangeControls(() => crGet() || RANGE_DEF, (r, commit) => L.update(id, { colorRange: { ...r, on: true } }, commit));
    const crOn = toggle({ label: t("lay.colorRangeOn"), value: !!(crGet() && crGet().on), onChange: (v) => {
      L.update(id, { colorRange: { ...RANGE_DEF, ...(crGet() || {}), on: v } }, true);
      crBox.hidden = !v;
    } });
    crBox.append(rc.el);
    crBox.hidden = !(crGet() && crGet().on);
    parts.push(crOn.el, crBox);
    // luminosity range (phase 9, 2.x lumaRange): limit the layer to shadows, midtones, highlights…
    parts.push(el("div", { class: "dev-sub" }, t("lay.luma")));
    const lrGet = () => (L.list().find((l) => l.id === id) || {}).lumaRange || null;
    const lrBox = el("div", { class: "lay-lr" });
    const lc = lumaControls(() => lrGet() || LR_DEF, (r, commit) => L.update(id, { lumaRange: { ...r, enabled: true } }, commit));
    const lrOn = toggle({ label: t("lay.lumaOn"), value: !!(lrGet() && lrGet().enabled), onChange: (v) => {
      L.update(id, { lumaRange: { ...LR_DEF, ...(lrGet() || {}), enabled: v } }, true);
      lrBox.hidden = !v;
    } });
    lrBox.append(lc.el);
    lrBox.hidden = !(lrGet() && lrGet().enabled);
    parts.push(lrOn.el, lrBox);
    // refine (phase 9): server-side operations on the mask (gradients are baked into the raster)
    parts.push(el("div", { class: "dev-sub" }, t("lay.refine")));
    const amt = { v: 8 };
    const refBox = el("div", { class: "lay-refine" });
    const runRef = async (op) => {
      refBox.classList.add("busy");
      try { await L.refineMask(id, op, op === "contrast" ? amt.v * 4 : amt.v); } catch (e) { toast(e.message, "error"); } finally { refBox.classList.remove("busy"); }
    };
    refBox.append(
      slider({ label: t("lay.refine.amount"), min: 1, max: 100, step: 1, value: amt.v, defaultValue: 8, format: (v) => Math.round(v) + " px", onChange: (v) => { amt.v = v; } }).el,
      el("div", { class: "lay-refine-grid" }, ...["expand", "contract", "feather", "smooth", "contrast", "refine"].map((op) =>
        el("button", { class: "btn" + (op === "refine" ? " primary" : ""), title: t("lay.refine." + op + "Hint"), onclick: () => runRef(op) }, t("lay.refine." + op)))));
    parts.push(refBox);
    // combine with another layer's mask (phase 9)
    const others = L.list().filter((l) => l.id !== id);
    if (others.length) {
      parts.push(el("div", { class: "dev-sub" }, t("lay.combineWith")));
      const pickL = el("select", { class: "select" }, ...others.map((l) => el("option", { value: l.id }, l.name)));
      parts.push(el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("lay.combineLayer")), pickL),
        el("div", { class: "lay-combine-btns" }, ...["add", "subtract", "intersect"].map((m) =>
          el("button", { class: "btn", onclick: () => L.combineWith(id, pickL.value, m) }, t("lay.combine." + m)))),
        el("div", { class: "dev-note muted" }, t("lay.combineHint")));
    }
    // AI
    parts.push(el("div", { class: "dev-sub" }, t("lay.ai")));
    parts.push(segmented({ items: ["replace", "add", "subtract", "intersect"].map((v) => ({ value: v, label: t("lay.combine." + v) })),
      value: L.combine(), onChange: (v) => L.setCombine(v) }).el);
    const aiBox = el("div", { class: "lay-ai" });
    const run = async (fn) => {
      aiBox.classList.add("busy");
      try { await fn(); } catch (e) { toast(e.message, "error"); } finally { aiBox.classList.remove("busy"); }
    };
    aiBox.append(
      el("div", { class: "lay-ai-grid" }, ...AI_MODES.map((m) =>
        el("button", { class: "btn", onclick: () => run(() => L.aiMask(id, m, L.combine())) }, t("lay.ai." + m)))),
      el("div", { class: "dev-note muted" }, t("lay.ai.skyHint")),
      slider({ label: t("lay.depth.near"), min: 0, max: 100, step: 1, value: depth.near, defaultValue: 0, format: (v) => String(Math.round(v)), onChange: (v) => { depth.near = v; } }).el,
      slider({ label: t("lay.depth.far"), min: 0, max: 100, step: 1, value: depth.far, defaultValue: 50, format: (v) => String(Math.round(v)), onChange: (v) => { depth.far = v; } }).el,
      el("button", { class: "btn", onclick: () => run(() => L.depthMask(id, depth.near, depth.far, L.combine())) }, t("lay.depth.apply")));
    parts.push(aiBox);
    // local adjustments
    parts.push(el("div", { class: "dev-sub" }, t("lay.adjust")));
    const adj = L.ADJUST.map((a) => [a.key, slider({ label: t(a.label), min: a.min, max: a.max, step: a.step, value: L.getAdjust(id, a.key), defaultValue: a.def,
      format: a.step < 1 ? (v) => Number(v).toFixed(2) : (v) => String(Math.round(v)),
      onInput: (v) => L.setAdjust(id, a.key, v, false), onChange: (v) => L.setAdjust(id, a.key, v, true) })]);
    parts.push(...adj.map(([, s]) => s.el));
    // film simulation on this layer (phase 9)
    parts.push(el("div", { class: "dev-sub" }, t("lay.film")));
    const fGet = () => (L.list().find((l) => l.id === id) || {}).film || { preset: "none", intensity: 100 };
    const fSel = el("select", { class: "select lay-film-select" }, el("option", { value: "none" }, t("dev.film.none")),
      ...Object.entries(FILM_GROUPS).map(([g, ids]) => el("optgroup", { label: t("dev.filmGroup." + g) },
        ...ids.map((f) => el("option", { value: f }, t("dev.film." + f))))));
    fSel.value = fGet().preset || "none";
    fSel.addEventListener("change", () => L.setFilm(id, { preset: fSel.value }, true));
    const fAmt = slider({ label: t("dev.film.intensity"), min: 0, max: 100, step: 1, value: fGet().intensity ?? 100, defaultValue: 100,
      format: (v) => String(Math.round(v)), onInput: (v) => L.setFilm(id, { intensity: v }, false), onChange: (v) => L.setFilm(id, { intensity: v }, true) });
    parts.push(el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("lay.filmPreset")), fSel), fAmt.el);
    ctl = { id, buildGrads, inv, show, op, sAmt, adj, rc, crOn, crBox, crGet, fSel, fAmt, fGet, lc, lrOn, lrBox, lrGet };
    details.replaceChildren(...parts);
  }

  function refresh(force = false) {
    if (!dev.current()) return;
    buildList();
    const id = L.active(), key = `${id}|${L.maskTool()}`;
    if (force || key !== shownFor || !ctl) { shownFor = key; buildDetails(id); return; }
    const layer = L.list().find((l) => l.id === id);
    if (!layer) return;
    ctl.inv.set(!!layer.inverted);
    ctl.buildGrads();
    ctl.show.set(L.maskShown());
    ctl.op.set(layer.opacity ?? 100);
    if (ctl.sAmt) ctl.sAmt.set(layer.opacity ?? 100);
    for (const [k, s] of ctl.adj) s.set(L.getAdjust(id, k));
    const cr = ctl.crGet();
    ctl.crOn.set(!!(cr && cr.on));
    ctl.crBox.hidden = !(cr && cr.on);
    ctl.rc.refresh();
    const lr = ctl.lrGet();
    ctl.lrOn.set(!!(lr && lr.enabled));
    ctl.lrBox.hidden = !(lr && lr.enabled);
    ctl.lc.refresh();
    const f = ctl.fGet();
    if (document.activeElement !== ctl.fSel) ctl.fSel.value = f.preset || "none";
    ctl.fAmt.set(f.intensity ?? 100);
  }

  let raf = 0, forceNext = false;
  const later = (force) => { forceNext = forceNext || force; if (!raf) raf = requestAnimationFrame(() => { raf = 0; const f = forceNext; forceNext = false; refresh(f); }); };
  bus.on("dev:layers", () => later(false));
  bus.on("dev:loaded", () => later(true));
  bus.on("dev:settings", ({ patch }) => { if (!patch) later(true); else if ("layers" in patch) later(false); });
  body(c, (b) => b.append(list, details));
  later(true);
}

export function registerLayerTools() {
  registerTool({ id: "dev.layers", tab: "layers", title: "dev.layers", order: 10, render: layersTool });
  // brush size: [ and ] (Shift + wheel in the viewer)
  const smaller = () => { if (!dev.current()) return false; L.setBrush({ size: Math.max(2, Math.round(L.brush().size / 1.2)) }); };
  const bigger = () => { if (!dev.current()) return false; L.setBrush({ size: Math.min(600, Math.round(L.brush().size * 1.2)) }); };
  // Italian keyboards type [ and ] with Alt (Option): both forms
  for (const pre of ["", "alt+"]) {
    registerShortcut(pre + "bracketleft", smaller, { description: t("lay.brush.smaller") });
    registerShortcut(pre + "bracketright", bigger, { description: t("lay.brush.bigger") });
  }
  // Cmd/Ctrl+I: invert the masks of the selected layers (Cmd/Ctrl-click and Shift-click select more of them)
  registerShortcut("mod+i", () => {
    if (getSpace() !== "develop" || !dev.current()) return false;
    const ids = L.selectedIds();
    if (!ids.length) return false;
    L.invertMasks(ids);
  }, { description: t("lay.invertSelected") });
  registerShortcut("m", () => { if (!dev.current()) return false; L.showMask(!L.maskShown()); }, { description: t("lay.showMask") });
}
