"""BagBridge 3 — imported styles library (Capture One styles, Lightroom / Camera Raw presets, LUTs).
Phase 9, written by Claude.

GET  /api/styles                       → {sources: [{name, path, collections: [{id, name, styles: [{id, name, kind, n}]}]}]}
GET  /api/styles/get?c=&s=             → {style: {name, kind, settings, notes}}
GET  /api/styles/known                 → {places: [{id, label, path}]}  standard folders of Capture One / Lightroom / DCP found here
POST /api/styles/import {paths}        → {job}   folders or files (archives included); one job at a time
GET  /api/styles/import/status?job=    → {state, scanned, done, total, imported, skipped, failed, text, error, summary}
POST /api/styles/import/cancel {job}
POST /api/styles/delete {collection} | {source}

Storage, in the data folder: styles/index.json (collections), styles/<collection id>.json (styles),
styles/luts/<hash>.cube (LUTs baked from ICC looks or imported .cube files; the style refers to them as "@<hash>").
Re-importing a folder replaces its collections (same source path).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import platform
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from bbc import builtin_styles
from bbc.api_system import normalize_user_path
from bbc.http_core import HttpError, Router, ok

logger = logging.getLogger("bbc.api_styles")
router = Router()
_lock = threading.RLock()
_jobs: dict[str, dict] = {}
LUT_REF = re.compile(r"^@[0-9a-f]{16}$")


def styles_dir(ctx) -> Path:
    d = Path(ctx.data_dir) / "styles"
    (d / "luts").mkdir(parents=True, exist_ok=True)
    return d


def lut_file(ctx, ref: str) -> Path | None:
    """'@<hash>' → the stored LUT file (used by /api/develop/luts/get)."""
    if not LUT_REF.match(ref or ""):
        return None
    f = styles_dir(ctx) / "luts" / f"{ref[1:]}.cube"
    return f if f.is_file() else None


def _write_json(path: Path, data) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), "utf-8")
    os.replace(tmp, path)


def _index(ctx) -> dict:
    f = styles_dir(ctx) / "index.json"
    try:
        d = json.loads(f.read_text("utf-8"))
        if isinstance(d, dict) and isinstance(d.get("collections"), list):
            return d
    except (OSError, ValueError):
        pass
    return {"collections": []}


def _collection(ctx, cid: str) -> dict:
    if not re.match(r"^c[0-9a-z]{6,20}$", cid or ""):
        raise HttpError(400, "Invalid collection")
    f = styles_dir(ctx) / f"{cid}.json"
    try:
        return json.loads(f.read_text("utf-8"))
    except (OSError, ValueError):
        raise HttpError(404, "Collection not found")


@router.get("/api/styles")
def list_styles(req):
    with _lock:
        idx = _index(req.ctx)
        sources: dict[str, dict] = {}
        for c in idx["collections"]:
            try:
                data = _collection(req.ctx, c["id"])
            except HttpError:
                continue
            src = sources.setdefault(c.get("source", ""), {"name": c.get("sourceName") or Path(c.get("source", "")).name,
                                                          "path": c.get("source", ""), "collections": []})
            src["collections"].append({"id": c["id"], "name": c["name"], "rel": c.get("rel", ""),
                                       "styles": [{"id": s["id"], "name": s["name"], "kind": s.get("kind", ""),
                                                   "n": len(s.get("notes") or []), **({"camera": s["camera"]} if s.get("camera") else {})}
                                                  for s in data.get("styles", [])]})
    out = sorted(sources.values(), key=lambda s: s["name"].lower())
    for s in out:
        s["collections"].sort(key=lambda c: c["rel"].lower())
    return ok(sources=[builtin_styles.listing()] + out)


@router.get("/api/styles/get")
def get_style(req):
    cid, sid = str(req.query.get("c") or ""), str(req.query.get("s") or "")
    if builtin_styles.is_builtin(cid):
        st = builtin_styles.get(cid, sid)
        if not st:
            raise HttpError(404, "Style not found")
        return ok(style=st)
    with _lock:
        data = _collection(req.ctx, cid)
    for s in data.get("styles", []):
        if s["id"] == sid:
            return ok(style=s)
    raise HttpError(404, "Style not found")


@router.post("/api/styles/delete")
def delete(req):
    body = req.json()
    cid, src = str(body.get("collection") or ""), body.get("source")
    with _lock:
        idx = _index(req.ctx)
        keep, gone = [], []
        for c in idx["collections"]:
            (gone if c["id"] == cid or (src is not None and c.get("source") == src) else keep).append(c)
        for c in gone:
            (styles_dir(req.ctx) / f"{c['id']}.json").unlink(missing_ok=True)
        idx["collections"] = keep
        _write_json(styles_dir(req.ctx) / "index.json", idx)
        _gc_luts(req.ctx, idx)
    return ok(removed=len(gone))


def _gc_luts(ctx, idx) -> None:
    """Removes stored LUTs no style refers to any more."""
    used = set()
    for c in idx["collections"]:
        f = styles_dir(ctx) / f"{c['id']}.json"
        try:
            used.update(re.findall(r'"@([0-9a-f]{16})"', f.read_text("utf-8")))
        except OSError:
            pass
    for f in (styles_dir(ctx) / "luts").glob("*.cube"):
        if f.stem not in used:
            f.unlink(missing_ok=True)


@router.get("/api/styles/known")
def known(req):
    home = Path.home()
    cands = []
    if platform.system() == "Darwin":
        cands = [("c1", "Capture One", home / "Library/Application Support/Capture One/Styles"),
                 ("acr", "Camera Raw / Lightroom", home / "Library/Application Support/Adobe/CameraRaw/Settings"),
                 ("lr", "Lightroom Classic (.lrtemplate)", home / "Library/Application Support/Adobe/Lightroom/Develop Presets"),
                 ("dcp", "Profili DCP di Camera Raw", home / "Library/Application Support/Adobe/CameraRaw/CameraProfiles")]
    elif platform.system() == "Windows":
        appdata, local = Path(os.environ.get("APPDATA", home)), Path(os.environ.get("LOCALAPPDATA", home))
        cands = [("c1", "Capture One", local / "CaptureOne/Styles"),
                 ("c1", "Capture One", local / "Capture One/Styles"),
                 ("acr", "Camera Raw / Lightroom", appdata / "Adobe/CameraRaw/Settings"),
                 ("lr", "Lightroom Classic (.lrtemplate)", appdata / "Adobe/Lightroom/Develop Presets"),
                 ("dcp", "Profili DCP di Camera Raw", appdata / "Adobe/CameraRaw/CameraProfiles")]
    seen, places = set(), []
    for pid, label, p in cands:
        if p.is_dir() and str(p) not in seen:
            seen.add(str(p))
            places.append({"id": pid, "label": label, "path": str(p)})
    return ok(places=places)


# ------------------------------------------------------------------ import job
def _store_luts(ctx, st) -> None:
    """Writes the style's LUTs (cube text) under styles/luts and points settings.lut at the first one."""
    for _, text in st.luts:
        h = hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()[:16]
        f = styles_dir(ctx) / "luts" / f"{h}.cube"
        if not f.exists():
            f.write_text(text, "utf-8")
        st.settings["lut"] = {"name": f"@{h}", "intensity": 100}
        break


