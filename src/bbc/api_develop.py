"""BagBridge 3 — develop HTTP API (phase 5, written by Claude).

GET  /api/develop/source?path=            decode (preview) → metadata: size, full size, matrices, WB multipliers
GET  /api/develop/pixels?path=&res=preview            uint16 LE RGB of the preview
GET  /api/develop/pixels?path=&res=full&x0&y0&x1&y1   uint16 LE RGB rectangle at full resolution (header X-BBC-Region)
GET  /api/develop/settings?path=          settings (path may be "<file>::vc<N>")
POST /api/develop/settings {path, settings}
POST /api/develop/reset {path}
POST /api/develop/thumb {path, jpeg: base64}           thumbnail of the developed image (BagBridge/Cache/Thumbs)
POST /api/develop/variant {path, clone, label} → {path};  POST /api/develop/variant/delete {path}
GET  /api/develop/spaces                  output colour spaces
POST /api/develop/export/begin {path, format, colorSpace, quality, longSide, folder, name, outWidth, outHeight} → job
POST /api/develop/export/band {job, y0, data: base64}
POST /api/develop/export/finish {job} → {file};  POST /api/develop/export/cancel {job}
"""

from __future__ import annotations

import base64
import logging
import re
import threading
from pathlib import Path

from bbc.api_system import normalize_user_path
from bbc.engines import devsettings, export, icc
from bbc.engines.develop import SourceCache, describe, region_bytes
from bbc.engines.filetypes import classify
from bbc.http_core import HttpError, Response, Router, error, ok

logger = logging.getLogger("bbc.api_develop")
router = Router()
_lock = threading.Lock()
_jobs = export.ExportJobs()


def _cache(ctx) -> SourceCache:
    c = getattr(ctx, "dev_sources", None)
    if c is None:
        with _lock:
            c = getattr(ctx, "dev_sources", None)
            if c is None:
                c = ctx.dev_sources = SourceCache(ctx.cache_dir)
    return c


def _target(raw) -> tuple[str, Path, str | None]:
    """→ (normalized string incl. variant suffix, real file path, variant id)."""
    s = normalize_user_path(raw if isinstance(raw, str) else "")
    if not s:
        raise HttpError(400, "Missing path")
    real, vc = devsettings.split_path(s)
    if not real.is_file():
        raise HttpError(404, "Not found")
    if classify(real.name) not in ("raw", "image"):
        raise HttpError(400, "Not an image")
    return devsettings.variant_path(real, vc), real, vc


def _bin(data: bytes, extra: dict | None = None) -> Response:
    return Response(status=200, body=data, content_type="application/octet-stream",
                    headers={"Cache-Control": "no-store", **(extra or {})})


@router.get("/api/develop/source")
def source(req):
    _s, real, _vc = _target(req.query.get("path"))
    try:
        src = _cache(req.ctx).preview(real)
    except Exception as e:  # noqa: BLE001 - corrupt/unsupported files must answer, not crash
        logger.warning("develop decode failed for %s: %s", real, e)
        return error(422, "Cannot decode this file")
    return ok(**describe(src))


@router.get("/api/develop/pixels")
def pixels(req):
    _s, real, _vc = _target(req.query.get("path"))
    try:
        if req.query.get("res") == "full":
            src = _cache(req.ctx).full(real)
            q = {k: int(req.query.get(k) or 0) for k in ("x0", "y0", "x1", "y1")}
            data, reg = region_bytes(src, q["x0"], q["y0"], q["x1"], q["y1"])
            return _bin(data, {"X-BBC-Region": ",".join(map(str, reg))})
        src = _cache(req.ctx).preview(real)
        w, h = src.size
        data, reg = region_bytes(src, 0, 0, w, h)
        return _bin(data, {"X-BBC-Region": ",".join(map(str, reg))})
    except ValueError as e:
        return error(400, str(e))
    except Exception as e:  # noqa: BLE001
        logger.warning("develop pixels failed for %s: %s", real, e)
        return error(422, "Cannot decode this file")


