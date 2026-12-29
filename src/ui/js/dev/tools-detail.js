// BagBridge 3 — phase 6b tools: Sharpening, Noise reduction (Details tab), Clarity (Exposure tab), Lens correction,
// Keystone, Crop & rotation (Lens tab). Qwen draft, reviewed by Claude (see _dev/REVIEW_LOG.md).
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, select, toggle, toast } from "/js/ui-kit.js";
import { registerTool } from "/js/tools.js";
import * as dev from "/js/dev/session.js";
import { bound, body, resetAction, track, getPath, setPath } from "/js/dev/tools.js";
import { setAspect, setAngle, rotate90, resetCrop, outputSize, setPixelSize, swapAspect } from "/js/dev/cropops.js";
import { getState, setState } from "/js/state.js";
import * as Upright from "/js/dev/upright.js";
import { applyUpright } from "/js/dev/autoupright.js";
import { gridWhileDragging } from "/js/dev/crop-tool.js";
const withGrid = (s) => { gridWhileDragging(s); return s; };

export function registerDetailTools() {
  // ------------------------------------------------------------------ sharpen
  registerTool({ id: "dev.sharpen", tab: "details", title: "dev.sharpen", order: 10, render(c) {
    body(c, (b) => b.append(
      bound("sharpen.amount", "dev.sharpen.amount", { min: 0, max: 500, step: 1, def: 100 }),
      bound("sharpen.radius", "dev.sharpen.radius", { min: 0.3, max: 2.5, step: 0.1, def: 0.8, format: (v) => Number(v).toFixed(1) + " px" }),
      bound("sharpen.threshold", "dev.sharpen.threshold", { min: 0, max: 10, step: 0.1, def: 1, format: (v) => Number(v).toFixed(1) }),
      bound("sharpen.halo", "dev.sharpen.halo", { min: 0, max: 100, def: 0 }),
    ));
    resetAction("dev.sharpen", ["sharpen"], {
      sharpen: { amount: 100, radius: 0.8, threshold: 1, halo: 0 },
    });
  } });

  // ------------------------------------------------------------------ noise
  registerTool({ id: "dev.noise", tab: "details", title: "dev.noise", order: 20, render(c) {
    body(c, (b) => b.append(
      bound("denoise.luma", "dev.noise.luma", { min: 0, max: 100, def: 0 }),
      bound("denoise.lumaDetail", "dev.noise.lumaDetail", { min: 0, max: 100, def: 50 }),
      bound("denoise.chroma", "dev.noise.chroma", { min: 0, max: 100, def: 25 }),
      bound("denoise.chromaDetail", "dev.noise.chromaDetail", { min: 0, max: 100, def: 50 }),
    ));
    resetAction("dev.noise", ["denoise"], {
      denoise: { luma: 0, lumaDetail: 50, chroma: 25, chromaDetail: 50 },
    });
  } });

  // ------------------------------------------------------------------ clarity
  registerTool({ id: "dev.clarity", tab: "exposure", title: "dev.clarity", order: 35, render(c) {
    body(c, (b) => b.append(
      bound("clarity", "dev.clarity.clarity", { min: -100, max: 100 }),
      bound("structure", "dev.clarity.structure", { min: -100, max: 100 }),
    ));
    resetAction("dev.clarity", ["clarity", "structure"], { clarity: 0, structure: 0 });
  } });

  // ------------------------------------------------------------------ lens
  registerTool({ id: "dev.lens", tab: "lens", title: "dev.lens", order: 10, render(c) {
    const nameSpan = el("span", { class: "dev-lens-name" });
    const profileRow = el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.lens.profile")), nameSpan);

    const autoBtn = el("button", { class: "btn" }, t("dev.lens.auto"));
    const chooseBtn = el("button", { class: "btn" }, t("dev.lens.choose"));
    const buttonsRow = el("div", { class: "dev-row dev-buttons" }, autoBtn, chooseBtn);

    const input = el("input", { class: "input", type: "search", placeholder: t("dev.lens.search") });
    const list = el("div", { class: "dev-lens-list" });
    const searchBox = el("div", { class: "dev-lens-search", hidden: true }, input, list);
    let debounceTimer = null;

    const search = async () => {
      const q = input.value.trim();
      list.replaceChildren();
      try {
        const r = await api("/api/develop/lenses?q=" + encodeURIComponent(q));
        const lenses = r.lenses || [];
        if (lenses.length === 0) {
          list.appendChild(el("div", { class: "dev-note muted" }, t("dev.lens.noResults")));
        } else {
          for (const l of lenses.slice(0, 100)) {
            const btn = el("button", { class: "dev-lens-item" }, l.name);
            btn.addEventListener("click", async () => {
              try {
                const p = await api("/api/develop/lens/profile?id=" + encodeURIComponent(l.id) + "&path=" + encodeURIComponent(dev.current().path));
                dev.set({ lens: { ...(dev.get("lens") || {}), enabled: true, auto: false, profile: p.profile.id, profileName: p.profile.name, distortion: p.profile.distortion, vignette: p.profile.vignette, ca: p.profile.ca } }, true);
                searchBox.hidden = true;
              } catch (e) { toast(e.message, "error"); }
            });
            list.appendChild(btn);
          }
        }
      } catch (e) { toast(e.message, "error"); }
    };

    input.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(search, 200);
    });

    chooseBtn.addEventListener("click", () => {
      searchBox.hidden = !searchBox.hidden;
      if (!searchBox.hidden) { input.value = ""; input.focus(); search(); }
    });

    autoBtn.addEventListener("click", async () => {
      try {
        const r = await api("/api/develop/lens/match?path=" + encodeURIComponent(dev.current().path));
        const p = r.match;
        if (!p) { toast(t("dev.lens.notFound"), "info"); return; }
        dev.set({ lens: { ...(dev.get("lens") || {}), enabled: true, auto: true, profile: p.id, profileName: p.name, distortion: p.distortion, vignette: p.vignette, ca: p.ca } }, true);
      } catch (e) { toast(e.message, "error"); }
    });

    const enabledToggle = toggle({
      label: t("dev.lens.enabled"),
      value: false,
      onChange: (v) => setPath("lens.enabled", v, true),
    });
    track(["lens.enabled"], () => { enabledToggle.set(getPath("lens.enabled") ?? false); });

    body(c, (b) => {
      b.append(profileRow, buttonsRow, searchBox, enabledToggle.el,
        bound("lens.distortion", "dev.lens.distortion", { min: -100, max: 100, step: 0.5, format: (v) => Number(v).toFixed(1) }),
        bound("lens.vignette", "dev.lens.vignette", { min: 0, max: 90, step: 0.5, format: (v) => Number(v).toFixed(1) }),
        bound("lens.ca", "dev.lens.ca", { min: -50, max: 50, step: 0.5, format: (v) => Number(v).toFixed(1) }),
      );
      track(["lens.profileName"], () => { nameSpan.textContent = getPath("lens.profileName") || t("dev.lens.none"); });
    });
    resetAction("dev.lens", ["lens"], {
      lens: { enabled: false, auto: false, profile: "", profileName: "", distortion: 0, vignette: 0, ca: 0 },
    });
  } });

  // ------------------------------------------------------------------ keystone
  registerTool({ id: "dev.keystone", tab: "lens", title: "dev.keystone", order: 20, render(c) {
    const autoScaleToggle = toggle({
      label: t("dev.keystone.autoScale"),
      value: true,
      onChange: (v) => setPath("geometry.autoScale", v, true),
    });
    track(["geometry.autoScale"], () => { autoScaleToggle.set(getPath("geometry.autoScale") ?? true); });
    // guided perspective (phase 9): lines drawn in the viewer → keystone and rotation solved
    const guideBtn = el("button", { class: "btn primary" }, t("dev.keystone.guides"));
    guideBtn.addEventListener("click", () => (Upright.isActive() ? Upright.stop() : Upright.start()));
    const clearBtn = el("button", { class: "btn" }, t("dev.keystone.clearGuides"));
    clearBtn.addEventListener("click", () => Upright.clearGuides());
    const guideNote = el("div", { class: "dev-note muted" });
    const syncGuides = () => {
      const gs = (getPath("geometry.guides") || []);
      guideNote.textContent = gs.length ? t("dev.keystone.guidesN", { n: gs.length }) : t("dev.keystone.guidesHint");
      guideBtn.textContent = t(Upright.isActive() ? "up.done" : "dev.keystone.guides");
    };
    track(["geometry.guides"], syncGuides);
    bus.on("upright:active", syncGuides);
    const rotate = bound("geometry.rotate", "dev.keystone.rotate", { min: -45, max: 45, step: 0.05, format: (v) => Number(v).toFixed(2) + "°" });
    gridWhileDragging(rotate);
    // automatic upright (phase 9): Auto / Level / Vertical / Full, Off resets
    const autoRow = el("div", { class: "up-auto" }, ...["off", "auto", "level", "vertical", "full"].map((m) =>
      el("button", { class: "btn", dataset: { mode: m }, title: t("up.auto." + m + "Hint"), onclick: (e) => {
        const r = applyUpright(m);
        if (!r) toast(t("up.auto.none"), "info", 6000);
        else if (m !== "off") toast((r.fallback === "level" && m !== "auto" && m !== "level" ? t("up.auto.onlyLevel") + " · " : "")
          + t("up.auto.done", { v: Math.round(r.vertical * 10) / 10, h: Math.round(r.horizontal * 10) / 10, r: (+r.rotate).toFixed(2) }), "info");
        e.currentTarget.blur();
      } }, t("up.auto." + m))));
    const syncAuto = () => { const m = getPath("geometry.upright") || "off"; for (const b of autoRow.children) b.classList.toggle("on", b.dataset.mode === m); };
    track(["geometry"], syncAuto);

    body(c, (b) => b.append(
      el("div", { class: "dev-sub" }, t("up.auto")), autoRow,
      el("div", { class: "dev-sub" }, t("up.manual")),
      el("div", { class: "dev-row dev-buttons" }, guideBtn, clearBtn),
      guideNote,
      withGrid(bound("geometry.vertical", "dev.keystone.vertical", { min: -100, max: 100 })),
      withGrid(bound("geometry.horizontal", "dev.keystone.horizontal", { min: -100, max: 100 })),
      rotate,
      bound("geometry.aspect", "dev.keystone.aspect", { min: -100, max: 100 }),
      bound("geometry.scale", "dev.keystone.scale", { min: 50, max: 200, def: 100, format: (v) => Math.round(v) + " %" }),
      bound("geometry.offsetX", "dev.keystone.offsetX", { min: -100, max: 100 }),
      bound("geometry.offsetY", "dev.keystone.offsetY", { min: -100, max: 100 }),
      autoScaleToggle.el,
    ));
    resetAction("dev.keystone", ["geometry"], {
      geometry: { vertical: 0, horizontal: 0, rotate: 0, aspect: 0, scale: 100, offsetX: 0, offsetY: 0, autoScale: true, guides: [] },
    });
  } });

  // ------------------------------------------------------------------ crop
  registerTool({ id: "dev.crop", tab: "lens", title: "dev.crop", order: 30, render(c) {
    // formats (phase 9): named presets, the user's own ratios (saved in the UI state) and a custom entry
    const PRESETS = [["free"], ["original"], ["1:1", "dev.aspect.square"], ["4:5", "dev.aspect.social"], ["5:4"], ["3:2"], ["2:3"],
      ["4:3"], ["3:4"], ["5:7"], ["7:5"], ["16:9"], ["9:16"], ["2:1"], ["1.4142:1", "dev.aspect.iso"], ["1:1.4142", "dev.aspect.isoV"],
      ["1.85:1", "dev.aspect.cinema"], ["2.39:1", "dev.aspect.scope"], ["65:24", "dev.aspect.pano"]];
    const userRatios = () => (getState("crop.userAspects", []) || []).filter((x) => /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(x));
    const label = (id, key) => id === "free" || id === "original" ? t("dev.aspect." + id) : key ? `${id.replace(".4142", ",414")} · ${t(key)}` : id;
    const aspectSelect = select({ items: [], value: "free", onChange: (v) => {
      if (v === "custom") { customRow.hidden = false; aspectSelect.set(getPath("crop.aspect") || "free"); cw.focus(); return; }
      setAspect(v);
    } });
    function fillAspects() {
      const cur = getPath("crop.aspect") || "free";
      const known = new Set(PRESETS.map((p) => p[0]));
      const own = userRatios().filter((x) => !known.has(x));
      const opts = [...PRESETS.map(([id, key]) => ({ value: id, label: label(id, key) })), ...own.map((id) => ({ value: id, label: `${id} · ${t("dev.aspect.mine")}` }))];
      if (!known.has(cur) && !own.includes(cur)) opts.push({ value: cur, label: cur });
      opts.push({ value: "custom", label: t("dev.aspect.custom") });
      aspectSelect.el.replaceChildren(...opts.map((o) => el("option", { value: o.value }, o.label)));
      aspectSelect.set(cur);
    }
    track(["crop.aspect"], fillAspects);
    const swapBtn = el("button", { class: "btn crop-swap", title: t("dev.crop.swap") }, "⇄");
    swapBtn.addEventListener("click", () => swapAspect());
    // custom ratio W:H (decimals allowed), optionally saved in the list
    const cw = el("input", { class: "input crop-num", type: "number", min: "0.01", step: "0.01", placeholder: "W" });
    const ch = el("input", { class: "input crop-num", type: "number", min: "0.01", step: "0.01", placeholder: "H" });
    const useRatio = el("button", { class: "btn" }, t("dev.crop.apply"));
    const saveRatio = el("button", { class: "btn" }, t("dev.crop.saveRatio"));
    const ratioOf = () => { const a = Number(cw.value), b = Number(ch.value); return a > 0 && b > 0 ? `${+a.toFixed(4)}:${+b.toFixed(4)}` : null; };
    useRatio.addEventListener("click", () => { const r = ratioOf(); if (r) setAspect(r); else toast(t("dev.crop.badRatio"), "warning"); });
    saveRatio.addEventListener("click", () => {
      const r = ratioOf();
      if (!r) { toast(t("dev.crop.badRatio"), "warning"); return; }
      setState("crop.userAspects", [...new Set([...userRatios(), r])].slice(-12));
      setAspect(r);
      fillAspects();
    });
    const customRow = el("div", { class: "dev-row crop-custom", hidden: true }, cw, el("span", { class: "muted crop-x" }, ":"), ch, useRatio, saveRatio);
    // exact size in pixels
    const pw = el("input", { class: "input crop-num", type: "number", min: "1", step: "1", placeholder: t("dev.crop.width") });
    const ph = el("input", { class: "input crop-num", type: "number", min: "1", step: "1", placeholder: t("dev.crop.height") });
    const applyPx = el("button", { class: "btn" }, t("dev.crop.apply"));
    applyPx.addEventListener("click", () => {
      const W = Number(pw.value), H = Number(ph.value);
      if (!(W >= 1 && H >= 1)) { toast(t("dev.crop.badPx"), "warning"); return; }
      const got = setPixelSize(W, H);
      if (got && (got.w < W - 1 || got.h < H - 1)) toast(t("dev.crop.pxMax", { w: got.w, h: got.h }), "info", 6000);
    });
    const pxRow = el("div", { class: "dev-row crop-px" }, el("span", { class: "dev-label" }, t("dev.crop.pixels")), pw, el("span", { class: "muted crop-x" }, "×"), ph, applyPx);

    const angleSlider = bound("crop.angle", "dev.crop.angle", { min: -45, max: 45, step: 0.05, format: (v) => Number(v).toFixed(2) + "°" });

    gridWhileDragging(angleSlider);
    const lineBtn = el("button", { class: "btn" }, t("dev.crop.drawLine"));
    lineBtn.title = t("dev.crop.drawLineHint");
    lineBtn.addEventListener("click", () => bus.emit("cursor:set", "straighten"));
    const lineRow = el("div", { class: "dev-row dev-buttons" }, lineBtn);
    const rotLeftBtn = el("button", { class: "btn" }, t("dev.crop.rotLeft"));
    const rotRightBtn = el("button", { class: "btn" }, t("dev.crop.rotRight"));
    const resetBtn = el("button", { class: "btn" }, t("dev.crop.reset"));
    rotLeftBtn.addEventListener("click", () => rotate90(-1));
    rotRightBtn.addEventListener("click", () => rotate90(1));
    resetBtn.addEventListener("click", () => resetCrop());
    const buttonsRow = el("div", { class: "dev-row dev-buttons" }, rotLeftBtn, rotRightBtn, resetBtn);

    const sizeNote = el("div", { class: "dev-note muted" });
    const hintNote = el("div", { class: "dev-note muted" }, t("dev.crop.hint"));

    const updateSize = () => {
      const s = outputSize();
      if (!s) { sizeNote.textContent = ""; return; }
      const dpi = Number(getPath("crop.dpi")) || 300, cm = (px) => (px / dpi * 2.54).toFixed(1).replace(".", ",");
      sizeNote.textContent = t("dev.crop.sizeFull", { w: s.w, h: s.h, mp: (s.w * s.h / 1e6).toFixed(1).replace(".", ","), cw: cm(s.w), ch: cm(s.h), dpi });
      if (document.activeElement !== pw && document.activeElement !== ph) { pw.placeholder = String(s.w); ph.placeholder = String(s.h); }
    };
    bus.on("dev:loaded", updateSize);
    bus.on("dev:settings", updateSize);

    body(c, (b) => b.append(
      el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t("dev.crop.aspect")), el("div", { class: "crop-aspect" }, aspectSelect.el, swapBtn)),
      customRow,
      pxRow,
      angleSlider,
      lineRow,
      buttonsRow,
      sizeNote,
      hintNote,
    ));
    resetAction("dev.crop", ["crop"], {
      crop: { x: 0, y: 0, w: 1, h: 1, angle: 0, rot90: 0, aspect: "free", dpi: 300 },
    });
  } });
}
