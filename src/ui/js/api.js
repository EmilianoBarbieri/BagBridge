import { bus } from "/js/bus.js";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function api(path, body) {
  const opts = { method: body === undefined ? "GET" : "POST", credentials: "same-origin" };
  if (body !== undefined) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(path, opts);
    let data;
    try { data = await res.json(); } catch { throw new ApiError("Invalid JSON response", res.status); }
    if (!res.ok || data.ok === false) {
      throw new ApiError(data.error || `HTTP ${res.status}`, res.status);
    }
    return data;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError("Network error", 0);
  }
}

let heartbeatStarted = false;
let heartbeatInterval = null;

export function startHeartbeat() {
  if (heartbeatStarted) return;
  heartbeatStarted = true;

  const send = (closing = false) => {
    fetch("/api/heartbeat", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(closing ? { closing: true } : {}),
      keepalive: closing
    }).catch(() => {});
  };

  send(false);
  heartbeatInterval = setInterval(() => send(false), 5000);

  const onPageHide = () => send(true);
  const onPageShow = (e) => { if (e.persisted) send(false); };

  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
}

const reportTimestamps = [];
export function reportError(message, detail) {
  const now = Date.now();
  reportTimestamps.push(now);
  while (reportTimestamps.length > 0 && reportTimestamps[0] < now - 60000) {
    reportTimestamps.shift();
  }
  if (reportTimestamps.length > 20) return;

  const msg = String(message).slice(0, 2000);
  const det = String(detail || "").slice(0, 8000);
  fetch("/api/log", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ level: "error", message: msg, detail: det })
  }).catch(() => {});
}

let handlersInstalled = false;
export function installGlobalErrorHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;

  const handle = (e) => {
    let msg = "Unknown error";
    let stack = "";
    if (e instanceof Error) {
      msg = e.message;
      stack = e.stack || "";
    } else if (typeof e === "object") {
      msg = e.message || String(e);
      stack = e.stack || "";
    } else {
      msg = String(e);
    }
    reportError(msg, stack);
    bus.emit("toast", { message: msg, kind: "error" });
  };

  window.addEventListener("error", (e) => handle(e.error || e));
  window.addEventListener("unhandledrejection", (e) => handle(e.reason));
}
