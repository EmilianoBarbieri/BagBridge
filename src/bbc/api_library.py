"""BagBridge 3 — library HTTP API (SPEC §11.5): folders, metadata, thumbnails, file operations, batch rename.
(Qwen's task looped without output; written in review, see _dev/REVIEW_LOG.md.)"""

from __future__ import annotations

import concurrent.futures
import logging
import os
import platform
import threading
from pathlib import Path

from bbc.api_system import normalize_user_path
from bbc.engines import exif as exifmod
from bbc.engines import devsettings, fileops, filetypes, rename, xmp
from bbc.engines.thumbs import ThumbService, snap_size
from bbc.http_core import HttpError, Router, bytes_response, error, file_response, ok

logger = logging.getLogger("bbc.api_library")
router = Router()

_pool: concurrent.futures.ThreadPoolExecutor | None = None
_lock = threading.Lock()
_EXISTS = "A file with this name already exists"
_IS_WIN = platform.system() == "Windows"


def _executor() -> concurrent.futures.ThreadPoolExecutor:
    global _pool
    with _lock:
        if _pool is None:
            _pool = concurrent.futures.ThreadPoolExecutor(max_workers=8, thread_name_prefix="bbc-meta")
        return _pool


def _thumbs(ctx) -> ThumbService:
    svc = getattr(ctx, "thumbs", None)
    if svc is None:
        with _lock:
            svc = getattr(ctx, "thumbs", None)
            if svc is None:
                svc = ThumbService(ctx.cache_dir, int(ctx.prefs.get("thumbCacheMB") or 2048))
                svc.start_maintenance()
                ctx.thumbs = svc
    return svc


def _path(raw, must_exist: bool = True) -> Path:
    s = normalize_user_path(raw if isinstance(raw, str) else "")
    if not s:
        raise HttpError(400, "Missing path")
    p = Path(s)
    if must_exist and not os.path.lexists(devsettings.split_path(s)[0]):
        raise HttpError(404, "Not found")
    return p


def _is_variant(p: Path) -> bool:
    return devsettings.split_path(p)[1] is not None


def _paths(body: dict, key: str = "paths", limit: int = 1000) -> list[Path]:
    v = body.get(key)
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
        raise HttpError(400, f"'{key}' must be a list of paths")
    if len(v) > limit:
        raise HttpError(400, "Too many paths")
    return [Path(normalize_user_path(x)) for x in v if normalize_user_path(x)]


# ------------------------------------------------------------------ folders
def _parent_of(p: Path) -> str:
    s = str(p)
    if s.startswith("\\\\"):
        parts = [x for x in s.strip("\\").split("\\") if x]
        return "\\\\" + "\\".join(parts[:-1]) if len(parts) > 2 else ""
    return "" if p.parent == p else str(p.parent)


def _crumbs(p: Path) -> list[dict]:
    s = str(p)
    if s.startswith("\\\\"):
        parts = [x for x in s.strip("\\").split("\\") if x]
        acc = "\\\\" + "\\".join(parts[:2])
        out = [{"name": acc, "path": acc}]
        for part in parts[2:]:
            acc += "\\" + part
            out.append({"name": part, "path": acc})
        return out
    out, acc = [], None
    for part in p.parts:
        acc = Path(part) if acc is None else acc / part
        name = part.rstrip("\\/") or part
        out.append({"name": name, "path": str(acc)})
    return out


