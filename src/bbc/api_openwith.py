"""BagBridge 3 — "Open with" other applications (phase 9; written by Claude).

GET  /api/openwith/apps            → {apps: [{id, name, path, user}]}  photo editors found on this computer + user's own
POST /api/openwith {app, paths}    → opens the files with that application (macOS `open -a`, Windows the program)
POST /api/openwith/add             → native picker for an application, added to the user's list (prefs openWithApps)
POST /api/openwith/remove {path}

Only applications that are in the found list or in the user's list can be launched.
"""

from __future__ import annotations

import os
import platform
import re
import subprocess
from pathlib import Path

from bbc.api_system import normalize_user_path
from bbc.http_core import HttpError, Router, ok

router = Router()

# (id, display name, macOS bundle-name pattern, Windows relative exe patterns under Program Files)
KNOWN = [
    # PixelBAG, the layered editor that goes with BagBridge (it copies stars and labels back on "Save and Return")
    ("pixelbag", "PixelBAG", r"^PixelBAG\.app$", [r"PixelBAG/PixelBAG.exe", r"PixelBAG*/PixelBAG.exe", r"Programs/PixelBAG*/PixelBAG.exe"]),
    ("photoshop", "Photoshop", r"^Adobe Photoshop( \d{4})?\.app$", [r"Adobe/Adobe Photoshop*/Photoshop.exe"]),
    ("lightroom", "Lightroom Classic", r"^Adobe Lightroom Classic\.app$", [r"Adobe/Adobe Lightroom Classic/Lightroom.exe"]),
    ("bridge", "Bridge", r"^Adobe Bridge( \d{4})?\.app$", [r"Adobe/Adobe Bridge*/Adobe Bridge.exe"]),
    ("captureone", "Capture One", r"^Capture One( \d+)?\.app$", [r"Capture One*/CaptureOne.exe", r"Capture One/Capture One*/CaptureOne.exe"]),
    ("affinity", "Affinity", r"^Affinity( Photo( 2)?)?\.app$", [r"Affinity/Affinity/Affinity.exe", r"Affinity/Photo 2/Photo.exe", r"Affinity/Affinity Photo 2/Photo.exe"]),
    ("artcraft", "ArtCraft", r"^ArtCraft.*\.app$", [r"ArtCraft*/ArtCraft*.exe"]),
    ("pixelmator", "Pixelmator Pro", r"^Pixelmator Pro\.app$", []),
    ("dxo", "DxO PhotoLab", r"^DxO PhotoLab( \d+)?\.app$", [r"DxO/DxO PhotoLab*/DxO.PhotoLab.exe"]),
    ("gimp", "GIMP", r"^GIMP.*\.app$", [r"GIMP*/bin/gimp-*.exe"]),
    ("darktable", "darktable", r"^darktable\.app$", [r"darktable/bin/darktable.exe"]),
    ("rawtherapee", "RawTherapee", r"^RawTherapee\.app$", [r"RawTherapee/*/rawtherapee.exe", r"RawTherapee/rawtherapee.exe"]),
    ("krita", "Krita", r"^krita\.app$", [r"Krita (x64)/bin/krita.exe"]),
]


def _version_key(name: str):
    m = re.findall(r"\d+", name)
    return [int(x) for x in m] or [0]


def _bundle_version(app: Path):
    import plistlib
    try:
        with open(app / "Contents" / "Info.plist", "rb") as f:
            v = plistlib.load(f).get("CFBundleShortVersionString", "")
        return _version_key(str(v))
    except (OSError, ValueError, Exception):  # noqa: BLE001 - unreadable bundle: lowest
        return [0]


