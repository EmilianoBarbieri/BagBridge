from __future__ import annotations

import logging
import os
import platform
import re
import subprocess
from pathlib import Path
from typing import TYPE_CHECKING

from bbc.http_core import Router, ok, error, HttpError

if TYPE_CHECKING:
    from bbc.config import AppContext

logger = logging.getLogger("bbc.api_system")

router = Router()

def normalize_user_path(raw: str) -> str:
    if not raw or not isinstance(raw, str):
        return ""
    s = raw.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        s = s[1:-1].strip()
    if not s:
        return ""
    if platform.system() == "Windows" and s.lower().startswith("smb://"):
        s = "\\\\" + s[6:].replace("/", "\\")
    return os.path.expanduser(s)


_ARCHIVE_COPY_RE = re.compile(r"\(\d{2}-\d{2}-\d{2}\b")
_MAC_SKIP_VOLUMES = {"com.apple.TimeMachine.localsnapshots", "Preboot", "VM", "Recovery", "Update"}


def _mac_drives(home: Path) -> list[dict]:
    drives: list[dict] = []
    boot: list[dict] = []
    try:
        entries = sorted(os.scandir("/Volumes"), key=lambda e: e.name.lower())
    except OSError:
        entries = []
    for entry in entries:
        try:
            if entry.name.startswith(".") or entry.name in _MAC_SKIP_VOLUMES or not entry.is_dir():
                continue
            is_boot = entry.is_symlink() and os.path.realpath(entry.path) == "/"
            item = {"name": entry.name, "path": entry.path, "kind": "disk" if is_boot else "external"}
            (boot if is_boot else drives).append(item)
        except OSError:
            continue
    out = boot + drives
    cloud = home / "Library" / "CloudStorage"
    try:
        # skip hidden folders and dated archive copies left by macOS, e.g. "GoogleDrive-x (08-12-26 23:33)"
        cloud_entries = sorted((e for e in os.scandir(cloud)
                                if not e.name.startswith(".") and not _ARCHIVE_COPY_RE.search(e.name)),
                               key=lambda e: e.name.lower())
    except OSError:
        cloud_entries = []
    gd_count = sum(1 for e in cloud_entries if e.name.startswith("GoogleDrive-"))
    for entry in cloud_entries:
        try:
            if not entry.is_dir():
                continue
            name, path = entry.name, Path(entry.path)
            if entry.name.startswith("GoogleDrive-"):
                for sub in ("Il mio Drive", "My Drive"):
                    if (path / sub).is_dir():
                        path = path / sub
                        break
                name = "Google Drive"
                if gd_count > 1:
                    name = f"Google Drive ({entry.name[len('GoogleDrive-'):]})"
            out.append({"name": name, "path": str(path), "kind": "cloud"})
        except OSError:
            continue
    return out


def _windows_drives() -> list[dict]:
    import ctypes
    out: list[dict] = []
    k32 = ctypes.windll.kernel32
    old_mode = k32.SetErrorMode(1)  # SEM_FAILCRITICALERRORS: no "insert disk" popups
    try:
        mask = k32.GetLogicalDrives()
        kinds = {2: "external", 3: "disk", 4: "network", 5: "optical"}
        for i in range(26):
            if not mask & (1 << i):
                continue
            root = f"{chr(65 + i)}:\\"
            try:
                kind = kinds.get(k32.GetDriveTypeW(root), "disk")
                buf = ctypes.create_unicode_buffer(261)
                label = buf.value.strip() if k32.GetVolumeInformationW(root, buf, 261, None, None, None, None, 0) else ""
                letter = root[:2]
                out.append({"name": f"{label} ({letter})" if label else f"Disk ({letter})", "path": root, "kind": kind})
            except OSError:
                continue
    finally:
        k32.SetErrorMode(old_mode)
    return out


def list_roots() -> dict:
    system = platform.system()
    home = Path.home()
    quick: list[dict] = []
    video = "Movies" if system == "Darwin" else "Videos"
    for folder, icon in (("Desktop", "desktop"), ("Pictures", "pictures"), (video, "video"),
                         ("Documents", "documents"), ("Downloads", "downloads")):
        p = home / folder
        try:
            if p.is_dir():
                quick.append({"name": folder, "path": str(p), "kind": "quick", "icon": icon})
        except OSError:
            pass
    quick.append({"name": "Home", "path": str(home), "kind": "quick", "icon": "home"})

    drives: list[dict] = []
    try:
        if system == "Darwin":
            drives = _mac_drives(home)
        elif system == "Windows":
            drives = _windows_drives()
        else:
            drives = [{"name": "/", "path": "/", "kind": "disk"}]
            for sub in ("/mnt", "/media"):
                try:
                    for entry in sorted(os.scandir(sub), key=lambda e: e.name.lower()):
                        if entry.is_dir() and not entry.name.startswith("."):
                            drives.append({"name": entry.name, "path": entry.path, "kind": "disk"})
                except OSError:
                    continue
    except Exception:
        logger.exception("Failed to list drives")
    return {"quick": quick, "drives": drives}


