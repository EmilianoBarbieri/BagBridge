// BagBridge 3 — Capture tab (tethering), Capture One style: Camera, Capture, Camera settings, Next capture.
// Rewritten by Claude from a non-working Qwen draft (see _dev/REVIEW_LOG.md). The server state is long-polled
// (/api/tether/state?rev&wait) and broadcast as "tether:state" (the live view module listens too).
import { api } from "/js/api.js";
import { bus } from "/js/bus.js";
import { t } from "/js/i18n.js";
import { el, select, toggle, iconButton, toast } from "/js/ui-kit.js";
import { registerTool, setToolActions } from "/js/tools.js";
import { registerShortcut } from "/js/shortcuts.js";
import { openFolder, refresh, select as selectItem, getFolderPath } from "/js/lib/store.js";
import { registerOverlayTool } from "/js/cap/overlay.js";

let st = null;
let cameras = [];
let selectedId = "";             // camera chosen in the Camera tool
let userDisconnected = false;    // no automatic reconnection after the user pressed Disconnect
let connecting = null;           // pending connection (shared by Connect, Capture, Live View and auto connect)
let reloadCameras = null;        // Camera tool's list refresh, used while disconnected
const LAST_KEY = "bbc.tether.lastCamera";
const renders = [];
const row = (label, ...ctl) => el("div", { class: "dev-row" }, el("span", { class: "dev-label" }, t(label)), ...ctl);
const fileName = (f) => String(f || "").replace(/.*[/\\]/, "");

function renderAll() { for (const r of renders) r(); }

function setState(state) {
  if (!state) return;
  st = state;
  bus.emit("tether:state", st);
  renderAll();
}

/** Connect if needed (to the chosen camera, the last used one, or the only one found). Returns true when connected. */
async function ensureConnected({ quiet = false } = {}) {
  if (st && st.connected) return true;
  if (connecting) return connecting;
  const last = localStorage.getItem(LAST_KEY) || "";
  const pick = cameras.find((k) => k.id === selectedId) || cameras.find((k) => k.id === last) || (cameras.length === 1 ? cameras[0] : null);
  if (!pick) {
    if (!quiet) toast(t(cameras.length ? "cap.chooseCamera" : "cap.noCamera"), "info");
    return false;
  }
  connecting = (async () => {
    renderAll();
    try {
      const r = await api("/api/tether/connect", { id: pick.id });
      localStorage.setItem(LAST_KEY, pick.id);
      userDisconnected = false;
      setState(r.state);
      return true;
    } catch (e) {
      toast(e.message, "error");
      return false;
    } finally {
      connecting = null;
      renderAll();
    }
  })();
  return connecting;
}

async function onNewCapture(files) {
  if (!st || !st.settings.autoSelect || !files || !files.length) return;
  const f = files[files.length - 1];
  const folder = f.replace(/[/\\][^/\\]*$/, "");
  try {
    if (getFolderPath() !== folder) await openFolder(folder);
    else await refresh();
    selectItem(f, "single");
  } catch (e) {
    console.warn("tether: cannot show the new capture", e);
  }
}

async function poll() {
  for (;;) {
    try {
      // long poll only while a camera is connected; otherwise a short request every 4 s
      const live = st && st.connected;
      const r = await api(live ? `/api/tether/state?rev=${st.rev}&wait=20` : "/api/tether/state");
      if (!st || r.state.rev !== st.rev) {
        const first = !st, prevAt = st && st.lastCapture ? st.lastCapture.at : null;
        setState(r.state);
        // a capture that arrived while this page was open (not the one from before a reload)
        if (!first && st.lastCapture && st.lastCapture.at !== prevAt) onNewCapture(st.lastCapture.files);
      }
      if (!st.connected) {
        // a camera switched on or plugged in while the Capture tab is open is connected automatically
        if (reloadCameras && !connecting) await reloadCameras(true);
        if (!st.connected) await new Promise((res) => setTimeout(res, 4000));
      }
    } catch {
      await new Promise((res) => setTimeout(res, 3000));
    }
  }
}

/** Server messages are English: the frequent capture problems are shown in the UI language. */
function captureError(msg) {
  const m = String(msg || "");
  if (/Focus not found|0xA002/i.test(m)) return t("cap.err.focus");
  if (/did not deliver/i.test(m)) return t("cap.err.noPicture");
  if (/Device busy|0x2019/i.test(m)) return t("cap.err.busy");
  return m;
}

