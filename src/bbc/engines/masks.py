"""BagBridge 3 — raster layer masks on disk (compatible with BagBridge 2.x). Qwen draft, reviewed by Claude.

Masks are 8-bit grayscale PNG files, 2048 × 2048, stretched over the whole source image
(coordinates normalised to the source), stored in <photo folder>/BagBridge/Masks/ with
the 2.x names <photo name>_<layerId>.png (master) and <photo name>__vc<N>_<layerId>.png (variant N).
"""

from __future__ import annotations

import io
import os
import re
from pathlib import Path

from bbc.engines import devsettings

SIZE = 2048
SUBDIR = "Masks"
_NAME = re.compile(r"^[^/\\:]{1,255}\.png$", re.IGNORECASE)
_SAFE_ID = re.compile(r"[^A-Za-z0-9_-]")


def masks_dir(folder: Path, create: bool = False) -> Path:
    """Return the BagBridge/Masks directory (any case) or the standard path."""
    svc = devsettings._child_ci(folder, devsettings.SERVICE)
    if svc is None:
        svc = folder / devsettings.SERVICE
        if create:
            svc.mkdir(parents=True, exist_ok=True)
    mdir = devsettings._child_ci(svc, SUBDIR)
    if mdir is None:
        mdir = svc / SUBDIR
        if create:
            mdir.mkdir(parents=True, exist_ok=True)
    return mdir


def mask_name(real: Path, vc: str | None, layer_id: str) -> str:
    """Safe file name: keep [A-Za-z0-9_-], max 40 chars, 'layer' if empty."""
    if not layer_id:
        layer_id = "layer"
    cleaned = _SAFE_ID.sub("_", layer_id)[:40]
    stem = real.name                      # 2.x: "<photo name with extension>_<layer>.png"
    if vc:
        return f"{stem}__vc{vc}_{cleaned}.png"
    return f"{stem}_{cleaned}.png"


def read(path: str | Path, file: str) -> bytes | None:
    """Read a mask file. Returns None when the file does not exist or is invalid."""
    real, vc = devsettings.split_path(path)
    if not real.is_file():
        raise FileNotFoundError("Not found")
    if not _NAME.match(file) or "/" in file or "\\" in file or ".." in file:
        return None
    mdir = masks_dir(real.parent)
    if not mdir.is_dir():
        return None
    target = mdir / file
    if target.is_file():
        return target.read_bytes()
    # case-insensitive lookup
    try:
        for e in os.scandir(mdir):
            if e.name.lower() == file.lower() and e.is_file():
                return Path(e.path).read_bytes()
    except OSError:
        pass
    return None


def write(path: str | Path, layer_id: str, png: bytes) -> str:
    """Validate with Pillow, convert to 'L', resize to 2048×2048, save atomically."""
    real, vc = devsettings.split_path(path)
    if not real.is_file():
        raise FileNotFoundError("Not found")
    if len(png) > 64 * 1024 * 1024:
        raise ValueError("PNG too large")
    # Pillow validation
    from PIL import Image
    try:
        img = Image.open(io.BytesIO(png))
        img.load()
    except Exception as e:  # noqa: BLE001
        raise ValueError("Not a valid PNG image") from e
    if img.mode != "L":
        img = img.convert("L")
    if img.size != (SIZE, SIZE):
        img = img.resize((SIZE, SIZE), Image.BILINEAR)
    fname = mask_name(real, vc, layer_id)
    mdir = masks_dir(real.parent, create=True)
    tmp = mdir / (fname + ".tmp-bbc")
    img.save(tmp, "PNG")
    os.replace(tmp, mdir / fname)
    return fname


def delete(path: str | Path, file: str) -> bool:
    """Delete a mask file. Returns True if a file was removed."""
    real, vc = devsettings.split_path(path)
    if not real.is_file():
        return False
    if not _NAME.match(file) or "/" in file or "\\" in file or ".." in file:
        return False
    mdir = masks_dir(real.parent)
    target = mdir / file
    if target.is_file():
        target.unlink()
        return True
    # case-insensitive lookup
    try:
        for e in os.scandir(mdir):
            if e.name.lower() == file.lower() and e.is_file():
                Path(e.path).unlink()
                return True
    except OSError:
        pass
    return False