@router.get("/api/folder/list")
def folder_list(req):
    folder = _path(req.query.get("path"))
    if not folder.is_dir():
        raise HttpError(400, "Not a folder")
    show_hidden = bool(req.ctx.prefs.get("showHidden"))
    items, names = [], set()
    try:
        with os.scandir(folder) as it:
            entries = list(it)
    except PermissionError:
        raise HttpError(403, "Permission denied")
    except OSError as e:
        raise HttpError(400, str(e) or "Cannot read the folder")
    for e in entries:
        names.add(e.name.lower())
    for e in entries:
        if filetypes.is_hidden(e.name, show_hidden):
            continue
        try:
            is_dir = e.is_dir()                       # follows symlinks
            st = e.stat()
        except OSError:
            continue
        low = e.name.lower()
        stem = low.rsplit(".", 1)[0] if "." in low[1:] else low
        has_xmp = (not is_dir) and (low + ".xmp" in names or (stem + ".xmp" in names and stem + ".xmp" != low))
        items.append({
            "name": e.name, "path": e.path, "isDir": is_dir, "kind": filetypes.classify(e.name, is_dir),
            "ext": "" if is_dir else (low.rsplit(".", 1)[1] if "." in low[1:] else ""),
            "size": 0 if is_dir else st.st_size, "mtime": st.st_mtime, "xmp": has_xmp,
        })
    items.sort(key=lambda i: (not i["isDir"], filetypes.natural_key(i["name"])))
    # develop settings (2.x/3 sidecars) and variants, read once per folder
    sdir = devsettings.settings_dir(folder)
    developed = set()
    if sdir.is_dir():
        try:
            developed = {e.name[:-len(".bagdev.json")].lower() for e in os.scandir(sdir) if e.name.lower().endswith(".bagdev.json")}
        except OSError:
            developed = set()
    variants = devsettings.list_variants(folder) if developed else {}
    edited = {}
    tdir = devsettings.thumbs_dir(folder)
    if developed and tdir.is_dir():
        try:
            edited = {e.name[:-len(".edited.jpg")].lower(): e.stat().st_mtime for e in os.scandir(tdir) if e.name.lower().endswith(".edited.jpg")}
        except OSError:
            edited = {}
    regen = _thumbs(req.ctx).regen_time
    out = []
    for it in items:
        it["developed"] = (not it["isDir"]) and it["name"].lower() in developed
        it["v"] = max(it["mtime"], edited.get(it["name"].lower(), 0),      # thumbnail version (cache buster)
                      regen(it["path"]) if not it["isDir"] else 0)
        out.append(it)
        for v in variants.get(it["name"].lower(), []) if not it["isDir"] else []:
            out.append({**it, "name": f"{it['name']} ({v['label']})", "path": devsettings.variant_path(Path(it["path"]), v["id"]),
                        "variant": {"id": v["id"], "label": v["label"]}, "master": it["path"], "xmp": False,
                        "developed": True, "mtime": it["mtime"],
                        "v": max(it["v"], v["mtime"], edited.get(f"{it['name']}.vc{v['id']}".lower(), 0),
                                 regen(devsettings.variant_path(Path(it["path"]), v["id"])))})
    items = out
    if req.query.get("remember") == "1":
        try:
            req.ctx.prefs.add_recent(str(folder))
            req.ctx.prefs.update_known({"lastPath": str(folder)})
        except Exception:  # noqa: BLE001 - remembering is best effort
            logger.debug("could not remember %s", folder)
    return ok(path=str(folder), parent=_parent_of(folder), crumbs=_crumbs(folder), items=items)


def _is_local(p: Path) -> bool:
    s = str(p)
    if s.startswith("\\\\"):
        return False
    if _IS_WIN:
        try:
            import ctypes
            return ctypes.windll.kernel32.GetDriveTypeW(s[:3]) != 4
        except Exception:  # noqa: BLE001
            return True
    if s.startswith("/Volumes/"):
        vol = "/Volumes/" + s.split("/")[2]
        return os.path.realpath(vol) == "/"
    return True


@router.get("/api/folder/tree")
def folder_tree(req):
    folder = _path(req.query.get("path"))
    if not folder.is_dir():
        raise HttpError(400, "Not a folder")
    show_hidden = bool(req.ctx.prefs.get("showHidden"))
    subs = []
    try:
        with os.scandir(folder) as it:
            for e in it:
                try:
                    if not filetypes.is_hidden(e.name, show_hidden) and e.is_dir():
                        subs.append(e)
                except OSError:
                    continue
    except PermissionError:
        raise HttpError(403, "Permission denied")
    check = _is_local(folder) and len(subs) <= 200
    out = []
    for e in subs:
        has = True
        if check:
            has = False
            try:
                with os.scandir(e.path) as it2:
                    for c in it2:
                        try:
                            if not filetypes.is_hidden(c.name, show_hidden) and c.is_dir():
                                has = True
                                break
                        except OSError:
                            continue
            except OSError:
                has = False
        out.append({"name": e.name, "path": e.path, "hasChildren": has})
    out.sort(key=lambda f: filetypes.natural_key(f["name"]))
    return ok(folders=out)


# ------------------------------------------------------------------ metadata
_EXIF_KEYS = ("captured", "camera", "iso", "fnumber", "exposure", "focal", "width", "height")
_LABELS = set(xmp.LABEL_IDS) | {""}


@router.post("/api/meta/batch")
def meta_batch(req):
    paths = _paths(req.json())

    def one(p: Path):
        try:
            return str(p), (devsettings.variant_meta(p) if _is_variant(p) else xmp.read_item_metadata_cached(p))
        except OSError:
            return str(p), None

    items = {k: v for k, v in _executor().map(one, paths) if v is not None}
    return ok(items=items)


@router.post("/api/meta/exif-batch")
def meta_exif_batch(req):
    paths = [p for p in _paths(req.json()) if not devsettings.split_path(p)[0].is_dir()]

    def one(p: Path):
        e = exifmod.read_exif(devsettings.split_path(p)[0])
        return str(p), {k: e.get(k) for k in _EXIF_KEYS}

    return ok(items=dict(_executor().map(one, paths)))