async function shoot() {
  if (st && st.busy) return;
  if (!(await ensureConnected())) return;
  try {
    await api("/api/tether/capture", {});
  } catch (e) {
    toast(captureError(e.message), "error", 6000);
  }
}

// ------------------------------------------------------------------ Camera
function cameraTool(c) {
  const sel = el("select", { class: "select" });
  const status = el("div", { class: "cap-status" });
  const err = el("div", { class: "cap-error", hidden: true });
  const conn = el("button", { class: "btn primary" }, t("cap.connect"));
  sel.addEventListener("change", () => { selectedId = sel.value; });
  const load = async (auto = false) => {
    let list = cameras;
    try {
      list = (await api("/api/tether/cameras")).cameras || [];
    } catch (e) {
      if (!auto) toast(e.message, "error");
    }
    const changed = list.map((k) => k.id).join() !== cameras.map((k) => k.id).join();
    cameras = list;
    if (changed || !auto) {
      sel.replaceChildren(...(cameras.length ? cameras.map((k) => el("option", { value: k.id }, k.name))
        : [el("option", { value: "", disabled: true }, t("cap.noCamera"))]));
      const last = localStorage.getItem(LAST_KEY);
      const keep = (st && st.camera && st.camera.id) || (cameras.some((k) => k.id === selectedId) ? selectedId : "")
        || (cameras.some((k) => k.id === last) ? last : "") || (cameras[0] ? cameras[0].id : "");
      sel.value = keep;
      selectedId = keep;
      renderAll();
    }
    if (!userDisconnected && cameras.length && !(st && st.connected)) await ensureConnected({ quiet: true });
  };
  reloadCameras = load;
  conn.addEventListener("click", async () => {
    if (st && st.connected) {
      conn.disabled = true;
      try {
        userDisconnected = true;
        setState((await api("/api/tether/disconnect", {})).state);
      } catch (e) {
        toast(e.message, "error");
      } finally {
        conn.disabled = false;
      }
      return;
    }
    selectedId = sel.value;
    if (!cameras.length) await load();
    else await ensureConnected();
  });
  setToolActions("cap.camera", [iconButton({ icon: "refresh", title: t("cap.refresh"), onClick: () => load() })]);
  c.append(sel, el("div", { class: "dev-row dev-buttons" }, conn), status, err, el("div", { class: "dev-note muted" }, t("cap.hint")));
  renders.push(() => {
    const on = !!(st && st.connected);
    conn.textContent = t(on ? "cap.disconnect" : connecting ? "cap.connecting" : "cap.connect");
    conn.disabled = !!connecting;
    sel.disabled = on || !!connecting;
    const batt = on && st.props.find((p) => p.key === "battery");
    status.textContent = on ? st.camera.name + (batt ? " · " + t("cap.battery", { v: batt.display }) : "")
      : t(connecting ? "cap.connecting" : cameras.length ? "cap.disconnected" : "cap.noCamera");
    err.hidden = !(st && st.error);
    err.textContent = (st && st.error) || "";
    if (on && sel.value !== st.camera.id && cameras.some((k) => k.id === st.camera.id)) sel.value = st.camera.id;
  });
  load();
}

// ------------------------------------------------------------------ Capture
function captureTool(c) {
  const btn = el("button", { class: "btn primary cap-shoot", onclick: shoot }, t("cap.shoot"));
  const lv = toggle({ label: t("cap.liveView"), value: false, onChange: async (v) => {
    if (v && !(await ensureConnected())) { lv.set(false); return; }
    try {
      setState((await api("/api/tether/liveview", { on: v })).state);
    } catch (e) {
      toast(e.message, "error");
      lv.set(false);
    }
  } });
  const last = el("div", { class: "cap-last muted" });
  c.append(btn, lv.el, last);
  renders.push(() => {
    const on = !!(st && st.connected);
    // usable as soon as a camera is found: pressing it connects first
    btn.disabled = !!(st && st.busy) || !!connecting || (!on && !cameras.length);
    btn.textContent = t(on && st.busy ? "cap.shooting" : "cap.shoot");
    lv.el.hidden = !(on && st.camera && st.camera.liveView);
    lv.set(!!(st && st.liveView));
    const files = st && st.lastCapture ? st.lastCapture.files : [];
    last.textContent = files.length ? files.map(fileName).join(" · ") : "";
  });
}

