"""BagBridge 3 — macOS PTP transport: talks to the `bbc-ptp` helper (native/mac/bbc_ptp.m, ImageCaptureCore).

One helper process for the whole app (camera list and the open session). Helper search order: $BBC_PTP_HELPER,
<src>/../bin/bbc-ptp (packaged app), ~/BAGBRIDGE_C_build/bin/bbc-ptp (development). Written by Claude, phase 7.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import queue
import subprocess
import threading
import time
from pathlib import Path

from bbc.engines.ptp.camera import brand_of
from bbc.engines.ptp.proto import Event, Response

logger = logging.getLogger("bbc.tether")


def helper_path() -> Path | None:
    cands = [os.environ.get("BBC_PTP_HELPER", ""), str(Path(__file__).resolve().parents[3] / "bin" / "bbc-ptp"),
             str(Path.home() / "BAGBRIDGE_C_build" / "bin" / "bbc-ptp")]
    for c in cands:
        if c and Path(c).is_file() and os.access(c, os.X_OK):
            return Path(c)
    return None


class Helper:
    def __init__(self, exe: Path):
        self.p = subprocess.Popen([str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  bufsize=0)
        self.lock = threading.Lock()
        self.waiters: dict[int, queue.Queue] = {}
        self.events: queue.Queue = queue.Queue()
        self.next_id = 0
        self.started = time.time()
        threading.Thread(target=self._reader, name="bbc-ptp-reader", daemon=True).start()

    def alive(self) -> bool:
        return self.p.poll() is None

    def _reader(self):
        for line in self.p.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if "event" in msg:
                self.events.put(msg)
                continue
            q = self.waiters.pop(msg.get("id"), None)
            if q:
                q.put(msg)
        for q in list(self.waiters.values()):
            q.put({"ok": False, "error": "PTP helper stopped"})

    def call(self, cmd: dict, timeout: float) -> dict:
        with self.lock:
            self.next_id += 1
            rid = self.next_id
            q: queue.Queue = queue.Queue()
            self.waiters[rid] = q
            self.p.stdin.write((json.dumps({**cmd, "id": rid}) + "\n").encode())
            self.p.stdin.flush()
        try:
            return q.get(timeout=timeout)
        except queue.Empty:
            self.waiters.pop(rid, None)
            return {"ok": False, "error": "PTP helper timeout"}


_helper: Helper | None = None
_hl = threading.Lock()


def _get() -> Helper | None:
    global _helper
    with _hl:
        if _helper is None or not _helper.alive():
            exe = helper_path()
            if not exe:
                return None
            _helper = Helper(exe)
            time.sleep(1.2)                      # first device discovery by ImageCaptureCore
        return _helper


def list_cameras() -> list[dict]:
    h = _get()
    if not h:
        return []
    r = h.call({"cmd": "list"}, 5.0)
    out = []
    for c in r.get("cameras", []) if r.get("ok") else []:
        out.append({"id": f"mac:{c['index']}:{c.get('serial') or c.get('name')}", "name": c.get("name") or "Camera",
                    "brand": brand_of(int(c.get("vid") or 0), c.get("name", "")), "transport": "mac", "index": c["index"]})
    return out


class MacTransport:
    name = "mac"

    def __init__(self, helper: Helper, index: int):
        self.h = helper
        r = helper.call({"cmd": "open", "index": index}, 20.0)
        if not r.get("ok"):
            raise RuntimeError(r.get("error") or "Cannot open the camera")
        while not helper.events.empty():            # drop events from before the session
            helper.events.get_nowait()

    def transact(self, op, params=(), data=None, timeout=10.0) -> Response:
        cmd = {"cmd": "ptp", "op": int(op), "params": [int(p) & 0xFFFFFFFF for p in params or []], "timeout": float(timeout)}
        if data:
            cmd["data"] = base64.b64encode(data).decode("ascii")
        r = self.h.call(cmd, timeout + 5.0)
        if not r.get("ok"):
            raise RuntimeError(r.get("error") or "PTP error")
        if r.get("dataFile"):
            f = Path(r["dataFile"])
            try:
                blob = f.read_bytes()
            finally:
                f.unlink(missing_ok=True)
        else:
            blob = base64.b64decode(r.get("data") or "")
        return Response(int(r.get("rc") or 0), list(r.get("params") or []), blob)

    def events(self) -> list[Event]:
        out = []
        while True:
            try:
                e = self.h.events.get_nowait()
            except queue.Empty:
                return out
            if e.get("event") == "ptp":
                out.append(Event(int(e.get("code") or 0), list(e.get("params") or [])))
            elif e.get("event") == "removed":
                raise RuntimeError("Camera disconnected")

    def close(self):
        try:
            self.h.call({"cmd": "close"}, 5.0)
        except Exception:  # noqa: BLE001
            pass


def open_camera(cam_id: str) -> MacTransport:
    h = _get()
    if not h:
        raise RuntimeError("PTP helper not available")
    cams = {c["id"]: c for c in list_cameras()}
    c = cams.get(cam_id) or next((x for x in cams.values() if x["id"].split(":", 2)[2] == cam_id.split(":", 2)[2]), None)
    if not c:
        raise RuntimeError("Camera not found")
    return MacTransport(h, int(c["index"]))
