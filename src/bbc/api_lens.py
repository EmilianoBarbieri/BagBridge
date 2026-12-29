"""BagBridge 3 — Lens HTTP API (phase 6b; Qwen draft, reviewed by Claude).

Routes:
  GET  /api/develop/lenses?q=              → list matching profiles
  GET  /api/develop/lens/match?path=       → match lens from EXIF
  GET  /api/develop/lens/profile?id=&path= → profile + evaluated values

Database: lensfun_db.json (Lensfun, CC-BY-SA 3.0).
"""

from __future__ import annotations

import logging

from bbc.api_develop import _target
from bbc.engines import exif, lenses
from bbc.http_core import HttpError, Router, ok

logger = logging.getLogger("bbc.api_lens")
router = Router()


@router.get("/api/develop/lenses")
def list_lenses(req):
    q = str(req.query.get("q") or "")
    return ok(lenses=lenses.search(q, 300))


@router.get("/api/develop/lens/match")
def match_lens(req):
    path = req.query.get("path")
    if not path:
        raise HttpError(400, "Missing path")
    _s, real, _vc = _target(path)
    exif_data = exif.read_exif(real)
    result = lenses.match(exif_data)
    return ok(match=result)


@router.get("/api/develop/lens/profile")
def get_profile(req):
    profile_id = str(req.query.get("id") or "")
    path = req.query.get("path")
    if not profile_id:
        raise HttpError(400, "Missing id")
    profile = lenses.get(profile_id)
    if profile is None:
        raise HttpError(404, "Lens not found")
    focal = fnumber = None
    if path:
        _s, real, _vc = _target(path)
        exif_data = exif.read_exif(real)
        focal, fnumber = exif_data.get("focal"), exif_data.get("fnumber")
    evaluated = lenses.evaluate(profile, focal, fnumber)
    return ok(profile={"id": profile["id"], "brand": profile["brand"], "name": profile["name"], **evaluated})
