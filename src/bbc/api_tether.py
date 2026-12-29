"""BagBridge 3 — tether HTTP API (phase 7; Qwen draft, reviewed by Claude).

GET  /api/tether/cameras → ok(cameras=m.list_cameras())
POST /api/tether/connect {id} → ok(state=...) ; RuntimeError → HttpError(409, str(e))
POST /api/tether/disconnect → ok(state=...)
GET  /api/tether/state?rev=N&wait=S → if wait given (float seconds, clamp 0..25) and rev given: ok(state=m.wait_change(rev, wait)); else ok(state=m.state())
POST /api/tether/capture → ok(**m.capture()) ; RuntimeError → HttpError(409, str(e))
POST /api/tether/prop {key, value} → ok(state=...) ; KeyError → HttpError(400, "Unknown property"); RuntimeError → 409; value must be int (400 otherwise)
POST /api/tether/liveview {on} → ok(state=m.live_view(bool(on)))
GET  /api/tether/live.jpg → (jpeg, seq) = m.live_frame(); None → HttpError(404, "No live view frame");
  else Response(200, body=jpeg, content_type="image/jpeg", headers={"Cache-Control": "no-store", "X-BBC-Seq": str(seq)})
POST /api/tether/settings {dest?, pattern?, counter?, nextAdjust?, autoSelect?} → ok(state=m.configure(body)) ; ValueError → HttpError(400, str(e)).
  dest, when given and not empty, goes through normalize_user_path (from bbc.api_system) first.
"""

from __future__ import annotations

import logging

from bbc.api_system import normalize_user_path
from bbc.engines.tether import manager
from bbc.http_core import HttpError, Response, Router, ok

logger = logging.getLogger("bbc.api_tether")
router = Router()


@router.get("/api/tether/cameras")
def cameras(req):
    m = manager(req.ctx)
    return ok(cameras=m.list_cameras())


@router.post("/api/tether/connect")
def connect(req):
    m = manager(req.ctx)
    body = req.json()
    cam_id = str(body.get("id") or "")
    try:
        return ok(state=m.connect(cam_id))
    except RuntimeError as e:
        raise HttpError(409, str(e))


@router.post("/api/tether/disconnect")
def disconnect(req):
    m = manager(req.ctx)
    return ok(state=m.disconnect())


@router.get("/api/tether/state")
def state(req):
    m = manager(req.ctx)
    rev_str = req.query.get("rev")
    wait_str = req.query.get("wait")
    if rev_str is not None and wait_str is not None:
        try:
            rev = int(rev_str)
            wait = float(wait_str)
        except (TypeError, ValueError):
            raise HttpError(400, "Invalid rev or wait")
        wait = max(0.0, min(25.0, wait))
        return ok(state=m.wait_change(rev, wait))
    return ok(state=m.state())


@router.post("/api/tether/capture")
def capture(req):
    m = manager(req.ctx)
    try:
        return ok(**m.capture())
    except RuntimeError as e:
        raise HttpError(409, str(e))


@router.post("/api/tether/prop")
def prop(req):
    m = manager(req.ctx)
    body = req.json()
    key = str(body.get("key") or "")
    value = body.get("value")
    if not isinstance(value, int) or isinstance(value, bool):
        raise HttpError(400, "Value must be an integer")
    try:
        return ok(state=m.set_prop(key, value))
    except KeyError:
        raise HttpError(400, "Unknown property")
    except RuntimeError as e:
        raise HttpError(409, str(e))


@router.post("/api/tether/liveview")
def liveview(req):
    m = manager(req.ctx)
    body = req.json()
    try:
        return ok(state=m.live_view(bool(body.get("on"))))
    except RuntimeError as e:
        raise HttpError(409, str(e))


@router.get("/api/tether/live.jpg")
def live_jpg(req):
    m = manager(req.ctx)
    jpeg, seq = m.live_frame()
    if jpeg is None:
        raise HttpError(404, "No live view frame")
    return Response(
        status=200,
        body=jpeg,
        content_type="image/jpeg",
        headers={"Cache-Control": "no-store", "X-BBC-Seq": str(seq)},
    )


@router.post("/api/tether/settings")
def settings(req):
    m = manager(req.ctx)
    body = req.json()
    if "dest" in body and body["dest"]:
        body["dest"] = str(normalize_user_path(str(body["dest"])))
    try:
        return ok(state=m.configure(body))
    except ValueError as e:
        raise HttpError(400, str(e))