@router.get("/api/meta/details")
def meta_details(req):
    vp = _path(req.query.get("path"))
    p, vc = devsettings.split_path(vp)
    st = p.stat()
    is_dir = p.is_dir()
    sidecar = "" if is_dir else next((str(c) for c in xmp.sidecar_candidates(p) if c.is_file()), "")
    meta = devsettings.variant_meta(vp) if vc else xmp.read_item_metadata_cached(p)
    return ok(meta=meta, exif={} if is_dir else exifmod.read_exif(p), variant=vc,
              file={"path": str(p), "name": p.name, "size": 0 if is_dir else st.st_size, "mtime": st.st_mtime,
                    "kind": filetypes.classify(p.name, is_dir), "ext": "" if is_dir else p.suffix.lower().lstrip(".")},
              sidecar=sidecar)


def _validate_updates(u) -> dict:
    if not isinstance(u, dict) or not u:
        raise HttpError(400, "Missing updates")
    out = {}
    for k, v in u.items():
        if k == "rating":
            if isinstance(v, bool) or not isinstance(v, int) or not -1 <= v <= 5:
                raise HttpError(400, "Invalid rating")
        elif k == "label":
            if not isinstance(v, str) or v not in _LABELS:
                raise HttpError(400, "Invalid label")
        elif k in ("tags", "addTags", "removeTags"):
            if not isinstance(v, list) or not all(isinstance(t, str) and len(t) <= 200 for t in v):
                raise HttpError(400, f"Invalid {k}")
        elif k == "notes":
            if not isinstance(v, str) or len(v) > 10000:
                raise HttpError(400, "Invalid notes")
        else:
            raise HttpError(400, f"Unknown field: {k}")
        out[k] = v
    return out


@router.post("/api/meta/set")
def meta_set(req):
    body = req.json()
    paths = _paths(body)
    updates = _validate_updates(body.get("updates"))
    embed = bool(req.ctx.prefs.get("embedXmp", True))
    sync = bool(req.ctx.prefs.get("syncOsLabels", True))
    items, errors = {}, []
    for p in paths:
        try:
            if _is_variant(p):
                items[str(p)] = devsettings.write_variant_meta(p, updates)
                continue
            if not p.exists():
                raise FileNotFoundError("Not found")
            items[str(p)] = xmp.write_item_metadata(p, updates, embed=embed, sync_finder=sync)
        except Exception as e:  # noqa: BLE001 - per-file errors are reported, the batch goes on
            logger.warning("metadata write failed for %s: %s", p, e)
            errors.append({"path": str(p), "error": str(e) or "Write failed"})
    return ok(items=items, errors=errors)


# ------------------------------------------------------------------ thumbnails
def _image(data: bytes | None):
    if not data:
        return error(404, "No thumbnail")
    return bytes_response(data, "image/jpeg", max_age=31536000, immutable=True)


def _thumb_source(p: Path) -> Path:
    """The developed thumbnail (variant, then master) when present, else the file itself."""
    real, vc = devsettings.split_path(p)
    for cand in ([devsettings.edited_thumb(real, vc)] if vc else []) + [devsettings.edited_thumb(real)]:
        if cand.is_file():
            return cand
    return real


@router.get("/api/thumb")
def thumb(req):
    p = _path(req.query.get("path"))
    try:
        size = int(req.query.get("size") or 256)
    except ValueError:
        size = 256
    return _image(_thumbs(req.ctx).get_thumb(_thumb_source(p), size))


@router.get("/api/preview")
def preview(req):
    p = _path(req.query.get("path"))
    return _image(_thumbs(req.ctx).get_preview(devsettings.split_path(p)[0], full=req.query.get("size") == "full"))


@router.get("/api/file")
def raw_file(req):
    p = _path(req.query.get("path"))
    if p.is_dir():
        raise HttpError(400, "Not a file")
    return file_response(req, p)


@router.post("/api/thumbs/prefetch")
def thumbs_prefetch(req):
    body = req.json()
    paths = _paths(body, limit=2000)
    try:
        size = snap_size(int(body.get("size") or 256))
    except (TypeError, ValueError):
        size = 256
    return ok(queued=_thumbs(req.ctx).prefetch(paths, size))