@router.get("/api/develop/settings")
def get_settings(req):
    s, _real, _vc = _target(req.query.get("path"))
    return ok(**devsettings.read(s))


@router.post("/api/develop/settings")
def set_settings(req):
    body = req.json()
    s, _real, _vc = _target(body.get("path"))
    st = body.get("settings")
    if not isinstance(st, dict) or len(str(st)) > 2_000_000:
        raise HttpError(400, "Invalid settings")
    return ok(**devsettings.write(s, st))


@router.post("/api/develop/reset")
def reset(req):
    s, _real, _vc = _target(req.json().get("path"))
    devsettings.reset(s)
    return ok(**devsettings.read(s))


@router.post("/api/develop/thumb")
def save_thumb(req):
    body = req.json()
    _s, real, vc = _target(body.get("path"))
    try:
        data = base64.b64decode(body.get("jpeg") or "", validate=True)
    except ValueError:
        raise HttpError(400, "Invalid image")
    if not data.startswith(b"\xff\xd8") or len(data) > 8 * 1024 * 1024:
        raise HttpError(400, "Invalid image")
    f = devsettings.edited_thumb(real, vc, create_dir=True)
    tmp = f.with_name(f.name + ".tmp-bbc")
    tmp.write_bytes(data)
    tmp.replace(f)
    return ok(path=str(f))


@router.post("/api/develop/variant")
def new_variant(req):
    body = req.json()
    s, _real, _vc = _target(body.get("path"))
    return ok(path=devsettings.create_variant(s, clone=bool(body.get("clone", True)), label=str(body.get("label") or "")))


@router.post("/api/develop/variant/delete")
def del_variant(req):
    s, _real, vc = _target(req.json().get("path"))
    if not vc:
        raise HttpError(400, "Not a variant")
    devsettings.delete_variant(s)
    return ok()


# ------------------------------------------------------------------ user LUTs (phase 6)
_LUT_NAME = re.compile(r"^[^/\\:*?\"<>|\x00-\x1f]{1,80}$")


def _luts_dir(ctx) -> Path:
    d = Path(ctx.data_dir) / "luts"
    d.mkdir(parents=True, exist_ok=True)
    return d


@router.get("/api/develop/luts")
def luts(req):
    names = sorted(p.stem for p in _luts_dir(req.ctx).glob("*.cube"))
    return ok(luts=names)


@router.get("/api/develop/luts/get")
def lut_get(req):
    name = str(req.query.get("name") or "")
    if name.startswith("@"):                 # LUT of an imported style (phase 9)
        from bbc.api_styles import lut_file
        f = lut_file(req.ctx, name)
        if not f:
            raise HttpError(404, "LUT not found")
        return ok(name=name, text=f.read_text("utf-8", errors="replace"))
    f = _luts_dir(req.ctx) / f"{name}.cube"
    if not _LUT_NAME.match(name) or not f.is_file():
        raise HttpError(404, "LUT not found")
    return ok(name=name, text=f.read_text("utf-8", errors="replace"))


@router.post("/api/develop/luts/import")
def lut_import(req):
    src = Path(normalize_user_path(str(req.json().get("path") or "")))
    if src.suffix.lower() != ".cube" or not src.is_file():
        raise HttpError(400, "Choose a .cube file")
    if src.stat().st_size > 64 * 1024 * 1024:
        raise HttpError(413, "LUT too large")
    text = src.read_text("utf-8", errors="replace")
    if "LUT_3D_SIZE" not in text.upper():
        raise HttpError(400, "Only 3D .cube LUTs are supported")
    name = re.sub(r"[^\w .()-]+", "_", src.stem).strip()[:80] or "LUT"
    (_luts_dir(req.ctx) / f"{name}.cube").write_text(text, "utf-8")
    return ok(name=name)


