// BagBridge 3 — client thumbnail loader: priority queue, shared fetches, 4 in flight, object-URL LRU.
// (Qwen's draft returned bare promises and could not cancel; rewritten in review, see _dev/REVIEW_LOG.md.)
import { api } from "/js/api.js";

export const SERVER_SIZES = [256, 512, 1024];
const MAX_IN_FLIGHT = 4;
const MAX_LRU = 1500;

const lru = new Map();          // key -> objectURL
const noThumb = new Set();      // keys answered 404
const jobs = new Map();         // key -> job (queued or in flight)
let queue = [];                 // queued jobs
let inFlight = 0;
let seq = 0;
let prefetchTimer = null;

const ver = (item) => Math.round((item.v || item.mtime || 0) * 1000);
const keyOf = (item, size) => `${item.path}|${ver(item)}|${size}`;

export function pickSize(cssPx) {
  const need = Math.ceil(cssPx * (window.devicePixelRatio || 1));
  return SERVER_SIZES.find((s) => s >= need) || 1024;
}

export function thumbUrl(item, size) {
  return `/api/thumb?path=${encodeURIComponent(item.path)}&size=${size}&v=${ver(item)}`;
}

export function previewUrl(item, full = false) {
  return `/api/preview?path=${encodeURIComponent(item.path)}&size=${full ? "full" : 2048}&v=${ver(item)}`;
}

function touch(key) {
  const url = lru.get(key);
  if (url) { lru.delete(key); lru.set(key, url); }
  return url || null;
}

export function cachedThumb(item, size) {
  for (const s of SERVER_SIZES) {
    if (s >= size) {
      const url = touch(keyOf(item, s));
      if (url) return url;
    }
  }
  return null;
}

function remember(key, url) {
  lru.set(key, url);
  while (lru.size > MAX_LRU) {
    const [k, u] = lru.entries().next().value;
    lru.delete(k);
    URL.revokeObjectURL(u);
  }
}

function settle(job, url) {
  jobs.delete(job.key);
  for (const h of job.handles) h.resolve(url);
  job.handles.clear();
}

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    const job = queue.shift();
    job.controller = new AbortController();
    inFlight++;
    fetch(job.url, { signal: job.controller.signal, credentials: "same-origin" })
      .then(async (res) => {
        if (res.ok) {
          const url = URL.createObjectURL(await res.blob());
          remember(job.key, url);
          settle(job, url);
        } else {
          if (res.status === 404) noThumb.add(job.key);
          settle(job, null);
        }
      })
      .catch(() => settle(job, null))
      .finally(() => { inFlight--; pump(); });
  }
}

/** → {promise: Promise<objectURL|null>, cancel()}. Requests for the same thumbnail share one fetch. */
export function loadThumb(item, size, priority = 0) {
  const key = keyOf(item, size);
  const hit = cachedThumb(item, size);
  if (hit) return { promise: Promise.resolve(hit), cancel() {}, key };
  if (noThumb.has(key)) return { promise: Promise.resolve(null), cancel() {}, key };
  let job = jobs.get(key);
  if (!job) {
    job = { key, url: thumbUrl(item, size), priority, seq: seq++, handles: new Set(), controller: null };
    jobs.set(key, job);
    queue.push(job);
  } else {
    job.priority = Math.min(job.priority, priority);
  }
  const handle = { key };
  handle.promise = new Promise((resolve) => { handle.resolve = resolve; });
  job.handles.add(handle);
  handle.cancel = () => {
    if (!job.handles.delete(handle)) return;
    handle.resolve(null);
    if (job.handles.size) return;
    jobs.delete(key);
    if (job.controller) job.controller.abort();
    else queue = queue.filter((j) => j !== job);
  };
  handle.job = job;
  pump();
  return handle;
}

export function setPriority(handle, priority) {
  if (handle && handle.job && jobs.get(handle.key) === handle.job) handle.job.priority = priority;
}

export function prefetch(items, size) {
  clearTimeout(prefetchTimer);
  const paths = items.filter((i) => !i.isDir).map((i) => i.path);
  prefetchTimer = setTimeout(() => {
    if (paths.length) api("/api/thumbs/prefetch", { paths, size }).catch(() => {});
  }, 400);
}

/** Cancel everything queued or in flight (folder change). The LRU is kept. */
export function dropPending() {
  for (const job of [...jobs.values()]) {
    for (const h of job.handles) h.resolve(null);
    job.handles.clear();
    if (job.controller) job.controller.abort();
  }
  jobs.clear();
  queue = [];
}