def _run(job: dict, ctx, roots: list[Path]) -> None:
    from bbc.engines import style_import as si

    cancel = lambda: job["cancel"]
    try:
        groups: dict[tuple[str, str], dict] = {}          # (source, collection rel) → collection
        for root in roots:
            source = str(root)
            job["text"] = root.name

            def on_scan(n, root=root):
                job["scanned"] = n
            srcs = list(si.iter_sources(root, cancel, on_scan))
            job["total"] += len(srcs)

            def convert(src):
                if cancel():
                    return None, "", None
                try:
                    st, why = si.convert_source(src)
                    return st, why, None
                except Exception as e:  # noqa: BLE001 - one bad file must not stop the import
                    return None, "", e
            # several files at once: on cloud drives each read may wait for a download
            with ThreadPoolExecutor(max_workers=8, thread_name_prefix="bbc-style") as ex:
                results = ex.map(convert, srcs)
                for src, (st, why, err) in zip(srcs, results):
                    if cancel():
                        ex.shutdown(wait=False, cancel_futures=True)
                        raise InterruptedError
                    job["done"] += 1
                    if job["done"] % 20 == 0:
                        job["text"] = src.rel.name
                    if err is not None:
                        job["failed"] += 1
                        if len(job["errors"]) < 50:
                            job["errors"].append(f"{src.rel}: {type(err).__name__}: {str(err)[:120]}")
                        continue
                    _add(job, ctx, groups, source, root, src, st, why)
        _save(job, ctx, roots, groups)
    except InterruptedError:
        job.update(state="cancelled")
    except Exception as e:  # noqa: BLE001 - reported to the UI
        logger.exception("styles import failed")
        job.update(state="error", error=str(e) or type(e).__name__)


