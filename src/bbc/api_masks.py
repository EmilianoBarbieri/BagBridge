"""BagBridge 3 — develop HTTP API for raster layer masks (phase 6c; Qwen draft, reviewed by Claude).

GET  /api/develop/mask?path=&file=           → Response(200, body=png bytes, content_type="image/png", headers={"Cache-Control": "no-store"}); 404 "Mask not found"
POST /api/develop/mask {path, layerId, png}  → png is base64 (a "data:image/png;base64," prefix is allowed) → ok(maskFile=name); 400 on invalid data
POST /api/develop/mask/delete {path, file}   → ok(deleted=bool)
POST /api/develop/mask/refine {path, png, op, amount} → ok(png=base64) — expand, contract, feather, smooth, contrast,
     refine (guided by the image, phase 9)
"""

from __future__ import annotations

import base64
import logging
import re
from pathlib import Path

from bbc.api_develop import _target
from bbc.engines import masks
from bbc.http_core import HttpError, Response, Router, ok

logger = logging.getLogger("bbc.api_masks")
router = Router()


def _strip_data_uri(raw: str) -> bytes:
    """Strip a data:image/png;base64, prefix if present, then decode."""
    m = re.match(r"^data:image/png;base64,", raw, re.IGNORECASE)
    if m:
        raw = raw[m.end():]
    return base64.b64decode(raw, validate=True)


@router.get("/api/develop/mask")
def get_mask(req):
    path = req.query.get("path")
    file = req.query.get("file")
    if not path or not file:
        raise HttpError(400, "Missing path or file")
    s, _real, _vc = _target(path)
    data = masks.read(s, str(file))
    if data is None:
        raise HttpError(404, "Mask not found")
    return Response(status=200, body=data, content_type="image/png",
                    headers={"Cache-Control": "no-store"})


@router.post("/api/develop/mask")
def post_mask(req):
    body = req.json()
    path = body.get("path")
    layer_id = str(body.get("layerId") or "")
    raw_png = body.get("png")
    if not path or not raw_png:
        raise HttpError(400, "Missing path or png")
    try:
        png_data = _strip_data_uri(str(raw_png))
    except Exception:
        raise HttpError(400, "Invalid PNG data")
    s, _real, _vc = _target(path)
    try:
        fname = masks.write(s, layer_id, png_data)
    except FileNotFoundError:
        raise HttpError(404, "Not found")
    except ValueError as e:
        raise HttpError(400, str(e))
    return ok(maskFile=fname)


@router.post("/api/develop/mask/delete")
def delete_mask(req):
    body = req.json()
    path = body.get("path")
    file = str(body.get("file") or "")
    if not path or not file:
        raise HttpError(400, "Missing path or file")
    s, _real, _vc = _target(path)
    deleted = masks.delete(s, file)
    return ok(deleted=deleted)


_guide_cache: dict = {}


@router.post("/api/develop/mask/refine")
def refine_mask(req):
    """Phase 9 (Claude): mask refinement on the server (numpy). The image guide for "refine" is the develop source."""
    import io
    import numpy as np
    from PIL import Image
    from bbc.api_develop import _cache
    from bbc.engines import maskrefine
    body = req.json()
    path, op = body.get("path"), str(body.get("op") or "")
    try:
        amount = float(body.get("amount") or 0)
    except (TypeError, ValueError):
        raise HttpError(400, "Invalid amount")
    if not path or not body.get("png"):
        raise HttpError(400, "Missing path or png")
    try:
        im = Image.open(io.BytesIO(_strip_data_uri(str(body["png"])))).convert("L")
    except Exception:
        raise HttpError(400, "Invalid PNG data")
    if im.size != (masks.SIZE, masks.SIZE):
        im = im.resize((masks.SIZE, masks.SIZE), Image.BILINEAR)
    m = np.asarray(im, dtype=np.uint8)
    guide = None
    if op == "refine":
        s, real, _vc = _target(path)
        key = str(real)
        guide = _guide_cache.get(key)
        if guide is None:
            src = _cache(req.ctx).preview(real)
            guide = maskrefine.guide_from_source(src.data, masks.SIZE)
            _guide_cache.clear()
            _guide_cache[key] = guide
    try:
        out = maskrefine.refine(m, op, amount, guide)
    except ValueError as e:
        raise HttpError(400, str(e))
    buf = io.BytesIO()
    Image.fromarray(out, mode="L").save(buf, "PNG", compress_level=1)
    return ok(png=base64.b64encode(buf.getvalue()).decode("ascii"))