@router.post("/api/thumbs/regenerate")
def thumbs_regenerate(req):
    """Regenerate previews (phase 9): forget the cached thumbnails / previews / develop sources of these files;
    they are rebuilt on the next request (the client asks again with a new cache buster)."""
    paths = _paths(req.json(), limit=5000)
    svc = _thumbs(req.ctx)
    dev_sources = getattr(req.ctx, "dev_sources", None)
    removed = 0
    seen = set()
    for p in paths:
        real, vc = devsettings.split_path(p)
        cands = [real, devsettings.edited_thumb(real, vc) if vc else devsettings.edited_thumb(real)]
        for cand in cands:
            if str(cand) in seen:
                continue
            seen.add(str(cand))
            if cand.is_file():
                removed += svc.invalidate(cand)
        if dev_sources is not None and real.is_file():
            dev_sources.invalidate(real)
    stamp = svc.mark_regenerated(paths)
    return ok(files=len(paths), removed=removed, v=stamp)


@router.get("/api/thumbs/stats")
def thumbs_stats(req):
    return ok(**_thumbs(req.ctx).stats())


@router.post("/api/thumbs/clear")
def thumbs_clear(req):
    _thumbs(req.ctx).clear()
    return ok()


# ------------------------------------------------------------------ file operations
def _op_error(e: fileops.OpError):
    msg = str(e)
    return error(409 if msg.startswith(_EXISTS) else 400, msg)


@router.post("/api/files/transfer")
def files_transfer(req):
    body = req.json()
    paths = _paths(body)
    dest = _path(body.get("dest"))
    try:
        res = fileops.transfer(paths, dest, str(body.get("op") or ""), str(body.get("conflict") or "rename"))
    except fileops.OpError as e:
        return _op_error(e)
    return ok(**res)


@router.post("/api/files/rename")
def files_rename(req):
    body = req.json()
    p = _path(body.get("path"))
    name = body.get("name")
    if not isinstance(name, str):
        raise HttpError(400, "Missing name")
    try:
        return ok(path=str(fileops.rename_one(p, name)))
    except fileops.OpError as e:
        return _op_error(e)


@router.post("/api/files/mkdir")
def files_mkdir(req):
    body = req.json()
    parent = _path(body.get("parent"))
    name = body.get("name")
    if not isinstance(name, str):
        raise HttpError(400, "Missing name")
    try:
        return ok(path=str(fileops.make_dir(parent, name)))
    except fileops.OpError as e:
        return _op_error(e)


@router.post("/api/files/trash")
def files_trash(req):
    paths = _paths(req.json())
    gone = []
    for p in [p for p in paths if _is_variant(p)]:          # a variant is only its sidecar: delete it
        devsettings.delete_variant(p)
        gone.append(str(p))
    paths = [p for p in paths if not _is_variant(p)]
    present = [p for p in paths if os.path.lexists(p)]
    res = fileops.trash(present)
    res["done"] += gone
    res["errors"] += [{"path": str(p), "error": "Not found"} for p in paths if p not in present]
    return ok(**res)


# ------------------------------------------------------------------ batch rename
def _user_presets(ctx) -> list:
    v = ctx.prefs.get("renamePresets") or []
    return [p for p in v if isinstance(p, dict)]


@router.get("/api/rename/presets")
def rename_presets(req):
    return ok(builtin=rename.BUILTIN_PRESETS, user=_user_presets(req.ctx))


@router.post("/api/rename/presets/save")
def rename_presets_save(req):
    try:
        preset = rename.validate_preset(req.json().get("preset") or {})
    except (ValueError, AttributeError):
        raise HttpError(400, "Invalid preset")
    user = [p for p in _user_presets(req.ctx) if p.get("id") != preset["id"]] + [preset]
    req.ctx.prefs.update_known({"renamePresets": user})
    return ok(user=user)


@router.post("/api/rename/presets/delete")
def rename_presets_delete(req):
    pid = req.json().get("id")
    user = [p for p in _user_presets(req.ctx) if p.get("id") != pid]
    req.ctx.prefs.update_known({"renamePresets": user})
    return ok(user=user)


def _rename_args(req):
    body = req.json()
    paths = [str(p) for p in _paths(body)]
    options = body.get("options") if isinstance(body.get("options"), dict) else {}
    return paths, options


@router.post("/api/rename/preview")
def rename_preview(req):
    paths, options = _rename_args(req)
    return ok(**rename.build_plan(paths, options))


@router.post("/api/rename/apply")
def rename_apply(req):
    paths, options = _rename_args(req)
    plan = rename.build_plan(paths, options)
    if plan["error"] or plan["conflicts"]:
        return error(409, "Plan has conflicts")
    return ok(**rename.apply_plan(paths, options, req.ctx.data_dir / "rename_undo.json"))


@router.post("/api/rename/undo")
def rename_undo(req):
    try:
        return ok(**rename.undo_last(req.ctx.data_dir / "rename_undo.json"))
    except FileNotFoundError:
        return error(409, "Nothing to undo")