@router.post("/api/develop/luts/delete")
def lut_delete(req):
    name = str(req.json().get("name") or "")
    if _LUT_NAME.match(name):
        (_luts_dir(req.ctx) / f"{name}.cube").unlink(missing_ok=True)
    return ok()


@router.post("/api/develop/dust")
def find_dust(req):
    """Automatic dust detection (phase 9) on the full-resolution source → {spots: [{x, y, r}]} with x, y normalised
    and r in source px, strongest first, plus the source size."""
    from bbc.engines import dust
    body = req.json()
    _s, real, _vc = _target(body.get("path"))
    sens = str(body.get("sensitivity") or "medium")
    src = _cache(req.ctx).full(real)
    h, w = src.data.shape[:2]
    spots = dust.detect(src.data, sens)
    return ok(spots=[{"x": sp["x"] / w, "y": sp["y"] / h, "r": sp["r"], "score": sp["score"]} for sp in spots], size=[w, h])


@router.get("/api/develop/spaces")
def spaces(req):
    return ok(spaces=[{"id": k, "name": v[0]} for k, v in icc.SPACES.items()], formats=list(export.FORMATS))


# ------------------------------------------------------------------ export
@router.post("/api/develop/export/begin")
def export_begin(req):
    body = req.json()
    _s, real, vc = _target(body.get("path"))
    fmt = body.get("format")
    space = body.get("colorSpace")
    if fmt not in export.FORMATS or space not in icc.SPACES:
        raise HttpError(400, "Invalid format or colour space")
    folder = Path(normalize_user_path(str(body.get("folder") or ""))) if body.get("folder") else real.parent
    if not folder.is_dir():
        raise HttpError(404, "Destination folder not found")
    name = str(body.get("name") or "").strip() or (real.stem + (f"_v{vc}" if vc else ""))
    if any(c in name for c in '/\\:*?"<>|'):
        raise HttpError(400, "Invalid name")
    full = _cache(req.ctx).full(real)
    w, h = full.size
    # cropped/rotated output size computed by the client's geometry (bounded: keystone/zoom never exceed 4× the source)
    try:
        ow, oh = int(body.get("outWidth") or 0), int(body.get("outHeight") or 0)
    except (TypeError, ValueError):
        ow = oh = 0
    if 0 < ow <= 4 * max(w, h) and 0 < oh <= 4 * max(w, h) and ow * oh <= 4 * w * h:
        w, h = ow, oh
    opts = {"format": fmt, "colorSpace": space, "quality": int(body.get("quality") or 92),
            "longSide": int(body.get("longSide") or 0), "embedIcc": True}
    job = _jobs.add(export.ExportJob(w, h, opts, export.unique_dest(folder, name, export.FORMATS[fmt])))
    return ok(job=job.id, width=w, height=h, band=job.band, transform=icc.gpu_transform(space), file=str(job.dest))


@router.post("/api/develop/export/band")
def export_band(req):
    body = req.json()
    job = _jobs.get(str(body.get("job") or ""))
    if job is None:
        raise HttpError(404, "Unknown export")
    try:
        job.put_band(int(body.get("y0") or 0), str(body.get("data") or ""))
    except (ValueError, TypeError) as e:
        raise HttpError(400, str(e) or "Bad band")
    return ok(rows=job.rows_done)


@router.post("/api/develop/export/finish")
def export_finish(req):
    jid = str(req.json().get("job") or "")
    job = _jobs.get(jid)
    if job is None:
        raise HttpError(404, "Unknown export")
    if job.rows_done < job.h:
        raise HttpError(409, "Export incomplete")
    try:
        f = job.finish()
    finally:
        _jobs.drop(jid)
    return ok(file=str(f))


@router.post("/api/develop/export/cancel")
def export_cancel(req):
    _jobs.drop(str(req.json().get("job") or ""))
    return ok()
