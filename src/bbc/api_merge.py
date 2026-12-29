"""BagBridge 3 — merge jobs HTTP API (phase 9, block 3; written by Claude).

POST /api/merge/start  {kind: hdr | focus | panorama, paths: [...], options: {align, deghost, autocrop}}
                       → {job}. One job at a time (merges use several GB of memory).
GET  /api/merge/status?job=…  → {state: running | done | error | cancelled, progress 0..1, text, out, info, error}
POST /api/merge/cancel {job}
The result is a BagBridge DNG saved next to the first picture: "<name>_HDR.dng", "_Focus.dng", "_Pano.dng"
(numbered if the name exists).
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from pathlib import Path

from bbc.api_library import _paths
from bbc.http_core import HttpError, Router, ok

logger = logging.getLogger("bbc.api_merge")
router = Router()
_jobs: dict[str, dict] = {}
_lock = threading.Lock()
SUFFIX = {"hdr": "HDR", "focus": "Focus", "panorama": "Pano"}
MIN = {"hdr": 2, "focus": 2, "panorama": 2}


def _out_path(first: Path, kind: str) -> Path:
    base = first.with_name(f"{first.stem}_{SUFFIX[kind]}")
    p = base.with_suffix(".dng")
    i = 2
    while p.exists():
        p = first.with_name(f"{first.stem}_{SUFFIX[kind]}_{i}.dng")
        i += 1
    return p


def _run(job: dict, kind: str, paths: list[Path], opts: dict):
    from bbc.engines import bbdng, merge

    def progress(v, text=""):
        job["progress"] = round(min(0.99, max(0.0, float(v))), 3)
        job["text"] = text
        return not job["cancel"]
    try:
        t0 = time.time()
        if kind == "hdr":
            out, meta, info = merge.hdr(paths, align=opts.get("align", True), deghost=opts.get("deghost", True), progress=progress)
        elif kind == "focus":
            out, meta, info = merge.focus_stack(paths, align=opts.get("align", True), progress=progress)
        else:
            out, meta, info = merge.panorama(paths, autocrop=opts.get("autocrop", True), progress=progress)
        progress(0.99, "save")
        dest = _out_path(paths[0], kind)
        bbdng.write(dest, out, meta, model=SUFFIX[kind])
        job.update(state="done", progress=1.0, out=str(dest), info={**info, "seconds": round(time.time() - t0, 1)})
        logger.info("merge %s → %s (%.1f s)", kind, dest.name, time.time() - t0)
    except merge.Cancelled:
        job.update(state="cancelled")
    except MemoryError:
        job.update(state="error", error="Not enough memory for these pictures")
    except Exception as e:  # noqa: BLE001 - reported to the UI
        logger.exception("merge %s failed", kind)
        job.update(state="error", error=str(e) or type(e).__name__)


@router.post("/api/merge/start")
def start(req):
    body = req.json()
    kind = str(body.get("kind") or "")
    if kind not in SUFFIX:
        raise HttpError(400, "Invalid kind")
    paths = [p for p in _paths(body, limit=60) if p.is_file()]
    if len(paths) < MIN[kind]:
        raise HttpError(400, "Select at least two pictures")
    with _lock:
        if any(j["state"] == "running" for j in _jobs.values()):
            raise HttpError(409, "Another merge is running")
        jid = uuid.uuid4().hex[:12]
        job = {"id": jid, "kind": kind, "state": "running", "progress": 0.0, "text": "", "out": "", "info": {}, "error": "",
               "cancel": False}
        _jobs[jid] = job
    threading.Thread(target=_run, args=(job, kind, paths, dict(body.get("options") or {})), name=f"bbc-merge-{jid}", daemon=True).start()
    return ok(job=jid)


@router.get("/api/merge/status")
def status(req):
    job = _jobs.get(str(req.query.get("job") or ""))
    if not job:
        raise HttpError(404, "Unknown job")
    return ok(**{k: v for k, v in job.items() if k != "cancel"})


@router.post("/api/merge/cancel")
def cancel(req):
    job = _jobs.get(str(req.json().get("job") or ""))
    if job:
        job["cancel"] = True
    return ok()
