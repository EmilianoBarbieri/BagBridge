"""BagBridge 3 — AI mask HTTP API (phase 6c, written by Claude).

GET  /api/ai/status                         → {available: {subject, depth, object}, providers, folder}
POST /api/ai/mask {path, mode}              mode subject | background | depth | sky | person | face
                                            → {png: base64 PNG MASK_SIZE², grey; count: people / faces found}
                                            (depth: 1 = nearest; the client turns a near/far range into a mask)
POST /api/ai/object {path, points}          points [[x, y, label]] normalised to the source, label 1 include / 0 exclude
Masks are in source coordinates (see engines/ai.py). Results are cached per file (subject, depth) and the SAM image
embedding is cached, so further clicks on the same photo answer in a few tens of milliseconds.
"""

from __future__ import annotations

import base64
import logging
import threading
from collections import OrderedDict

from bbc.api_develop import _cache, _target
from bbc.engines import ai
from bbc.http_core import HttpError, Router, ok

logger = logging.getLogger("bbc.api_ai")
router = Router()
_lock = threading.Lock()
_images: OrderedDict = OrderedDict()      # key → uint8 sRGB image
_results: OrderedDict = OrderedDict()     # (key, mode) → float map


def _key(real) -> str:
    st = real.stat()
    return f"{real}|{st.st_mtime_ns}|{st.st_size}"


def _remember(d: OrderedDict, k, v, n: int):
    with _lock:
        d[k] = v
        d.move_to_end(k)
        while len(d) > n:
            d.popitem(last=False)


def _image(req, real):
    k = _key(real)
    with _lock:
        if k in _images:
            _images.move_to_end(k)
            return k, _images[k]
    img = ai.engine().display_image(_cache(req.ctx).preview(real))
    _remember(_images, k, img, 2)
    return k, img


def _run(fn):
    try:
        return fn()
    except FileNotFoundError as e:
        raise HttpError(503, "AI model not available") from e
    except ImportError as e:
        raise HttpError(503, "AI runtime not available") from e


@router.get("/api/ai/status")
def status(req):
    return ok(**ai.status())


@router.post("/api/ai/mask")
def mask(req):
    body = req.json()
    _s, real, _vc = _target(body.get("path"))
    mode = str(body.get("mode") or "")
    if mode not in ("subject", "background", "depth", "sky", "person", "face"):
        raise HttpError(400, "Invalid mode")
    k, img = _image(req, real)
    if mode in ("sky", "person", "face"):
        with _lock:
            hit = _results.get((k, mode))
        if hit is None:
            e = ai.engine()
            if mode == "sky":
                hit = (_run(lambda: e.sky(img)), 1)
            else:
                hit = _run(lambda: e.people(k, img) if mode == "person" else e.faces(k, img))
            _remember(_results, (k, mode), hit, 8)
        m, count = hit
        if m is None:
            return ok(png=None, count=0)
        return ok(png=base64.b64encode(ai.AIEngine.to_png(m)).decode("ascii"), count=count)
    base = "depth" if mode == "depth" else "subject"
    with _lock:
        m = _results.get((k, base))
    if m is None:
        e = ai.engine()
        m = _run(lambda: e.depth(img) if base == "depth" else e.subject(img))
        _remember(_results, (k, base), m, 6)
    if mode == "background":
        m = 1.0 - m
    return ok(png=base64.b64encode(ai.AIEngine.to_png(m)).decode("ascii"))


@router.post("/api/ai/object")
def obj(req):
    body = req.json()
    _s, real, _vc = _target(body.get("path"))
    pts = []
    for p in body.get("points") or []:
        try:
            x, y, lab = float(p[0]), float(p[1]), int(p[2])
        except (TypeError, ValueError, IndexError):
            continue
        if 0.0 <= x <= 1.0 and 0.0 <= y <= 1.0:
            pts.append((x, y, 1 if lab else 0))
    if not pts or not any(l for _x, _y, l in pts):
        raise HttpError(400, "At least one point to include is needed")
    k, img = _image(req, real)
    m = _run(lambda: ai.engine().object(k, img, pts[:16]))
    return ok(png=base64.b64encode(ai.AIEngine.to_png(m)).decode("ascii"))
