import { api, reportError } from "/js/api.js";
import { bus } from "/js/bus.js";

let state = {};
let dirtyKeys = new Set();
let saveTimer = null;
let saveInFlight = false;
let retryCount = 0;
const MAX_RETRIES = 5;

export async function loadState() {
  try {
    const data = await api("/api/ui-state");
    state = data.state || {};
  } catch (e) {
    console.error("[state] loadState failed, starting empty:", e);
    reportError("Failed to load UI state", e.message);
    state = {};
  }
}

export function getState(key, fallback) {
  if (!key) return structuredClone(state);
  const parts = key.split(".");
  let current = state;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return fallback !== undefined ? fallback : undefined;
    current = current[part];
  }
  return current !== undefined ? structuredClone(current) : (fallback !== undefined ? fallback : undefined);
}

function setNested(obj, parts, value) {
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current[part] == null || typeof current[part] !== "object") {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
}

export function setState(key, value) {
  const parts = key.split(".");
  const topLevel = parts[0];
  setNested(state, parts, structuredClone(value));
  dirtyKeys.add(topLevel);
  bus.emit("state:" + topLevel, getState(topLevel));
  scheduleSave();
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, 400);
}

async function saveState() {
  if (saveInFlight) return;
  if (dirtyKeys.size === 0) return;

  saveInFlight = true;
  const patch = {};
  for (const key of dirtyKeys) {
    patch[key] = structuredClone(state[key]);
  }
  dirtyKeys.clear();

  let ok = false;
  try {
    await api("/api/ui-state", { patch });
    retryCount = 0;
    ok = true;
  } catch (e) {
    retryCount++;
    if (retryCount <= MAX_RETRIES) {
      for (const key of Object.keys(patch)) {
        dirtyKeys.add(key);
      }
      setTimeout(saveState, 3000);
    } else {
      reportError("Failed to save UI state after retries", e.message);
      for (const key of Object.keys(patch)) {
        dirtyKeys.add(key);
      }
    }
  } finally {
    saveInFlight = false;
    // changes made while the request was in flight; after a failure the retry timer handles it
    if (ok && dirtyKeys.size > 0) scheduleSave();
  }
}

/** Save pending changes now. Uses keepalive so it also works while the page is being closed. */
export function flushState() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (dirtyKeys.size === 0) return;
  const patch = {};
  for (const key of dirtyKeys) patch[key] = structuredClone(state[key]);
  dirtyKeys.clear();
  fetch("/api/ui-state", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patch }),
    keepalive: true,
  }).catch(() => { for (const key of Object.keys(patch)) dirtyKeys.add(key); });
}