// ------------------------------------------------------------------ Camera settings
function settingsTool(c) {
  const note = el("div", { class: "dev-note muted" }, t("cap.disconnected"));
  const box = el("div");
  c.append(note, box);
  let sig = "";
  let ctl = {};
  renders.push(() => {
    const on = !!(st && st.connected);
    note.hidden = on;
    box.hidden = !on;
    if (!on) { sig = ""; return; }
    const s = JSON.stringify(st.props.map((p) => [p.key, p.writable, p.choices.map((x) => x.value)]));
    if (s !== sig) {
      sig = s;
      ctl = {};
      box.replaceChildren(...st.props.map((p) => {
        let control;
        if (p.writable && p.choices.length > 1) {
          const sl = select({ items: p.choices.map((x) => ({ value: String(x.value), label: x.label })), value: String(p.value),
            onChange: (v) => api("/api/tether/prop", { key: p.key, value: Number(v) }).catch((e) => toast(e.message, "error")) });
          ctl[p.key] = (q) => { if (document.activeElement !== sl.el) sl.set(String(q.value)); };
          control = sl.el;
        } else {
          const span = el("span", { class: "cap-value" }, p.display);
          ctl[p.key] = (q) => { span.textContent = q.display; };
          control = span;
        }
        return row("cap.prop." + p.key, control);
      }));
    }
    for (const p of st.props) if (ctl[p.key]) ctl[p.key](p);
  });
}

// ------------------------------------------------------------------ Next capture
function nextTool(c) {
  const send = (body) => api("/api/tether/settings", body).catch((e) => { toast(e.message, "error"); renderAll(); });
  const dest = el("span", { class: "cap-dest muted" });
  const pick = el("button", { class: "btn" }, t("cap.choose"));
  pick.addEventListener("click", async () => {
    try {
      const r = await api("/api/dialog/pick-folder", { title: t("cap.chooseDest"), initialDir: st ? st.settings.dest : "" });
      if (!r.canceled && r.folder) send({ dest: r.folder });
    } catch (e) {
      toast(e.message, "error");
    }
  });
  const pattern = el("input", { class: "input" });
  pattern.addEventListener("change", () => send({ pattern: pattern.value }));
  const counter = el("input", { class: "input", type: "number", min: "1" });
  counter.addEventListener("change", () => send({ counter: Number(counter.value) }));
  const adj = select({ items: [{ value: "none", label: t("cap.adj.none") }, { value: "last", label: t("cap.adj.last") }], value: "none",
    onChange: (v) => send({ nextAdjust: v }) });
  const auto = toggle({ label: t("cap.autoSelect"), value: true, onChange: (v) => send({ autoSelect: v }) });
  c.append(row("cap.dest", dest), el("div", { class: "dev-row dev-buttons" }, pick), row("cap.pattern", pattern),
    el("div", { class: "dev-note muted" }, t("cap.patternHint", Object.fromEntries(["date", "time", "counter", "orig", "camera"].map((k) => [k, `{${k}}`])))), row("cap.counter", counter), row("cap.adjust", adj.el), auto.el);
  renders.push(() => {
    if (!st) return;
    const s = st.settings;
    dest.textContent = s.dest;
    dest.title = s.dest;
    if (document.activeElement !== pattern) pattern.value = s.pattern;
    if (document.activeElement !== counter) counter.value = String(s.counter);
    adj.set(s.nextAdjust);
    auto.set(!!s.autoSelect);
  });
}

export function registerCaptureTools() {
  const tool = (id, order, title, fn) => registerTool({ id, tab: "capture", title, order, render(c) { fn(c); renderAll(); } });
  tool("cap.camera", 10, "cap.camera", cameraTool);
  tool("cap.capture", 20, "cap.captureTool", captureTool);
  registerOverlayTool();
  tool("cap.settings", 30, "cap.settingsTool", settingsTool);
  tool("cap.next", 40, "cap.next", nextTool);
  registerShortcut("mod+k", () => { if (!(st && st.connected) && !cameras.length) return false; shoot(); }, { description: t("cap.shoot") });
  poll();
}
