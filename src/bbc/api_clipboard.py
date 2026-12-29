"""BagBridge 3 — "New from clipboard" (Library): an image on the system clipboard (a screenshot taken with
⌘⇧⌃4 / Win+Shift+S, a picture copied from another application) becomes a file in the current folder.
Written by Claude, 2026-12-29.

GET  /api/clipboard/status          → {image: bool, kind: "png"|"tiff"|"dib"|null}
POST /api/clipboard/save {folder, prefix} → {path}

Mac: the general pasteboard is read with JavaScript for Automation (osascript -l JavaScript, part of macOS): the PNG
or TIFF data is written to the file as it is (no recompression, colour profile and 16 bits kept). Windows: Pillow's
ImageGrab (CF_PNG or CF_DIB), saved as PNG. Elsewhere: not available.
"""
from __future__ import annotations

import logging
import os
import subprocess
import sys
import time
from pathlib import Path

from bbc.api_system import normalize_user_path
from bbc.http_core import HttpError, Router, ok

router = Router()
logger = logging.getLogger("bbc.clipboard")

_JXA_TYPES = """ObjC.import("AppKit");
var t = ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.types) || [];
t.join("\\n");"""

_JXA_SAVE = """function run(argv) {
  ObjC.import("AppKit");
  var pb = $.NSPasteboard.generalPasteboard;
  var d = pb.dataForType(argv[1]);
  if (!d || d.isNil()) return "none";
  return d.writeToFileAtomically(argv[0], true) ? "ok" : "fail";
}"""

# pasteboard type → file extension; PNG first (screenshots), then TIFF (Preview, Safari, Photos…)
_MAC_TYPES = [("public.png", "png"), ("public.tiff", "tiff")]


def _osascript(script: str, *args: str, timeout: float = 5.0) -> str:
    p = subprocess.run(["osascript", "-l", "JavaScript", "-e", script, *args], capture_output=True, text=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError(p.stderr.strip() or "osascript failed")
    return p.stdout.strip()


def _mac_kind() -> str | None:
    types = set(_osascript(_JXA_TYPES).splitlines())
    for t, ext in _MAC_TYPES:
        if t in types:
            return ext
    return None


def _win_image():
    from PIL import ImageGrab
    im = ImageGrab.grabclipboard()
    return im if hasattr(im, "save") else None       # a list means copied files, not an image


def clipboard_kind() -> str | None:
    try:
        if sys.platform == "darwin":
            return _mac_kind()
        if sys.platform == "win32":
            return "dib" if _win_image() is not None else None
    except Exception as e:  # noqa: BLE001
        logger.info("clipboard not readable: %s", e)
    return None


def _unique(folder: Path, stem: str, ext: str) -> Path:
    p = folder / f"{stem}.{ext}"
    n = 2
    while p.exists():
        p = folder / f"{stem} ({n}).{ext}"
        n += 1
    return p


def _clean_prefix(raw) -> str:
    s = "".join(ch for ch in str(raw or "") if ch not in '/\\:*?"<>|\0').strip()
    return s[:40] or "Clipboard"


@router.get("/api/clipboard/status")
def status(req):
    kind = clipboard_kind()
    return ok(image=kind is not None, kind=kind)


@router.post("/api/clipboard/save")
def save(req):
    body = req.json()
    folder = Path(normalize_user_path(body.get("folder") or ""))
    if not str(folder) or not folder.is_dir():
        raise HttpError(404, "Folder not found")
    if not os.access(folder, os.W_OK):
        raise HttpError(403, "Folder not writable")
    stem = f"{_clean_prefix(body.get('prefix'))} {time.strftime('%Y-%m-%d %H.%M.%S')}"
    if sys.platform == "darwin":
        for t, ext in _MAC_TYPES:
            dest = _unique(folder, stem, ext)
            try:
                res = _osascript(_JXA_SAVE, str(dest), t, timeout=30)
            except Exception as e:  # noqa: BLE001
                raise HttpError(500, f"Clipboard not readable: {e}") from e
            if res == "ok" and dest.is_file() and dest.stat().st_size > 0:
                return ok(path=str(dest))
            if dest.exists() and dest.stat().st_size == 0:
                dest.unlink()
        raise HttpError(409, "No image on the clipboard")
    if sys.platform == "win32":
        im = _win_image()
        if im is None:
            raise HttpError(409, "No image on the clipboard")
        dest = _unique(folder, stem, "png")
        icc = im.info.get("icc_profile")
        if im.mode not in ("RGB", "RGBA", "L", "LA", "I;16"):
            im = im.convert("RGBA" if "A" in im.mode else "RGB")
        im.save(dest, "PNG", **({"icc_profile": icc} if icc else {}))
        return ok(path=str(dest))
    raise HttpError(501, "Clipboard not supported on this system")
