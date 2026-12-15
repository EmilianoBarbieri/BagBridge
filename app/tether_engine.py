#!/usr/bin/env python3
"""
BagBridge Tether Engine — Gestione Fotocamera USB PTP, Live View e Controllo Remoto.
- Su macOS (Apple Silicon arm64 + Intel x86_64): usa il demone nativo `BagBridgeTether`
  basato su Apple ImageCaptureCore.framework (zero dipendenze esterne, compatibile
  Sony Alpha/ILCE, Nikon, Canon EOS, Fujifilm X/GFX).
- Su Windows 11: rileva eventuali utility/gphoto2 se presenti e mantiene piena compatibilità
  con il workflow Hot Folder + Cartella Destinazione Scatti.
"""

from __future__ import annotations

import atexit
import json
import os
import platform
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Optional

IS_MAC = platform.system() == "Darwin"
IS_WIN = platform.system() == "Windows"


def _find_tether_binary() -> Optional[Path]:
    if not IS_MAC:
        return None
    here = Path(__file__).resolve().parent
    candidates = [
        # Dentro BagBridge.app/Contents/Resources/app/ -> ../../MacOS/BagBridgeTether
        here.parent.parent / "MacOS" / "BagBridgeTether",
        # Modalità sviluppo dentro 01_MAC_ARM/app/native/
        here / "native" / "BagBridgeTether",
    ]
    for c in candidates:
        if c.is_file() and os.access(str(c), os.X_OK):
            return c
    # Fallback dev: compila al volo se clang++ e bagbridge_tether.mm sono presenti
    src = here / "native" / "bagbridge_tether.mm"
    if src.is_file() and Path("/usr/bin/clang++").is_file():
        out_bin = Path(tempfile.gettempdir()) / "BagBridgeTether_dev"
        if not out_bin.is_file() or out_bin.stat().st_mtime < src.stat().st_mtime:
            try:
                subprocess.run(
                    [
                        "/usr/bin/clang++", "-std=c++17", "-fobjc-arc", "-O2",
                        "-mmacosx-version-min=12.0",
                        "-framework", "Foundation", "-framework", "ImageCaptureCore",
                        str(src), "-o", str(out_bin),
                    ],
                    check=True,
                    capture_output=True,
                    timeout=30,
                )
            except Exception:
                return None
        if out_bin.is_file():
            return out_bin
    return None


