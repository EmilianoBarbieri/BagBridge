#!/usr/bin/env python3
"""
BagBridge — Launcher multipiattaforma (macOS ARM, macOS Intel, Windows 11).
Browser visivo & catalogatore stile Adobe Bridge per immagini RAW/Raster, video, audio, PDF e cartelle.
"""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import webbrowser
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import UI_DIR, start_server


def _apply_windows_taskbar_icon(title_substr: str, ico_path: Path) -> None:
    if platform.system() != "Windows" or not ico_path.is_file():
        return
    try:
        import ctypes
        from ctypes import c_int, c_size_t, c_ssize_t, c_uint, c_void_p, c_wchar_p, wintypes

        user32 = ctypes.windll.user32
        user32.LoadImageW.argtypes = [c_void_p, c_wchar_p, c_uint, c_int, c_int, c_uint]
        user32.LoadImageW.restype = c_void_p
        user32.SendMessageW.argtypes = [c_void_p, c_uint, c_size_t, c_ssize_t]
        user32.SendMessageW.restype = c_ssize_t
        user32.IsWindowVisible.argtypes = [c_void_p]
        user32.IsWindowVisible.restype = wintypes.BOOL
        user32.GetWindowTextLengthW.argtypes = [c_void_p]
        user32.GetWindowTextLengthW.restype = c_int
        user32.GetWindowTextW.argtypes = [c_void_p, c_wchar_p, c_int]
        user32.GetWindowTextW.restype = c_int

        h_big = user32.LoadImageW(None, str(ico_path), 1, 256, 256, 0x0010)
        h_small = user32.LoadImageW(None, str(ico_path), 1, 32, 32, 0x0010)
        if not h_big and not h_small:
            return

        EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, c_void_p, c_ssize_t)
        target_low = title_substr.lower()

        def _patch() -> int:
            patched = 0

            def _cb(hwnd, _lparam):
                nonlocal patched
                if not user32.IsWindowVisible(hwnd):
                    return True
                length = user32.GetWindowTextLengthW(hwnd)
                if length <= 0:
                    return True
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                if target_low in buf.value.lower():
                    if h_big:
                        user32.SendMessageW(hwnd, 0x0080, 1, int(h_big))
                    if h_small:
                        user32.SendMessageW(hwnd, 0x0080, 0, int(h_small))
                    patched += 1
                return True

            user32.EnumWindows(EnumWindowsProc(_cb), 0)
            return patched

        for _ in range(30):
            time.sleep(0.25)
            if _patch() > 0:
                time.sleep(1.2)
                _patch()
                time.sleep(2.0)
                _patch()
                break
    except Exception:
        pass


def _find_app_mode_browser() -> list[str] | None:
    sys_name = platform.system()
    if sys_name == "Darwin":
        for c in (
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Arc.app/Contents/MacOS/Arc",
        ):
            if Path(c).is_file():
                return [c]
    elif sys_name == "Windows":
        local_app = os.environ.get("LOCALAPPDATA", "")
        prog_files = os.environ.get("PROGRAMFILES", r"C:\Program Files")
        prog_x86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
        for c in (
            os.path.join(prog_x86, r"Microsoft\Edge\Application\msedge.exe"),
            os.path.join(prog_files, r"Microsoft\Edge\Application\msedge.exe"),
            os.path.join(prog_files, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(prog_x86, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(local_app, r"Google\Chrome\Application\chrome.exe"),
        ):
            if c and Path(c).is_file():
                return [c]
    else:
        for name in ("google-chrome", "chromium", "microsoft-edge", "brave-browser"):
            found = shutil.which(name)
            if found:
                return [found]
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="BagBridge — Browser Visivo & Catalogatore XMP")
    parser.add_argument("--port", type=int, default=8788)
    parser.add_argument("--browser", action="store_true")
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--set-label", default=None, help="Applica un'etichetta colore da riga di comando (es. Esplora Risorse)")
    parser.add_argument("--set-rating", type=int, default=None, help="Applica valutazione 0..5 da riga di comando")
    parser.add_argument("target", nargs="?", default="", help="Percorso file/cartella opzionale")
    args = parser.parse_args()

    if (args.set_label is not None or args.set_rating is not None) and args.target:
        from metadata_engine import write_item_metadata

        p = Path(args.target.strip('"').strip("'"))
        if p.exists():
            upd = {}
            if args.set_label is not None:
                upd["label"] = args.set_label
            if args.set_rating is not None:
                upd["rating"] = args.set_rating
            write_item_metadata(p, upd, embed_supported=True, sync_os_labels=True)
        return

    server, state, port = start_server(preferred_port=args.port)
    if args.target and Path(args.target).is_dir():
        state.add_recent(str(Path(args.target).resolve()))
    url = f"http://127.0.0.1:{port}/"
    print(f"READY_URL={url}", flush=True)
    print(f"[BagBridge] Attivo su {url} ({platform.system()} {platform.machine()})", flush=True)

    def _shutdown(*_args) -> None:
        server.shutdown()
        sys.exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    if args.no_open:
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            _shutdown()
        return

    if not args.browser:
        try:
            import webview  # type: ignore

            webview.create_window(
                "BagBridge — Studio Media Browser",
                url,
                width=1420,
                height=900,
                min_size=(1020, 660),
                background_color="#141416",
            )
            webview.start()
            server.shutdown()
            return
        except ImportError:
            pass
        except Exception as exc:
            print(f"[INFO] pywebview non avviato ({exc}), passo a finestra app...")

    browser_bin = None if args.browser else _find_app_mode_browser()
    if browser_bin:
        profile_dir = Path(tempfile.gettempdir()) / "bagbridge_window_profile_v2"
        profile_dir.mkdir(parents=True, exist_ok=True)
        cmd = browser_bin + [
            f"--app={url}",
            "--window-size=1420,900",
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-mode",
            "--enable-gpu-rasterization",
            "--enable-zero-copy",
            "--ignore-gpu-blocklist",
        ]
        proc = subprocess.Popen(cmd)
        if platform.system() == "Windows":
            ico = UI_DIR / "favicon.ico"
            threading.Thread(target=_apply_windows_taskbar_icon, args=("BagBridge", ico), daemon=True).start()
        try:
            proc.wait()
        except KeyboardInterrupt:
            proc.terminate()
        finally:
            server.shutdown()
        return

    webbrowser.open(url)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        _shutdown()


if __name__ == "__main__":
    main()
