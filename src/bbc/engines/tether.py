"""BagBridge 3 — tethered capture manager (phase 7, written by Claude).

One camera at a time. A worker thread owns the camera (every PTP exchange goes through `self._io`, a lock), and:
  - polls the driver for new objects (shots from the app AND from the camera's own shutter button) and downloads
    them into the destination folder with the naming pattern, RAW+JPEG pairs sharing one counter value;
  - optionally copies the develop settings of the previous capture to the new one ("next capture adjustments");
  - grabs live view frames (~12 fps) when live view is on;
  - refreshes the camera properties every 2 s.
State changes bump `rev`; `wait_change(rev, timeout)` lets the UI long-poll. Settings persist in <data>/tether.json.
Transports: simulated cameras (BBC_TETHER_SIM=sony,nikon,canon,fuji), macOS ImageCaptureCore helper, Windows WPD.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import re
import sys
import threading
import time
from pathlib import Path

from bbc.engines.ptp import camera as drivers
from bbc.engines.ptp.proto import PTPError

logger = logging.getLogger("bbc.tether")

DEFAULTS = {"dest": str(Path.home() / "Pictures" / "BagBridge Capture"), "pattern": "{date}_{counter}", "counter": 1,
            "nextAdjust": "none", "autoSelect": True}
_TOKEN = re.compile(r"\{(date|time|counter|orig|camera)(?::(\d))?\}")


def _safe(s: str) -> str:
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", s).strip(" .") or "IMG"


class TetherManager:
    def __init__(self, data_dir: Path):
        self._cfg_file = Path(data_dir) / "tether.json"
        self.settings = dict(DEFAULTS)
        try:
            self.settings.update({k: v for k, v in json.loads(self._cfg_file.read_text("utf-8")).items() if k in DEFAULTS})
        except (OSError, ValueError):
            pass
        self._io = threading.RLock()            # camera access
        self._cv = threading.Condition()        # state changes
        self.rev = 0
        self.cam = None
        self.transport = None
        self.camera_info = None
        self.error = ""
        self.busy = False
        self.live_wanted = False
        self.props: list = []
        self.last_capture = None
        self._frame: bytes | None = None
        self._frame_seq = 0
        self._worker = None
        self._stop = threading.Event()
        self._last_orig = None
        self._last_file = None
        self._cams: dict = {}

    # ---------------------------------------------------------------- state
    def _bump(self):
        with self._cv:
            self.rev += 1
            self._cv.notify_all()

    def state(self) -> dict:
        return {"rev": self.rev, "connected": self.cam is not None, "busy": self.busy, "error": self.error,
                "liveView": bool(self.cam and self.live_wanted), "camera": self.camera_info, "props": self.props,
                "lastCapture": self.last_capture, "settings": dict(self.settings)}

    def wait_change(self, rev: int, timeout: float) -> dict:
        end = time.time() + max(0.0, timeout)
        with self._cv:
            while self.rev == rev and time.time() < end:
                self._cv.wait(max(0.05, end - time.time()))
        return self.state()

    # ---------------------------------------------------------------- discovery
    def list_cameras(self) -> list[dict]:
        found = []
        sims = [s.strip() for s in os.environ.get("BBC_TETHER_SIM", "").split(",") if s.strip()]
        from bbc.engines.ptp import sim
        for b in sims:
            if b in sim.MODELS:
                found.append({"id": f"sim:{b}", "name": f"{sim.MODELS[b][1]} (simulata)", "brand": b, "transport": "sim"})
        try:
            if sys.platform == "darwin":
                from bbc.engines.ptp import transport_mac
                found += transport_mac.list_cameras()
            elif sys.platform == "win32":
                from bbc.engines.ptp import transport_wpd
                found += transport_wpd.list_cameras()
        except Exception as e:  # noqa: BLE001 - a broken platform transport must not hide the others
            logger.warning("camera discovery failed: %s", e)
        self._cams = {c["id"]: c for c in found}
        return found

    # ---------------------------------------------------------------- connection
    def connect(self, cam_id: str) -> dict:
        self.disconnect()
        c = self._cams.get(cam_id) or next((x for x in self.list_cameras() if x["id"] == cam_id), None)
        if not c:
            raise RuntimeError("Camera not found")
        try:
            if c["transport"] == "sim":
                from bbc.engines.ptp import sim
                t = sim.SimTransport(c["brand"])
            elif c["transport"] == "mac":
                from bbc.engines.ptp import transport_mac
                t = transport_mac.open_camera(cam_id)
            else:
                from bbc.engines.ptp import transport_wpd
                t = transport_wpd.open_camera(cam_id, c["brand"])
            cam = drivers.make(c["brand"], t)
            with self._io:
                cam.connect()
                props = self._safe_props(cam)
        except Exception as e:  # noqa: BLE001
            logger.warning("tether connect failed: %s", e)
            try:
                t.close()  # type: ignore[possibly-undefined]
            except Exception:  # noqa: BLE001
                pass
            raise RuntimeError(str(e) or "Cannot connect to the camera") from e
        info = cam.info
        self.transport, self.cam, self.props, self.error = t, cam, props, ""
        self.camera_info = {"id": cam_id, "name": (info.model if info and info.model else c["name"]), "brand": c["brand"],
                            "model": info.model if info else "", "serial": info.serial if info else "",
                            "manufacturer": info.manufacturer if info else "", "liveView": cam.supports_live(),
                            "transport": c["transport"]}
        self._stop.clear()
        self._worker = threading.Thread(target=self._run, name="tether", daemon=True)
        self._worker.start()
        logger.info("tether connected: %s (%s)", self.camera_info["name"], c["transport"])
        self._bump()
        return self.state()

    def disconnect(self) -> dict:
        if self.cam is None:
            return self.state()
        self._stop.set()
        if self._worker and self._worker is not threading.current_thread():
            self._worker.join(timeout=5)
        with self._io:
            try:
                self.cam.close()
            finally:
                try:
                    self.transport.close()
                except Exception:  # noqa: BLE001
                    pass
        self.cam = self.transport = self.camera_info = None
        self.props, self.live_wanted, self.busy, self._frame = [], False, False, None
        self._bump()
        return self.state()

    def _lost(self, e: Exception):
        logger.warning("tether: camera lost: %s", e)
        self.error = str(e)
        threading.Thread(target=self.disconnect, daemon=True).start()

    # ---------------------------------------------------------------- worker
    def _safe_props(self, cam) -> list:
        try:
            return cam.props()
        except (PTPError, ValueError) as e:
            logger.info("tether props: %s", e)
            return self.props

    def _run(self):
        last_poll = last_props = 0.0
        errors = 0
        while not self._stop.is_set():
            now = time.time()
            try:
                if self.live_wanted and self.cam.live:
                    with self._io:
                        f = self.cam.live_frame()
                    if f:
                        self._frame, self._frame_seq = f, self._frame_seq + 1
                if now - last_poll > (0.5 if self.live_wanted else 0.25) and not self.busy:
                    last_poll = now
                    self._collect()
                if now - last_props > 2.0 and not self.busy:
                    last_props = now
                    with self._io:
                        p = self._safe_props(self.cam)
                    if p != self.props:
                        self.props = p
                        self._bump()
                errors = 0
            except Exception as e:  # noqa: BLE001
                errors += 1
                if errors >= 5:
                    self._lost(e)
                    return
                time.sleep(0.3)
            self._stop.wait(0.08 if self.live_wanted else 0.1)

    def _collect(self, wait_for: float = 0.0) -> list[str]:
        """Download every new object; with wait_for > 0, keep polling until at least one file arrives."""
        files: list[str] = []
        end = time.time() + wait_for
        while True:
            with self._io:
                refs = self.cam.poll()
                for ref in refs:
                    name, data = self.cam.download(ref)
                    if data:
                        files.append(self._save(name, data))
            if files:
                # RAW+JPEG: the second file of a pair usually follows within a moment
                time.sleep(0.3)
                with self._io:
                    for ref in self.cam.poll():
                        name, data = self.cam.download(ref)
                        if data:
                            files.append(self._save(name, data))
                break
            if time.time() >= end:
                break
            time.sleep(0.15)
        if files:
            self.last_capture = {"files": files, "at": time.time()}
            if self.live_wanted and not self.cam.live:
                try:
                    with self._io:
                        self.cam.live_start()
                except PTPError:
                    pass
            self._bump()
        return files

    def _save(self, cam_name: str, data: bytes) -> str:
        s = self.settings
        dest = Path(s["dest"])
        dest.mkdir(parents=True, exist_ok=True)
        stem, ext = os.path.splitext(cam_name or "IMG.JPG")
        if self._last_orig != stem:                       # a new shot (not the JPEG twin of the last RAW)
            if self._last_orig is not None:
                s["counter"] = int(s["counter"]) + 1
            self._last_orig = stem
        now = dt.datetime.now()
        model = (self.camera_info or {}).get("model") or ""

        def tok(m):
            k, w = m.group(1), m.group(2)
            if k == "date":
                return now.strftime("%Y%m%d")
            if k == "time":
                return now.strftime("%H%M%S")
            if k == "counter":
                return str(int(s["counter"])).zfill(int(w) if w else 4)
            if k == "orig":
                return stem
            return model
        base = _safe(_TOKEN.sub(tok, s["pattern"] or "{orig}"))
        out = dest / f"{base}{ext}"
        i = 1
        while out.exists():
            out = dest / f"{base}_{i}{ext}"
            i += 1
        tmp = out.with_name(out.name + ".part")
        tmp.write_bytes(data)
        os.replace(tmp, out)
        self._persist()
        if s.get("nextAdjust") == "last" and self._last_file and Path(self._last_file).suffix.lower() == out.suffix.lower():
            self._copy_adjustments(self._last_file, out)
        self._last_file = str(out)
        logger.info("tether: saved %s (%d bytes)", out, len(data))
        return str(out)

    @staticmethod
    def _copy_adjustments(src: str, dst: Path):
        try:
            from bbc.engines import devsettings
            r = devsettings.read(src)
            if r.get("exists"):
                st = {k: v for k, v in r["settings"].items() if k not in ("layers",)}
                devsettings.write(str(dst), st)
        except Exception as e:  # noqa: BLE001
            logger.info("tether: next-capture adjustments not copied: %s", e)

    # ---------------------------------------------------------------- actions
    def capture(self) -> dict:
        if self.cam is None:
            raise RuntimeError("No camera connected")
        if self.busy:
            raise RuntimeError("Busy")
        self.busy = True
        self._bump()
        try:
            with self._io:
                self.cam.capture()
            files = self._collect(wait_for=30.0)
            if not files:
                raise RuntimeError("The camera did not deliver the picture (focus, card or camera settings)")
            return {"files": files}
        except PTPError as e:
            raise RuntimeError(str(e)) from e
        finally:
            self.busy = False
            self._bump()

    def set_prop(self, key: str, value: int) -> dict:
        if self.cam is None:
            raise RuntimeError("No camera connected")
        try:
            with self._io:
                self.cam.set_prop(key, int(value))
                self.props = self._safe_props(self.cam)
        except PTPError as e:
            raise RuntimeError(str(e)) from e
        self._bump()
        return self.state()

    def live_view(self, on: bool) -> dict:
        if self.cam is None:
            raise RuntimeError("No camera connected")
        try:
            with self._io:
                if on and not self.cam.live:
                    self.cam.live_start()
                elif not on and self.cam.live:
                    self.cam.live_stop()
        except PTPError as e:
            raise RuntimeError(str(e)) from e
        self.live_wanted = bool(on)
        if not on:
            self._frame = None
        self._bump()
        return self.state()

    def live_frame(self):
        return self._frame, self._frame_seq

    def configure(self, body: dict) -> dict:
        s = dict(self.settings)
        if body.get("dest"):
            p = Path(str(body["dest"])).expanduser()
            if not p.is_absolute():
                raise ValueError("Destination must be an absolute folder")
            s["dest"] = str(p)
        if "pattern" in body:
            pat = str(body["pattern"]).strip()
            if not pat or any(c in _TOKEN.sub("", pat) for c in '/\\:*?"<>|'):
                raise ValueError("Invalid file name pattern")
            s["pattern"] = pat[:120]
        if "counter" in body:
            try:
                s["counter"] = max(1, min(10 ** 7, int(body["counter"])))
            except (TypeError, ValueError) as e:
                raise ValueError("Invalid counter") from e
            self._last_orig = None
        if "nextAdjust" in body:
            if body["nextAdjust"] not in ("none", "last"):
                raise ValueError("Invalid adjustments mode")
            s["nextAdjust"] = body["nextAdjust"]
        if "autoSelect" in body:
            s["autoSelect"] = bool(body["autoSelect"])
        self.settings = s
        self._persist()
        self._bump()
        return self.state()

    def _persist(self):
        try:
            self._cfg_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._cfg_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.settings, indent=2), "utf-8")
            os.replace(tmp, self._cfg_file)
        except OSError as e:
            logger.info("tether settings not saved: %s", e)


_lock = threading.Lock()


def manager(ctx) -> TetherManager:
    m = getattr(ctx, "tether", None)
    if m is None:
        with _lock:
            m = getattr(ctx, "tether", None)
            if m is None:
                m = ctx.tether = TetherManager(ctx.data_dir)
    return m