def _mac_apps():
    found = {}
    entries = []
    for d in (Path("/Applications"), Path.home() / "Applications"):
        try:
            for p in d.iterdir():
                if p.suffix == ".app":
                    entries.append(p)
                elif p.is_dir() and not p.name.startswith("."):      # suites: /Applications/Adobe Photoshop 2026/…app
                    try:
                        entries += [q for q in p.iterdir() if q.suffix == ".app"]
                    except OSError:
                        pass
        except OSError:
            pass
    for app_id, name, pat, _ in KNOWN:
        hits = [p for p in entries if re.match(pat, p.name, re.I)]
        if hits:
            best = max(hits, key=lambda p: (_bundle_version(p), _version_key(p.name)))   # newest installed version
            label = best.stem if app_id in ("photoshop", "bridge") and re.search(r"\d{4}", best.stem) else name
            found[app_id] = {"id": app_id, "name": label.replace("Adobe ", ""), "path": str(best)}
    return list(found.values())


def _win_apps():
    import glob
    roots = [os.environ.get(k) for k in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)", "LOCALAPPDATA")]
    roots = [r for r in dict.fromkeys(roots) if r]
    found = {}
    for app_id, name, _, pats in KNOWN:
        hits = []
        for r in roots:
            for pat in pats:
                hits += glob.glob(str(Path(r) / pat))
            if app_id == "artcraft":
                hits += glob.glob(str(Path(r) / "Programs" / "ArtCraft*" / "*.exe"))
        if hits:
            best = max(hits, key=_version_key)
            found[app_id] = {"id": app_id, "name": name, "path": best}
    return list(found.values())


def _user_apps(ctx) -> list[dict]:
    prefs = ctx.prefs.all() if hasattr(ctx, "prefs") else {}
    out = []
    for p in (prefs.get("openWithApps") or []):
        if isinstance(p, str) and Path(p).exists():
            out.append({"id": "user:" + p, "name": Path(p).stem, "path": p, "user": True})
    return out


def apps(ctx) -> list[dict]:
    found = _mac_apps() if platform.system() == "Darwin" else _win_apps() if platform.system() == "Windows" else []
    seen = {a["path"] for a in found}
    return found + [a for a in _user_apps(ctx) if a["path"] not in seen]


@router.get("/api/openwith/apps")
def list_apps(req):
    return ok(apps=apps(req.ctx))


@router.post("/api/openwith")
def open_with(req):
    body = req.json()
    app = str(body.get("app") or "")
    allowed = {a["path"] for a in apps(req.ctx)}
    if app not in allowed:
        raise HttpError(400, "Unknown application")
    paths = []
    for p in (body.get("paths") or [])[:200]:
        q = Path(normalize_user_path(str(p).split("::")[0]))      # a variant opens its original file
        if q.exists() and str(q) not in paths:
            paths.append(str(q))
    if not paths:
        raise HttpError(404, "File not found")
    if platform.system() == "Darwin":
        subprocess.Popen(["/usr/bin/open", "-a", app, *paths], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        subprocess.Popen([app, *paths], cwd=str(Path(app).parent), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return ok(opened=len(paths))


def _pick_app() -> str:
    system = platform.system()
    if system == "Darwin":
        r = subprocess.run(["/usr/bin/osascript", "-e", "POSIX path of (path to (choose application))"],
                           capture_output=True, text=True, timeout=600)
        return r.stdout.strip().rstrip("/") if r.returncode == 0 else ""
    from bbc.api_system import pick_file
    return pick_file("Applicazione", [".exe"]) or ""


@router.post("/api/openwith/add")
def add_app(req):
    p = _pick_app()
    if not p:
        return ok(canceled=True)
    if not Path(p).exists() or not (p.endswith(".app") or p.lower().endswith(".exe")):
        raise HttpError(400, "Choose an application")
    prefs = req.ctx.prefs.all()
    lst = [x for x in (prefs.get("openWithApps") or []) if isinstance(x, str) and x != p] + [p]
    req.ctx.prefs.update_known({"openWithApps": lst[-20:]})
    return ok(canceled=False, app={"id": "user:" + p, "name": Path(p).stem, "path": p, "user": True})


@router.post("/api/openwith/remove")
def remove_app(req):
    p = str(req.json().get("path") or "")
    prefs = req.ctx.prefs.all()
    req.ctx.prefs.update_known({"openWithApps": [x for x in (prefs.get("openWithApps") or []) if x != p]})
    return ok()