_MAC_PICK = ["on run argv", "set p to choose folder with prompt (item 1 of argv)", "return POSIX path of p", "end run"]
_MAC_PICK_INIT = ["on run argv",
                  "set p to choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv))",
                  "return POSIX path of p", "end run"]

_WIN_PICK = r"""
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = $env:BBC_TITLE
try { $d.UseDescriptionForTitle = $true } catch {}
$init = $env:BBC_INIT
if ($init -and (Test-Path -LiteralPath $init)) { $d.SelectedPath = $init }
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }
"""


def pick_folder(title: str, initial_dir: str) -> str:
    """Native folder picker. User strings are passed as arguments/env vars, never inside the script."""
    system = platform.system()
    title = str(title or "Select folder")
    try:
        if system == "Darwin":
            lines = _MAC_PICK_INIT if initial_dir and Path(initial_dir).is_dir() else _MAC_PICK
            cmd = ["/usr/bin/osascript"]
            for line in lines:
                cmd += ["-e", line]
            cmd.append(title)
            if lines is _MAC_PICK_INIT:
                cmd.append(initial_dir)
            proc = subprocess.run(cmd, capture_output=True, timeout=600)
            return proc.stdout.decode("utf-8", "replace").strip() if proc.returncode == 0 else ""
        if system == "Windows":
            env = os.environ.copy()
            env["BBC_TITLE"] = title
            env["BBC_INIT"] = initial_dir or ""
            proc = subprocess.run(
                ["powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", _WIN_PICK],
                env=env, capture_output=True, timeout=600,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return proc.stdout.decode("utf-8", "replace").strip() if proc.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        logger.exception("Folder picker failed")
    return ""


_MAC_PICK_FILE = ['on run argv', 'set p to choose file with prompt (item 1 of argv)', 'return POSIX path of p', 'end run']
_WIN_PICK_FILE = (
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; "
    "$d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = $env:BBC_TITLE; $d.Filter = $env:BBC_FILTER; "
    "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }"
)


def pick_file(title: str, extensions: list[str]) -> str:
    """Native file picker (phase 6, Claude). The extension filter is applied on Windows; on macOS the caller checks it."""
    system = platform.system()
    title = str(title or "Select file")
    try:
        if system == "Darwin":
            cmd = ["/usr/bin/osascript"]
            for line in _MAC_PICK_FILE:
                cmd += ["-e", line]
            cmd.append(title)
            proc = subprocess.run(cmd, capture_output=True, timeout=600)
            return proc.stdout.decode("utf-8", "replace").strip() if proc.returncode == 0 else ""
        if system == "Windows":
            env = os.environ.copy()
            env["BBC_TITLE"] = title
            pats = ";".join("*" + e for e in extensions) or "*.*"
            env["BBC_FILTER"] = f"{pats}|{pats}|*.*|*.*"
            proc = subprocess.run(["powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", _WIN_PICK_FILE],
                                  env=env, capture_output=True, timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            return proc.stdout.decode("utf-8", "replace").strip() if proc.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        logger.exception("File picker failed")
    return ""


@router.post("/api/dialog/pick-file")
def api_pick_file(req):
    body = req.json()
    exts = [str(e).lower() for e in (body.get("extensions") or []) if isinstance(e, str)][:10]
    f = pick_file(str(body.get("title") or ""), exts)
    if f and exts and not any(f.lower().endswith(e) for e in exts):
        return error(400, "Unsupported file type")
    return ok(canceled=not f, file=f)


def reveal_path(p: Path) -> None:
    system = platform.system()
    if system == "Darwin":
        subprocess.Popen(["open", "-R", str(p)])
    elif system == "Windows":
        subprocess.Popen(["explorer.exe", "/select," + str(p)])
    else:
        subprocess.Popen(["xdg-open", str(p.parent)])

def open_default(p: Path) -> None:
    system = platform.system()
    if system == "Darwin":
        subprocess.Popen(["open", str(p)])
    elif system == "Windows":
        os.startfile(str(p))
    else:
        subprocess.Popen(["xdg-open", str(p)])

@router.get("/api/health")
def api_health(req) -> object:
    from bbc import APP_NAME, VERSION
    return ok(app=APP_NAME, version=VERSION)

@router.post("/api/heartbeat")
def api_heartbeat(req) -> object:
    try:
        body = req.json()
        closing = body.get("closing", False)
    except HttpError:
        closing = False
    if req.ctx.lifetime is not None:
        try:
            req.ctx.lifetime.heartbeat(bool(closing))
        except Exception:
            pass
    return ok()

@router.get("/api/info")
def api_info(req) -> object:
    from bbc import APP_NAME, VERSION
    try:
        lt_status = req.ctx.lifetime.status()
    except Exception:
        lt_status = None
    return ok(
        app=APP_NAME,
        version=VERSION,
        platform=platform.system(),
        arch=platform.machine(),
        python=platform.python_version(),
        dataDir=str(req.ctx.data_dir),
        cacheDir=str(req.ctx.cache_dir),
        port=req.ctx.port,
        prefs=req.ctx.prefs.all(),
        lifetime=lt_status
    )

@router.get("/api/prefs")
def api_prefs_get(req) -> object:
    return ok(prefs=req.ctx.prefs.all())

@router.post("/api/prefs")
def api_prefs_post(req) -> object:
    try:
        body = req.json()
        updates = body.get("updates", {})
        if not isinstance(updates, dict):
            raise ValueError("updates must be a dict")
        new_prefs = req.ctx.prefs.update_known(updates)
        return ok(prefs=new_prefs)
    except ValueError as e:
        return error(400, str(e))

@router.get("/api/ui-state")
def api_ui_state_get(req) -> object:
    return ok(state=req.ctx.ui_state.all())

@router.post("/api/ui-state")
def api_ui_state_post(req) -> object:
    try:
        body = req.json()
        has_state = "state" in body and isinstance(body["state"], dict)
        has_patch = "patch" in body and isinstance(body["patch"], dict)
        if not (has_state or has_patch):
            return error(400, "Must provide 'state' or 'patch'")
        if has_state and has_patch:
            return error(400, "Cannot provide both 'state' and 'patch'")
        try:
            if has_state:
                new_state = req.ctx.ui_state.replace(body["state"])
            else:
                new_state = req.ctx.ui_state.update(body["patch"])
            return ok(state=new_state)
        except ValueError as e:
            return error(413, str(e))
    except HttpError:
        return error(400, "Invalid JSON")

@router.get("/api/roots")
def api_roots(req) -> object:
    roots = list_roots()
    roots["favorites"] = req.ctx.prefs.get("favorites", [])
    return ok(**roots)

@router.post("/api/favorites/add")
def api_favorites_add(req) -> object:
    try:
        body = req.json()
        path_str = normalize_user_path(body.get("path", ""))
        if not path_str:
            return error(400, "Missing path")
        p = Path(path_str)
        if not p.is_dir():
            return error(400, "Path is not a directory")
        name = body.get("name")
        if not isinstance(name, str) or not name.strip():
            name = p.name or path_str
        name = name.strip()
        current = req.ctx.prefs.get("favorites", [])
        current = [f for f in current if f.get("path") != path_str]
        current.append({"path": path_str, "name": name})
        req.ctx.prefs.set("favorites", current)
        return ok(favorites=current)
    except HttpError:
        return error(400, "Invalid JSON")

@router.post("/api/favorites/remove")
def api_favorites_remove(req) -> object:
    try:
        body = req.json()
        path_str = normalize_user_path(body.get("path", ""))
        if not path_str:
            return error(400, "Missing path")
        current = req.ctx.prefs.get("favorites", [])
        current = [f for f in current if f.get("path") != path_str]
        req.ctx.prefs.set("favorites", current)
        return ok(favorites=current)
    except HttpError:
        return error(400, "Invalid JSON")

@router.post("/api/dialog/pick-folder")
def api_dialog_pick_folder(req) -> object:
    try:
        body = req.json()
        title = str(body.get("title") or "Select folder")
        initial_dir = normalize_user_path(body.get("initialDir", ""))
        folder = pick_folder(title, initial_dir)
        return ok(canceled=not folder, folder=folder)
    except HttpError:
        return error(400, "Invalid JSON")

@router.post("/api/reveal")
def api_reveal(req) -> object:
    try:
        body = req.json()
        path_str = normalize_user_path(body.get("path", ""))
        if not path_str:
            return error(400, "Missing path")
        p = Path(path_str)
        if not p.exists():
            return error(404, "Not found")
        reveal_path(p)
        return ok()
    except HttpError:
        return error(400, "Invalid JSON")

@router.post("/api/open-default")
def api_open_default(req) -> object:
    try:
        body = req.json()
        path_str = normalize_user_path(body.get("path", ""))
        if not path_str:
            return error(400, "Missing path")
        p = Path(path_str)
        if not p.exists():
            return error(404, "Not found")
        open_default(p)
        return ok()
    except HttpError:
        return error(400, "Invalid JSON")

# Donations (2026-12-29): the PayPal donation page of the author; fixed here, the page cannot pass another URL.
DONATE_URL = "https://www.paypal.com/donate/?business=BDAQVYDHMKLU8&no_recurring=0&currency_code=EUR"

@router.post("/api/donate")
def api_donate(req) -> object:
    import webbrowser
    try:
        webbrowser.open(DONATE_URL)
    except Exception as e:  # noqa: BLE001
        return error(500, str(e))
    return ok(url=DONATE_URL)

@router.post("/api/log")
def api_log(req) -> object:
    try:
        body = req.json()
        level_str = str(body.get("level", "info")).lower()
        message = str(body.get("message", ""))[:2000]
        detail = str(body.get("detail", ""))[:8000]
        log_level = {"warning": logging.WARNING, "error": logging.ERROR}.get(level_str, logging.INFO)
        log = logging.getLogger("bbc.ui")
        if detail:
            log.log(log_level, "%s\n%s", message, detail)
        else:
            log.log(log_level, "%s", message)
        return ok()
    except HttpError:
        return error(400, "Invalid JSON")
