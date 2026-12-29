from __future__ import annotations

import logging
import sys
import threading
import time
from typing import Callable

logger = logging.getLogger("bbc.lifetime")

class Lifetime:
    def __init__(self, mode: str, on_exit: Callable[[], None]) -> None:
        self._mode = mode
        self._on_exit = on_exit
        self._exit_called = False
        self._exit_lock = threading.Lock()
        self._start_time: float = 0.0
        self._last_heartbeat: float | None = None
        self._closing: bool = False
        self._closing_time: float | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._start_time = time.monotonic()
        if self._mode == "shell":
            if sys.stdin is None or sys.stdin.buffer is None:
                self._mode = "browser"
            else:
                self._thread = threading.Thread(target=self._shell_loop, daemon=True)
                self._thread.start()
        elif self._mode == "browser":
            self._thread = threading.Thread(target=self._browser_loop, daemon=True)
            self._thread.start()
        # "serve" does nothing

    def heartbeat(self, closing: bool = False) -> None:
        now = time.monotonic()
        self._last_heartbeat = now
        if closing:
            self._closing = True
            self._closing_time = now
        else:
            self._closing = False
            self._closing_time = None

    def status(self) -> dict:
        return {
            "mode": self._mode,
            "secondsSinceHeartbeat": (time.monotonic() - self._last_heartbeat) if self._last_heartbeat is not None else None,
            "closing": self._closing,
        }

    def _try_exit(self, reason: str) -> None:
        with self._exit_lock:
            if not self._exit_called:
                self._exit_called = True
                logger.info("Lifetime exiting: %s", reason)
                self._on_exit()

    def _shell_loop(self) -> None:
        try:
            while True:
                chunk = sys.stdin.buffer.read(1024)
                if not chunk:
                    self._try_exit("stdin EOF")
                    return
        except OSError:
            self._try_exit("stdin OSError")

    def _browser_loop(self) -> None:
        while True:
            time.sleep(1.0)
            now = time.monotonic()
            if self._last_heartbeat is None and (now - self._start_time) >= 120.0:
                self._try_exit("no heartbeat for 120s")
                return
            if self._last_heartbeat is not None and (now - self._last_heartbeat) >= 25.0:
                self._try_exit("no heartbeat for 25s")
                return
            if self._closing and self._closing_time is not None and (now - self._closing_time) >= 4.0:
                self._try_exit("closing grace period expired")
                return
