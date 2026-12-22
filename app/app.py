#!/usr/bin/env python3
"""
BagBridge — Launcher multipiattaforma (macOS ARM, macOS Intel, Windows 11).
Browser visivo & catalogatore stile Adobe Bridge per immagini RAW/Raster, video, audio, PDF e cartelle.
"""

from __future__ import annotations

import argparse
import http.client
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


def _wait_http_health(port: int, timeout: float = 15.0) -> bool:
    """Attende che 127.0.0.1:<port>/api/health risponda HTTP 200 prima di aprire Edge/Chrome/WebView."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        conn = None
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1.5)
            conn.request("GET", "/api/health")
            resp = conn.getresponse()
            resp.read()
            if resp.status == 200:
                return True
        except Exception:
            pass
        finally:
            if conn:
                try:
                    conn.close()
                except Exception:
                    pass
        time.sleep(0.06)
    return False


def _prepare_browser_profile_dir() -> Path:
    """Profilo dedicato con pulizia dei soli file di ripristino sessione (evita tab 127.0.0.1 scaduti ma preserva localStorage)."""
    if platform.system() == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "BagBridge"
        profile_dir = base / "browser_profile_v3"
    else:
        profile_dir = Path(tempfile.gettempdir()) / "bagbridge_window_profile_v3"
    profile_dir.mkdir(parents=True, exist_ok=True)
    default_sub = profile_dir / "Default"
    if default_sub.is_dir():
        for stale in ("Sessions", "Session Storage"):
            sp = default_sub / stale
            if sp.is_dir():
                shutil.rmtree(sp, ignore_errors=True)
        for fname in ("Current Session", "Current Tabs", "Last Session", "Last Tabs"):
            try:
                (default_sub / fname).unlink(missing_ok=True)
            except OSError:
                pass
    return profile_dir


def _keep_alive_until_ui_closes(state, fallback_url: str = "", open_fallback_if_silent: bool = False) -> None:
    """
    Watchdog anti '127.0.0.1 refused to connect' su Windows (Edge Startup Boost / Singleton Handoff):
    se msedge.exe delega la finestra a un processo Edge esistente ed esce subito, mantiene vivo il server
    finché la UI invia heartbeat (/api/heartbeat) e spegne in modo pulito alla chiusura della finestra.
    """
    start_t = time.monotonic()
    opened_fallback = False
    while True:
        time.sleep(0.5)
        now = time.monotonic()
        last_ping = float(getattr(state, "last_client_ping", 0.0) or 0.0)
        closing = bool(getattr(state, "client_closing", False))

        if last_ping <= 0.0:
            if open_fallback_if_silent and fallback_url and not opened_fallback and (now - start_t) > 8.0:
                opened_fallback = True
                try:
                    webbrowser.open(fallback_url)
                except Exception:
                    pass
            if (now - start_t) > 35.0:
                return
            continue

        if closing:
            # Breve grazia di 2.5s per distinguere un semplice reload (F5 / Cmd+R) dalla chiusura reale
            close_t = now
            while (time.monotonic() - close_t) < 2.5:
                time.sleep(0.25)
                if not getattr(state, "client_closing", False):
                    break
            if getattr(state, "client_closing", False):
                return
            continue

        if (now - last_ping) > 35.0:
            return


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
    _wait_http_health(port, timeout=15.0)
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
                background_color="#000000",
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
        profile_dir = _prepare_browser_profile_dir()
        cmd = browser_bin + [
            f"--app={url}",
            "--window-size=1420,900",
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-mode",
            "--disable-session-crashed-bubble",
            "--disable-restore-session-state",
            "--disable-features=msEdgeStartupBoost,HardwareMediaKeyHandling",
            "--no-service-autorun",
            "--disable-pinch",
            "--new-window",
            "--enable-gpu-rasterization",
            "--enable-zero-copy",
            "--ignore-gpu-blocklist",
        ]
        state.last_client_ping = 0.0
        state.client_closing = False
        launch_t = time.monotonic()
        proc = subprocess.Popen(cmd)
        if platform.system() == "Windows":
            ico = UI_DIR / "favicon.ico"
            threading.Thread(target=_apply_windows_taskbar_icon, args=("BagBridge", ico), daemon=True).start()
        try:
            exit_code = proc.wait()
            elapsed = time.monotonic() - launch_t
            # Se Edge/Chrome ha delegato la finestra a un processo già attivo (es. Edge Startup Boost)
            # ed è uscito in pochi secondi, NON uccidere il server: mantienilo vivo tramite heartbeat!
            if elapsed < 8.0 or (float(getattr(state, "last_client_ping", 0.0) or 0.0) > 0.0 and not getattr(state, "client_closing", False)):
                _keep_alive_until_ui_closes(state, fallback_url=url, open_fallback_if_silent=(exit_code != 0))
        except KeyboardInterrupt:
            proc.terminate()
        finally:
            server.shutdown()
        return

    webbrowser.open(url)
    try:
        _keep_alive_until_ui_closes(state)
    except KeyboardInterrupt:
        _shutdown()
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
