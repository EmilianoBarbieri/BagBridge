"""BagBridge 3 — file kinds, hidden entries and natural sort (Qwen; classify/is_hidden fixed in review)."""
from __future__ import annotations

import re
import unicodedata

RAW_EXTS = {".cr2",".cr3",".crw",".nef",".nrw",".arw",".sr2",".srf",".dng",".orf",".rw2",".raf",".pef",
            ".srw",".3fr",".fff",".iiq",".mrw",".x3f",".erf",".mef",".mos",".kdc",".dcr",".rwl"}
IMAGE_EXTS = {".jpg",".jpeg",".jfif",".png",".webp",".tif",".tiff",".bmp",".gif",".psd",".psb",".heic",".heif",
              ".avif",".jp2",".tga",".ppm",".pgm",".pbm"}
HDR_EXTS = {".hdr",".exr"}
VIDEO_EXTS = {".mp4",".mov",".m4v",".webm",".mkv",".avi",".wmv",".mpg",".mpeg",".mts",".m2ts",".3gp"}
AUDIO_EXTS = {".mp3",".wav",".flac",".m4a",".aac",".ogg",".aiff",".aif",".opus"}
PDF_EXTS = {".pdf"}
MODEL3D_EXTS = {".blend",".obj",".fbx",".stl",".glb",".gltf",".usdz",".usd",".c4d",".max",".3ds",".dae",".abc"}
SIDECAR_EXTS = {".xmp"}
SERVICE_DIR = "BagBridge"            # per-folder service dir of v2.x (Settings/, Masks/, Cache/)
FOLDER_META = ".bagbridge_folder.json"
ALWAYS_HIDDEN = {".ds_store","thumbs.db","desktop.ini",".bagbridge_folder.json",".bridgesort",
                 ".bridgecache",".bridgecachet",".localized"}

def _ext(name: str) -> str:
    i = name.rfind(".")
    return name[i:].lower() if i > 0 else ""


def classify(name: str, is_dir: bool = False) -> str:
    """Kind of a file or folder from its name."""
    if is_dir:
        return "folder"
    ext = _ext(name)
    for kind, exts in (("raw", RAW_EXTS), ("image", IMAGE_EXTS), ("hdr", HDR_EXTS), ("video", VIDEO_EXTS),
                       ("audio", AUDIO_EXTS), ("pdf", PDF_EXTS), ("model3d", MODEL3D_EXTS)):
        if ext in exts:
            return kind
    return "other"


def is_hidden(name: str, show_hidden: bool = False) -> bool:
    """True if the entry is not shown in the browser (service files are never shown)."""
    low = name.lower()
    if low in ALWAYS_HIDDEN or name.startswith("._") or name.startswith(".bagbridge_") or low.endswith(".tmp-bbc"):
        return True
    if show_hidden:
        return False
    return (name.startswith(".") or low == SERVICE_DIR.lower() or low.endswith(".bagdev.json")
            or _ext(name) in SIDECAR_EXTS)


def natural_key(name: str) -> tuple:
    """Return a sort key that sorts numerically by digit runs, case-insensitively, with accents normalized."""
    name = unicodedata.normalize("NFC", name)
    parts = re.split(r"(\d+)", name)
    result = []
    for part in parts:
        if part.isdigit():
            result.append((0, int(part)))
        else:
            result.append((1, part.casefold()))
    return tuple(result)
