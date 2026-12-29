// BagBridge 3 — batch rename dialog (Qwen; presets, method switch, labels and re-selection fixed in review).
import { api } from "/js/api.js";
import { getState, setState } from "/js/state.js";
import { t } from "/js/i18n.js";
import { el, select, segmented, toggle, iconButton, dialog, toast } from "/js/ui-kit.js";
import { refresh, getItem, select as storeSelect, LABELS } from "/js/lib/store.js";
import { ensureVisible } from "/js/lib/grid.js";

const DEFAULT_OPTIONS = {
  method: "tokens",
  format: "{job}_{counter}",
  jobName: "",
  counterStart: 1,
  counterStep: 1,
  counterDigits: 3,
  findText: "",
  replaceText: "",
  caseSensitive: false,
  useRegex: false,
  applyReplaceAfter: false,
  caseMode: "keep",
  spaceMode: "keep",
  extCase: "keep",
  sortOrder: "current",
  labelNames: {}
};

export function openRenameDialog(paths) {
  const options = { ...JSON.parse(JSON.stringify(DEFAULT_OPTIONS)), ...(getState("rename.last", {}) || {}) };
  const OPTION_KEYS = Object.keys(DEFAULT_OPTIONS).filter((k) => k !== "labelNames");
  const labelNames = Object.fromEntries(LABELS.map((id) => [id, t("lib.label." + id)]));
  let presets = { builtin: [], user: [] };
  let reqCounter = 0;
  let previewTimer = null;

  const formatInput = el("input", { class: "input rn-format", type: "text", value: options.format });
  const jobInput = el("input", { class: "input rn-job", type: "text", value: options.jobName });
  const counterStartInput = el("input", { class: "input rn-counterStart", type: "number", value: options.counterStart });
  const counterStepInput = el("input", { class: "input rn-counterStep", type: "number", value: options.counterStep });
  const counterDigitsInput = el("input", { class: "input rn-counterDigits", type: "number", value: options.counterDigits });
  const findInput = el("input", { class: "input rn-find", type: "text", value: options.findText });
  const replaceInput = el("input", { class: "input rn-replace", type: "text", value: options.replaceText });
  const caseToggle = toggle({ label: t("rn.caseSensitive"), value: options.caseSensitive });
  const regexToggle = toggle({ label: t("rn.regex"), value: options.useRegex });
  const applyAfterToggle = toggle({ label: t("rn.applyAfter"), value: options.applyReplaceAfter });
  const caseSelect = select({ items: [{value:"keep",label:t("rn.case.keep")},{value:"lower",label:t("rn.case.lower")},{value:"upper",label:t("rn.case.upper")},{value:"title",label:t("rn.case.title")}], value: options.caseMode });
  const spaceSelect = select({ items: [{value:"keep",label:t("rn.space.keep")},{value:"underscore",label:t("rn.space.underscore")},{value:"dash",label:t("rn.space.dash")},{value:"remove",label:t("rn.space.remove")}], value: options.spaceMode });
  const extSelect = select({ items: [{value:"keep",label:t("rn.ext.keep")},{value:"lower",label:t("rn.ext.lower")},{value:"upper",label:t("rn.ext.upper")}], value: options.extCase });
  const orderSelect = select({ items: [{value:"current",label:t("rn.order.current")},{value:"name",label:t("rn.order.name")},{value:"captured",label:t("rn.order.captured")}], value: options.sortOrder });

  const presetSelect = el("select", { class: "select rn-preset" });
  const savePresetBtn = iconButton({ icon: "plus", title: t("rn.savePreset"), onClick: () => savePreset() });
  const deletePresetBtn = iconButton({ icon: "trash", title: t("rn.deletePreset"), onClick: () => deletePreset() });
  deletePresetBtn.style.display = "none";

  const methodSeg = segmented({ items: [{value:"tokens",label:t("rn.method.tokens")},{value:"replace",label:t("rn.method.replace")}], value: options.method });

  const tokens = ["name","job","counter","folder","date","year","month","day","time","today","rating","label","camera","lens","iso","focal","aperture","ext"];
  const tokenRow = el("div", { class: "rn-tokens" });
  for (const tok of tokens) {
    const tokBtn = el("button", { class: "rn-token", type: "button", title: t(`rn.tok.${tok}`) }, `{${tok}}`);
    tokBtn.addEventListener("click", () => insertToken(tok));
    tokenRow.appendChild(tokBtn);
  }

  const summaryEl = el("div", { class: "rn-summary" });
  const tableEl = el("table", { class: "rn-table" },
    el("thead", null, el("tr", null, el("th", null, t("rn.oldName")), el("th", null, t("rn.newName")))),
    el("tbody", { class: "rn-tbody" })
  );

  const leftCol = el("div", { class: "rn-opts" },
    el("div", { class: "rn-preset-row" }, presetSelect, savePresetBtn, deletePresetBtn),
    methodSeg.el,
    el("div", { class: "rn-tokens-mode" },
      el("label", { class: "rn-field" }, t("rn.format"), formatInput), el("div", { class: "rn-tokens" }, tokenRow),
      el("label", { class: "rn-field" }, t("rn.job"), jobInput),
      el("div", { class: "rn-inline" },
        el("label", { class: "rn-field" }, t("rn.counterStart"), counterStartInput),
        el("label", { class: "rn-field" }, t("rn.counterStep"), counterStepInput),
        el("label", { class: "rn-field" }, t("rn.counterDigits"), counterDigitsInput)
      ),
      applyAfterToggle.el
    ),
    el("div", { class: "rn-replace-fields" },
      el("label", { class: "rn-field" }, t("rn.find"), findInput),
      el("label", { class: "rn-field" }, t("rn.replace"), replaceInput),
      caseToggle.el, regexToggle.el
    ),
    el("div", { class: "rn-inline rn-common" },
      el("label", { class: "rn-field" }, t("rn.caseLabel"), caseSelect.el),
      el("label", { class: "rn-field" }, t("rn.spaceLabel"), spaceSelect.el),
      el("label", { class: "rn-field" }, t("rn.extLabel"), extSelect.el)
    ),
    el("label", { class: "rn-field" }, t("rn.orderLabel"), orderSelect.el)
  );

  const moreEl = el("div", { class: "rn-summary" });
  const rightCol = el("div", { class: "rn-preview" }, summaryEl, el("div", { class: "rn-table-wrap" }, tableEl), moreEl);
  const bodyEl = el("div", { class: "rn" }, leftCol, rightCol);

  const cancelBtn = el("button", { class: "btn", type: "button" }, t("common.cancel"));
  const applyBtn = el("button", { class: "btn primary", type: "button" }, t("rn.apply"));
  const footerEl = el("div", { class: "rn-footer" }, cancelBtn, applyBtn);
  bodyEl.appendChild(footerEl);

  const dlg = dialog({ title: t("rn.title"), body: bodyEl, width: 860, buttons: [] });

  function insertToken(tok) {
    const start = formatInput.selectionStart;
    const end = formatInput.selectionEnd;
    const val = formatInput.value;
    formatInput.value = val.slice(0, start) + `{${tok}}` + val.slice(end);
    formatInput.selectionStart = formatInput.selectionEnd = start + tok.length + 2;
    formatInput.focus();
    schedulePreview();
  }

  function updateUIFromOptions() {
    methodSeg.set(options.method);
    formatInput.value = options.format;
    jobInput.value = options.jobName;
    counterStartInput.value = options.counterStart;
    counterStepInput.value = options.counterStep;
    counterDigitsInput.value = options.counterDigits;
    findInput.value = options.findText;
    replaceInput.value = options.replaceText;
    caseToggle.set(options.caseSensitive);
    regexToggle.set(options.useRegex);
    applyAfterToggle.set(options.applyReplaceAfter);
    caseSelect.set(options.caseMode);
    spaceSelect.set(options.spaceMode);
    extSelect.set(options.extCase);
    orderSelect.set(options.sortOrder);
    syncVisibility();
  }

  function syncVisibility() {
    const tokensMode = options.method === "tokens";
    bodyEl.querySelector(".rn-tokens-mode").style.display = tokensMode ? "" : "none";
    bodyEl.querySelector(".rn-replace-fields").style.display = (!tokensMode || options.applyReplaceAfter) ? "" : "none";
  }

  function currentOptions() {
    const o = {};
    for (const k of OPTION_KEYS) o[k] = options[k];
    for (const k of ["counterStart", "counterStep", "counterDigits"]) o[k] = Number(options[k]) || 0;
    o.labelNames = labelNames;
    return o;
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, 250);
  }

  async function runPreview() {
    const opt = currentOptions();
    const thisReq = ++reqCounter;
    try {
      const res = await api("/api/rename/preview", { paths, options: opt });
      if (thisReq !== reqCounter) return;
      renderPreview(res);
    } catch (e) {
      if (thisReq !== reqCounter) return;
      summaryEl.textContent = e.message;
      summaryEl.classList.add("rn-error");
      applyBtn.disabled = true;
    }
  }

  function renderPreview(res) {
    summaryEl.classList.remove("rn-error");
    summaryEl.textContent = res.error ? res.error : t("rn.summary", { changes: res.changes, conflicts: res.conflicts });
    const tbody = tableEl.querySelector(".rn-tbody");
    tbody.replaceChildren();
    const items = res.items || [];
    const maxRows = 500;
    for (let i = 0; i < Math.min(items.length, maxRows); i++) {
      const item = items[i];
      const row = el("tr", { class: item.status === "invalid" ? "rn-conflict" : `rn-${item.status}` },
        el("td", null, item.oldName),
        el("td", null, item.newName)
      );
      if (item.message) row.title = item.message;
      tbody.appendChild(row);
    }
    if (items.length > maxRows) {
      moreEl.textContent = t("rn.more", { n: items.length - maxRows });
      moreEl.style.display = "";
    } else {
      moreEl.style.display = "none";
    }
    applyBtn.disabled = res.changes === 0 || res.conflicts > 0 || !!res.error;
  }

  const inputs = [formatInput, jobInput, counterStartInput, counterStepInput, counterDigitsInput, findInput, replaceInput];
  inputs.forEach(inp => inp.addEventListener("input", () => { updateOptionsFromUI(); schedulePreview(); }));
  const onAny = () => setTimeout(() => { updateOptionsFromUI(); syncVisibility(); schedulePreview(); }, 0);
  bodyEl.addEventListener("click", (e) => { if (e.target.closest(".bb-seg, .bb-toggle-row")) onAny(); });
  bodyEl.addEventListener("change", onAny);

  function updateOptionsFromUI() {
    options.method = methodSeg.get();
    options.format = formatInput.value;
    options.jobName = jobInput.value;
    options.counterStart = counterStartInput.value;
    options.counterStep = counterStepInput.value;
    options.counterDigits = counterDigitsInput.value;
    options.findText = findInput.value;
    options.replaceText = replaceInput.value;
    options.caseSensitive = caseToggle.get();
    options.useRegex = regexToggle.get();
    options.applyReplaceAfter = applyAfterToggle.get();
    options.caseMode = caseSelect.get();
    options.spaceMode = spaceSelect.get();
    options.extCase = extSelect.get();
    options.sortOrder = orderSelect.get();
    setState("rename.last", currentOptions());
  }

  const presetOf = (p) => Object.fromEntries(OPTION_KEYS.filter((k) => k in p).map((k) => [k, p[k]]));

  async function loadPresets(selectId) {
    try {
      presets = await api("/api/rename/presets");
    } catch (e) {
      return;
    }
    presetSelect.replaceChildren(el("option", { value: "" }, t("rn.custom")),
      ...presets.builtin.map((p) => el("option", { value: p.id }, t(`rn.preset.${p.id}`))),
      ...presets.user.map((p) => el("option", { value: p.id }, p.name)));
    presetSelect.value = selectId || "";
    deletePresetBtn.style.display = presetSelect.value.startsWith("u_") ? "" : "none";
  }

  presetSelect.addEventListener("change", (e) => {
    e.stopPropagation();                 // not an option edit
    const p = [...presets.builtin, ...presets.user].find((x) => x.id === presetSelect.value);
    deletePresetBtn.style.display = presetSelect.value.startsWith("u_") ? "" : "none";
    if (!p) return;
    Object.assign(options, DEFAULT_OPTIONS, presetOf(p));
    updateUIFromOptions();
    setState("rename.last", currentOptions());
    schedulePreview();
  });

  function savePreset() {
    const input = el("input", { class: "input", type: "text", style: { width: "100%" } });
    const d = dialog({ title: t("rn.savePreset"), body: el("label", { class: "rn-field" }, t("rn.presetName"), input), width: 360,
      buttons: [{ label: t("common.cancel") }, { label: t("common.save"), primary: true, onClick: () => {
        const name = input.value.trim();
        if (!name) return false;
        const id = `u_${Date.now().toString(36)}`;
        api("/api/rename/presets/save", { preset: { id, name, ...presetOf(currentOptions()) } })
          .then(() => { loadPresets(id); toast(t("rn.presetSaved"), "success"); })
          .catch((err) => toast(err.message, "error"));
        return true;
      } }] });
    setTimeout(() => input.focus(), 30);
    return d;
  }

  async function deletePreset() {
    const id = presetSelect.value;
    if (!id.startsWith("u_")) return;
    try {
      await api("/api/rename/presets/delete", { id });
      await loadPresets("");
      toast(t("rn.presetDeleted"), "success");
    } catch (e) { toast(e.message, "error"); }
  }

  applyBtn.addEventListener("click", async () => {
    applyBtn.disabled = true;
    try {
      const res = await api("/api/rename/apply", { paths, options: currentOptions() });
      toast(t("rn.done", { n: res.renamed.length }), "success");
      if (res.errors.length) toast(t("rn.errors", { n: res.errors.length }) + " — " + res.errors[0].error, "warning");
      dlg.close();
      await refresh();
      const mapping = Object.fromEntries(res.renamed.map((r) => [r.src, r.dst]));
      const sel = paths.map((p) => mapping[p] || p).filter((p) => getItem(p));
      sel.forEach((p, i) => storeSelect(p, i ? "add" : "single"));
      if (sel.length) ensureVisible(sel[0]);
    } catch(e) {
      toast(e.message, "error");
      applyBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener("click", () => dlg.close());

  syncVisibility();
  loadPresets();
  schedulePreview();

  return { close: () => dlg.close() };
}
