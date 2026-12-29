from __future__ import annotations

import argparse
import os
import platform
import signal
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path
from shutil import which

SRC_DIR = Path(__file__).resolve().parent
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

if sys.stdout is None or sys.stderr is None:
    # pythonw.exe (Windows package, no console): keep print() and uncaught tracebacks in a file
    try:
        _out_dir = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "BagBridge"
        _out_dir.mkdir(parents=True, exist_ok=True)
        _out = open(_out_dir / "console.log", "w", encoding="utf-8", buffering=1)  # noqa: SIM115
    except OSError:
        _out = open(os.devnull, "w")  # noqa: SIM115
    sys.stdout = sys.stdout or _out
    sys.stderr = sys.stderr or _out

from bbc import DEFAULT_PORT  # noqa: E402
from bbc.server import start_server  # noqa: E402

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--mode", type=str, default="browser", choices=["shell", "browser", "serve"])
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()

    server, ctx = start_server(args.port, args.mode)

    url = f"http://127.0.0.1:{ctx.port}/?t={ctx.token}"
    print(f"READY_URL={url}", flush=True)

    if args.mode == "browser" and not args.no_open:
        data_dir = ctx.data_dir
        browser_exe = _find_browser()
        if browser_exe:
            profile_dir = data_dir / "browser_profile"
            profile_dir.mkdir(parents=True, exist_ok=True)
            subprocess.Popen([
                browser_exe,
                f"--app={url}",
                f"--user-data-dir={profile_dir}",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-features=msEdgeStartupBoost",
                "--window-size=1440,900"
            ])
        else:
            webbrowser.open(url)

    def handle_signal(signum, frame) -> None:
        server.shutdown()
        sys.exit(0)

    signal.signal(signal.SIGTERM, handle_signal)

    stop_event = threading.Event()
    try:
        while True:
            stop_event.wait(timeout=1.0)
    except KeyboardInterrupt:
        server.shutdown()
        sys.exit(0)

def _find_browser() -> str | None:
    system = platform.system()
    if system == "Darwin":
        candidates = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
        for c in candidates:
            if os.path.isfile(c):
                return c
    elif system == "Windows":
        prog_files_x86 = os.environ.get("PROGRAMFILES(X86)")
        prog_files = os.environ.get("PROGRAMFILES")
        local_app_data = os.environ.get("LOCALAPPDATA")
        candidates = []
        if prog_files_x86:
            candidates.append(os.path.join(prog_files_x86, "Microsoft", "Edge", "Application", "msedge.exe"))
        if prog_files:
            candidates.append(os.path.join(prog_files, "Microsoft", "Edge", "Application", "msedge.exe"))
        if prog_files:
            candidates.append(os.path.join(prog_files, "Google", "Chrome", "Application", "chrome.exe"))
        if prog_files_x86:
            candidates.append(os.path.join(prog_files_x86, "Google", "Chrome", "Application", "chrome.exe"))
        if local_app_data:
            candidates.append(os.path.join(local_app_data, "Google", "Chrome", "Application", "chrome.exe"))
        for c in candidates:
            if os.path.isfile(c):
                return c
    elif system == "Linux":
        for name in ["google-chrome", "chromium", "microsoft-edge"]:
            exe = which(name)
            if exe:
                return exe
    return None

if __name__ == "__main__":
    main()