class TetherController:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._proc: Optional[subprocess.Popen] = None
        self._reader_thread: Optional[threading.Thread] = None
        self._req_id = 0
        self._pending: dict[int, tuple[threading.Event, list[Any]]] = {}
        self._lv_path = Path(tempfile.gettempdir()) / f"bagbridge_lv_{os.getpid()}.jpg"
        self._live_view_on = False
        self._connected = False
        self._recent_shots: list[dict[str, Any]] = []
        self._shot_seq = 0
        self._last_status: dict[str, Any] = {"connected": False}
        self._last_frame_mtime = 0.0
        self._frame_count = 0
        self._fps_t0 = time.monotonic()
        self._fps = 0.0
        atexit.register(self.shutdown)

    def _ensure_daemon(self) -> tuple[bool, str]:
        with self._lock:
            if self._proc and self._proc.poll() is None:
                return True, ""
            bin_path = _find_tether_binary()
            if not bin_path:
                if IS_WIN:
                    return False, "Controllo USB PTP diretto nativo disponibile su macOS; su Windows usa Hot Folder o la utility della fotocamera nella cartella scelta."
                return False, "Motore nativo BagBridgeTether non trovato nel pacchetto."
            try:
                self._proc = subprocess.Popen(
                    [str(bin_path)],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    text=True,
                    bufsize=1,
                )
            except Exception as exc:
                return False, f"Impossibile avviare BagBridgeTether: {exc}"

            ready_ev = threading.Event()

            def _reader(proc: subprocess.Popen) -> None:
                try:
                    assert proc.stdout is not None
                    for raw_line in proc.stdout:
                        line = raw_line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line)
                        except Exception:
                            continue
                        if msg.get("event") == "ready":
                            ready_ev.set()
                            continue
                        if msg.get("event") == "shot_captured":
                            with self._lock:
                                self._shot_seq += 1
                                entry = {
                                    "seq": self._shot_seq,
                                    "path": msg.get("path", ""),
                                    "name": msg.get("name", ""),
                                    "size": msg.get("size", 0),
                                    "counter": msg.get("counter", 1),
                                    "ts": time.time(),
                                }
                                self._recent_shots.insert(0, entry)
                                self._recent_shots = self._recent_shots[:40]
                            try:
                                from develop_engine import DEFAULT_PREVIEW_SIZE, PREVIEW_QUEUE
                                p_str = entry.get("path", "")
                                if p_str:
                                    PREVIEW_QUEUE.enqueue_files([Path(p_str)], target_size=DEFAULT_PREVIEW_SIZE, force=False, high_priority=True)
                            except Exception:
                                pass
                            continue
                        if msg.get("event") == "camera_removed":
                            with self._lock:
                                self._connected = False
                                self._live_view_on = False
                                self._last_status = {"connected": False}
                            continue
                        rid = msg.get("id")
                        if rid is not None:
                            with self._lock:
                                slot = self._pending.pop(int(rid), None)
                            if slot:
                                ev, box = slot
                                box.append(msg)
                                ev.set()
                finally:
                    with self._lock:
                        for _, (ev, _) in list(self._pending.items()):
                            ev.set()
                        self._pending.clear()
                        self._connected = False
                        self._live_view_on = False

            self._reader_thread = threading.Thread(target=_reader, args=(self._proc,), daemon=True)
            self._reader_thread.start()
            ready_ev.wait(timeout=2.5)
            # Breve attesa per permettere a ICDeviceBrowser di elencare le fotocamere già collegate
            time.sleep(0.35)
            return True, ""

    def _send_cmd(self, payload: dict[str, Any], timeout: float = 8.0) -> dict[str, Any]:
        ok_d, err_d = self._ensure_daemon()
        if not ok_d:
            return {"ok": False, "error": err_d, "nativeAvailable": False}
        ev = threading.Event()
        box: list[Any] = []
        with self._lock:
            self._req_id += 1
            rid = self._req_id
            payload = dict(payload)
            payload["id"] = rid
            self._pending[rid] = (ev, box)
            try:
                assert self._proc is not None and self._proc.stdin is not None
                self._proc.stdin.write(json.dumps(payload) + "\n")
                self._proc.stdin.flush()
            except Exception as exc:
                self._pending.pop(rid, None)
                return {"ok": False, "error": f"Errore comunicazione demone Tether: {exc}"}
        if not ev.wait(timeout=timeout) or not box:
            with self._lock:
                self._pending.pop(rid, None)
            return {"ok": False, "error": "Timeout risposta fotocamera"}
        return box[0]

    def list_cameras(self) -> dict[str, Any]:
        res = self._send_cmd({"cmd": "list"}, timeout=4.0)
        if not res.get("ok"):
            return {
                "ok": True,
                "nativeAvailable": False,
                "cameras": [],
                "connected": False,
                "liveView": False,
                "message": res.get("error", ""),
                "recentShots": list(self._recent_shots),
                "shotSeq": self._shot_seq,
            }
        return {
            "ok": True,
            "nativeAvailable": True,
            "cameras": res.get("cameras", []),
            "connected": self._connected,
            "liveView": self._live_view_on,
            "status": self._last_status,
            "recentShots": list(self._recent_shots),
            "shotSeq": self._shot_seq,
        }

    def connect(self, index: int = 0, dest_dir: str = "", name_prefix: str = "", counter: int = 1) -> dict[str, Any]:
        if dest_dir or name_prefix:
            self._send_cmd({"cmd": "config", "destDir": dest_dir, "namePrefix": name_prefix, "counter": counter}, timeout=3.0)
        res = self._send_cmd({"cmd": "connect", "index": int(index)}, timeout=8.0)
        if res.get("ok"):
            with self._lock:
                self._connected = True
                self._last_status = res.get("status") or {"connected": True}
        return res

    def disconnect(self) -> dict[str, Any]:
        res = self._send_cmd({"cmd": "disconnect"}, timeout=4.0)
        with self._lock:
            self._connected = False
            self._live_view_on = False
            self._last_status = {"connected": False}
        return res

    def configure(self, dest_dir: str = "", name_prefix: str = "", counter: int = 1) -> dict[str, Any]:
        if not self._proc or self._proc.poll() is not None:
            return {"ok": True}
        return self._send_cmd(
            {"cmd": "config", "destDir": dest_dir, "namePrefix": name_prefix, "counter": max(1, int(counter))},
            timeout=3.0,
        )

    def get_status(self) -> dict[str, Any]:
        if not self._connected:
            return {
                "ok": True,
                "status": {"connected": False},
                "liveView": False,
                "fps": 0.0,
                "recentShots": list(self._recent_shots),
                "shotSeq": self._shot_seq,
            }
        res = self._send_cmd({"cmd": "status"}, timeout=5.0)
        if res.get("ok") and isinstance(res.get("status"), dict):
            with self._lock:
                self._last_status = res["status"]
                self._connected = bool(self._last_status.get("connected"))
        return {
            "ok": bool(res.get("ok")),
            "status": self._last_status,
            "liveView": self._live_view_on,
            "fps": round(self._fps, 1),
            "recentShots": list(self._recent_shots),
            "shotSeq": self._shot_seq,
            "error": res.get("error", ""),
        }

    def set_live_view(self, enable: bool) -> dict[str, Any]:
        res = self._send_cmd(
            {"cmd": "liveview", "enable": bool(enable), "framePath": str(self._lv_path)},
            timeout=5.0,
        )
        if res.get("ok"):
            with self._lock:
                self._live_view_on = bool(enable)
                self._frame_count = 0
                self._fps_t0 = time.monotonic()
                if not enable:
                    self._fps = 0.0
        return res

    def step_prop(self, code: int, delta: int) -> dict[str, Any]:
        res = self._send_cmd({"cmd": "step", "code": int(code), "delta": int(delta)}, timeout=5.0)
        if res.get("ok") and isinstance(res.get("status"), dict):
            with self._lock:
                self._last_status = res["status"]
        return res

    def set_prop(self, code: int, value: int) -> dict[str, Any]:
        res = self._send_cmd({"cmd": "set", "code": int(code), "value": int(value)}, timeout=5.0)
        if res.get("ok") and isinstance(res.get("status"), dict):
            with self._lock:
                self._last_status = res["status"]
        return res

    def focus(self, action: str = "af", delta: int = 0) -> dict[str, Any]:
        return self._send_cmd({"cmd": "focus", "action": action, "delta": int(delta)}, timeout=5.0)

    def capture(self, dest_dir: str, name_prefix: str = "", counter: int = 1) -> dict[str, Any]:
        if dest_dir:
            try:
                Path(dest_dir).mkdir(parents=True, exist_ok=True)
            except Exception as exc:
                return {"ok": False, "error": f"Cartella destinazione non accessibile: {exc}"}
        res = self._send_cmd(
            {"cmd": "capture", "destDir": dest_dir, "namePrefix": name_prefix, "counter": max(1, int(counter))},
            timeout=30.0,
        )
        if res.get("ok") and res.get("path"):
            with self._lock:
                self._shot_seq += 1
                entry = {
                    "seq": self._shot_seq,
                    "path": res["path"],
                    "name": res.get("name", Path(res["path"]).name),
                    "size": res.get("size", 0),
                    "counter": res.get("counter", counter + 1),
                    "ts": time.time(),
                }
                self._recent_shots.insert(0, entry)
                self._recent_shots = self._recent_shots[:40]
            res["shotSeq"] = self._shot_seq
        return res

    def is_live_view_on(self) -> bool:
        return self._live_view_on

    def read_live_view_jpeg(self) -> Optional[bytes]:
        if not self._lv_path.is_file():
            return None
        try:
            st = self._lv_path.stat()
            if st.st_mtime != self._last_frame_mtime:
                self._last_frame_mtime = st.st_mtime
                self._frame_count += 1
                now = time.monotonic()
                dt = now - self._fps_t0
                if dt >= 1.0:
                    self._fps = self._frame_count / dt
                    self._frame_count = 0
                    self._fps_t0 = now
            data = self._lv_path.read_bytes()
            return data if len(data) > 256 else None
        except Exception:
            return None

    def shutdown(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
            self._live_view_on = False
            self._connected = False
        if proc and proc.poll() is None:
            try:
                if proc.stdin:
                    proc.stdin.write(json.dumps({"id": 999999, "cmd": "quit"}) + "\n")
                    proc.stdin.flush()
                proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.terminate()
                except Exception:
                    pass
        try:
            self._lv_path.unlink(missing_ok=True)
        except Exception:
            pass


TETHER = TetherController()