def _add(job, ctx, groups, source, root, src, st, why):
    """Puts a converted style into its collection (folder), skipping duplicates."""
    from bbc.engines import style_import as si
    if st is None:
        job["skipped"] += 1
        job["skipReasons"][why] = job["skipReasons"].get(why, 0) + 1
        return
    rel = src.rel.parent.as_posix()
    rel = "" if rel == "." else rel
    if st.group and not rel:
        rel = st.group
    g = groups.setdefault((source, rel), {"source": source, "sourceName": root.name, "rel": rel,
                                          "name": (rel.rsplit("/", 1)[-1] if rel else root.name), "styles": [],
                                          "seen": set()})
    if st.luts:
        _store_luts(ctx, st)
    key = (st.name, si.settings_hash(st.settings))
    if key in g["seen"]:
        job["skipReasons"]["duplicate"] = job["skipReasons"].get("duplicate", 0) + 1
        job["skipped"] += 1
        return
    g["seen"].add(key)
    st.src = src.rel.name
    g["styles"].append(st)
    job["imported"] += 1


def _save(job, ctx, roots, groups):
    """Replaces the collections of the imported folders with the new ones."""
    with _lock:
        idx = _index(ctx)
        replaced = {str(r) for r in roots}
        for c in [c for c in idx["collections"] if c.get("source") in replaced]:
            (styles_dir(ctx) / f"{c['id']}.json").unlink(missing_ok=True)
        idx["collections"] = [c for c in idx["collections"] if c.get("source") not in replaced]
        for g in sorted(groups.values(), key=lambda g: g["rel"].lower()):
            if not g["styles"]:
                continue
            cid = "c" + uuid.uuid4().hex[:10]
            g["styles"].sort(key=lambda s: s.name.lower())
            styles = []
            for i, st in enumerate(g["styles"]):
                d = st.to_json()
                d["id"] = f"s{i}"
                styles.append(d)
            _write_json(styles_dir(ctx) / f"{cid}.json", {"styles": styles})
            idx["collections"].append({"id": cid, "name": g["name"], "rel": g["rel"], "source": g["source"],
                                       "sourceName": g["sourceName"], "count": len(styles), "created": int(time.time())})
        _write_json(styles_dir(ctx) / "index.json", idx)
        _gc_luts(ctx, idx)
    job.update(state="done", text="", collections=sum(1 for g in groups.values() if g["styles"]))
    logger.info("styles import: %d imported, %d skipped, %d failed", job["imported"], job["skipped"], job["failed"])


@router.post("/api/styles/import")
def start_import(req):
    body = req.json()
    raw = body.get("paths") or []
    if not isinstance(raw, list) or not raw:
        raise HttpError(400, "Choose a folder or files")
    roots = []
    for p in raw[:200]:
        q = Path(normalize_user_path(str(p)))
        if q.exists():
            roots.append(q)
    if not roots:
        raise HttpError(404, "Folder not found")
    with _lock:
        if any(j["state"] == "running" for j in _jobs.values()):
            raise HttpError(409, "An import is already running")
        jid = uuid.uuid4().hex[:12]
        job = {"id": jid, "state": "running", "scanned": 0, "done": 0, "total": 0, "imported": 0, "skipped": 0,
               "failed": 0, "collections": 0, "text": "", "error": "", "errors": [], "skipReasons": {}, "cancel": False}
        _jobs[jid] = job
    threading.Thread(target=_run, args=(job, req.ctx, roots), name=f"bbc-styles-{jid}", daemon=True).start()
    return ok(job=jid)


@router.get("/api/styles/import/status")
def import_status(req):
    job = _jobs.get(str(req.query.get("job") or ""))
    if not job:
        raise HttpError(404, "Unknown job")
    return ok(**{k: v for k, v in job.items() if k != "cancel"})


@router.post("/api/styles/import/cancel")
def import_cancel(req):
    job = _jobs.get(str(req.json().get("job") or ""))
    if job:
        job["cancel"] = True
    return ok()
