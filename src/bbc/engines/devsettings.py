"""BagBridge 3 — develop settings sidecars and variants (virtual copies), compatible with BagBridge 2.x.

Files (same places and wrapper as 2.x, so sessions move between computers and versions):
  <folder>/BagBridge/Settings/<name>.bagdev.json          settings of the master
  <folder>/BagBridge/Settings/<name>.vc<N>.bagdev.json    settings of variant N (+ its own rating/label/keywords)
  <folder>/BagBridge/Cache/Thumbs/<name>[.vc<N>].edited.jpg   thumbnail of the developed image
Wrapper: {"app": "BagBridge", "formatVersion": 3, "sourceFile", "updatedAt", "settings": {...}, "virtualCopy": {...}}.
The settings object keeps the 2.x key names (exposure, contrast, saturation, hdrHighlights, ...); keys this version
does not use yet are preserved as they are. A variant is addressed as "<file path>::vc<N>".
(Written by Claude, phase 5.)
"""

from __future__ import annotations

import copy
import datetime as dt
import json
import os
import re
from pathlib import Path



SERVICE = "BagBridge"
VC_SEP = "::vc"
_VC_PATH = re.compile(r"^(.*)::vc([A-Za-z0-9_-]+)$")
_VC_FILE = re.compile(r"^(.+?)\.vc([A-Za-z0-9_-]+)\.bagdev\.json$", re.IGNORECASE)

# keys used by phase 5 (2.x names where the meaning is the same) + new v3 keys
DEFAULTS = {
    "version": 1, "enabled": True,
    "wbMode": "asShot",          # v3: asShot | daylight | custom
    "wbKelvin": 5500.0,          # v3: custom temperature (K)
    "wbTintC": 0.0,              # v3: custom tint (−100 green … +100 magenta)
    "wbTemp": 0.0, "wbTint": 0.0,  # 2.x relative sliders (read for migration only)
    "exposure": 0.0, "contrast": 0.0, "brightness": 0.0, "saturation": 0.0, "vibrance": 0.0,
    "hdrHighlights": 0.0, "hdrShadows": 0.0, "hdrWhites": 0.0, "hdrBlacks": 0.0,
    "clarity": 0.0, "structure": 0.0,
}

# phase 6b: capture sharpening and a little colour noise reduction are on by default for RAW files only
# (camera JPEG/TIFF files are already processed)
RAW_DETAIL = {"sharpen": {"amount": 100, "radius": 0.8, "threshold": 1, "halo": 0},
              "denoise": {"luma": 0, "lumaDetail": 50, "chroma": 25, "chromaDetail": 50}}
OTHER_DETAIL = {"sharpen": {"amount": 0, "radius": 0.8, "threshold": 1, "halo": 0},
                "denoise": {"luma": 0, "lumaDetail": 50, "chroma": 0, "chromaDetail": 50}}


def _detail_defaults(real: Path, st: dict) -> None:
    """Fill sharpen/denoise for files that have none (2.x `sharpness` > 0 becomes an equivalent amount)."""
    try:
        from bbc.engines.filetypes import classify
        base = RAW_DETAIL if classify(real.name) == "raw" else OTHER_DETAIL
    except Exception:  # noqa: BLE001
        base = OTHER_DETAIL
    if not isinstance(st.get("sharpen"), dict):
        sh = dict(base["sharpen"])
        try:
            old = float(st.get("sharpness") or 0)
        except (TypeError, ValueError):
            old = 0.0
        if old > 0:
            sh["amount"] = round(min(500.0, old * 1.5))
        st["sharpen"] = sh
    if not isinstance(st.get("denoise"), dict):
        st["denoise"] = dict(base["denoise"])


def defaults(path: str | Path) -> dict:
    """Default settings of a file (DEFAULTS + the detail defaults of its kind)."""
    real, _vc = split_path(path)
    st = copy.deepcopy(DEFAULTS)
    _detail_defaults(real, st)
    return st


def split_path(p: str | Path) -> tuple[Path, str | None]:
    m = _VC_PATH.match(str(p))
    return (Path(m.group(1)), m.group(2)) if m else (Path(str(p)), None)


def variant_path(real: Path, vc: str | None) -> str:
    return f"{real}{VC_SEP}{vc}" if vc else str(real)


def _child_ci(parent: Path, name: str) -> Path | None:
    p = parent / name
    if p.is_dir():
        return p
    try:
        with os.scandir(parent) as it:
            for e in it:
                if e.name.lower() == name.lower() and e.is_dir():
                    return Path(e.path)
    except OSError:
        pass
    return None


def settings_dir(folder: Path, create: bool = False) -> Path:
    svc = _child_ci(folder, SERVICE)
    sdir = _child_ci(svc, "Settings") if svc else None
    if sdir:
        return sdir
    sdir = folder / SERVICE / "Settings"
    if create:
        sdir.mkdir(parents=True, exist_ok=True)
    return sdir


def thumbs_dir(folder: Path, create: bool = False) -> Path:
    svc = _child_ci(folder, SERVICE)
    cache = _child_ci(svc, "Cache") if svc else None
    tdir = _child_ci(cache, "Thumbs") if cache else None
    if tdir:
        return tdir
    tdir = folder / SERVICE / "Cache" / "Thumbs"
    if create:
        tdir.mkdir(parents=True, exist_ok=True)
    return tdir


def _stem(real: Path, vc: str | None) -> str:
    return f"{real.name}.vc{vc}" if vc else real.name


def sidecar(real: Path, vc: str | None = None, create_dir: bool = False) -> Path:
    return settings_dir(real.parent, create_dir) / f"{_stem(real, vc)}.bagdev.json"


def edited_thumb(real: Path, vc: str | None = None, create_dir: bool = False) -> Path:
    return thumbs_dir(real.parent, create_dir) / f"{_stem(real, vc)}.edited.jpg"


def _read_payload(f: Path) -> dict | None:
    try:
        raw = json.loads(f.read_text("utf-8"))
        return raw if isinstance(raw, dict) else None
    except (OSError, ValueError):
        return None


def _atomic_json(f: Path, obj: dict) -> None:
    tmp = f.with_name(f.name + ".tmp-bbc")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), "utf-8")
    os.replace(tmp, f)


def read(path: str | Path) -> dict:
    """→ {"settings": merged settings, "exists": bool, "legacy": bool (written by 2.x), "variant": dict | None}."""
    real, vc = split_path(path)
    f = sidecar(real, vc)
    payload = _read_payload(f) if f.is_file() else None
    base = copy.deepcopy(DEFAULTS)
    if not payload:
        _detail_defaults(real, base)
        return {"settings": base, "exists": False, "legacy": False, "variant": None}
    st = payload.get("settings") if isinstance(payload.get("settings"), dict) else payload
    base.update({k: v for k, v in st.items() if k not in ("virtualCopy",)})
    _detail_defaults(real, base)
    legacy = int(payload.get("formatVersion") or 1) < 3
    return {"settings": base, "exists": True, "legacy": legacy,
            "variant": payload.get("virtualCopy") if vc else None}


def write(path: str | Path, settings: dict) -> dict:
    real, vc = split_path(path)
    if not real.is_file():
        raise FileNotFoundError("Not found")
    f = sidecar(real, vc, create_dir=True)
    old = _read_payload(f) or {}
    merged = dict(old.get("settings") if isinstance(old.get("settings"), dict) else {})
    merged.update(settings)                               # unknown 2.x keys survive
    payload = {"app": "BagBridge", "formatVersion": 3, "sourceFile": real.name,
               "updatedAt": dt.datetime.now().isoformat(timespec="seconds"), "settings": merged}
    if vc:
        payload["virtualCopy"] = old.get("virtualCopy") or {"id": vc, "label": f"Copy {vc}"}
    _atomic_json(f, payload)
    return read(path)


def reset(path: str | Path) -> None:
    """Master: remove settings and edited thumbnail. Variant: keep it, with default settings."""
    real, vc = split_path(path)
    f = sidecar(real, vc)
    edited_thumb(real, vc).unlink(missing_ok=True)
    if not vc:
        f.unlink(missing_ok=True)
        return
    payload = _read_payload(f) or {}
    payload.update(formatVersion=3, settings={}, updatedAt=dt.datetime.now().isoformat(timespec="seconds"))
    _atomic_json(f, payload)


def has_settings(real: Path) -> bool:
    return sidecar(real).is_file()


# ------------------------------------------------------------------ variants
def list_variants(folder: Path) -> dict[str, list[dict]]:
    """master name (lowercase) → [{"id", "label", "meta": {...}, "mtime"}] sorted by id."""
    out: dict[str, list[dict]] = {}
    sdir = settings_dir(folder)
    if not sdir.is_dir():
        return out
    try:
        entries = list(os.scandir(sdir))
    except OSError:
        return out
    for e in entries:
        m = _VC_FILE.match(e.name)
        if not m:
            continue
        payload = _read_payload(Path(e.path)) or {}
        vcm = payload.get("virtualCopy") if isinstance(payload.get("virtualCopy"), dict) else {}
        try:
            mtime = e.stat().st_mtime
        except OSError:
            mtime = 0.0
        out.setdefault(m.group(1).lower(), []).append({
            "id": m.group(2), "label": str(vcm.get("label") or f"Copy {m.group(2)}"), "mtime": mtime,
            "meta": {"rating": int(vcm.get("rating") or 0), "label": str(vcm.get("colorLabel") or ""),
                     "tags": list(vcm.get("tags") or []), "notes": str(vcm.get("notes") or ""), "storage": "variant"},
        })
    for v in out.values():
        v.sort(key=lambda x: (len(x["id"]), x["id"]))
    return out


def create_variant(path: str | Path, clone: bool = True, label: str = "") -> str:
    real, src_vc = split_path(path)
    if not real.is_file():
        raise FileNotFoundError("Not found")
    sdir = settings_dir(real.parent, create=True)
    used = set()
    for e in os.scandir(sdir):
        m = _VC_FILE.match(e.name)
        if m and m.group(1).lower() == real.name.lower() and m.group(2).isdigit():
            used.add(int(m.group(2)))
    n = 1
    while n in used:
        n += 1
    vc = str(n)
    settings = read(path)["settings"] if clone else {}
    payload = {"app": "BagBridge", "formatVersion": 3, "sourceFile": real.name,
               "updatedAt": dt.datetime.now().isoformat(timespec="seconds"), "settings": settings,
               "virtualCopy": {"id": vc, "label": label.strip() or f"Copy {n}",
                               "createdAt": dt.datetime.now().isoformat(timespec="seconds"),
                               "rating": 0, "colorLabel": "", "tags": [], "notes": ""}}
    _atomic_json(sidecar(real, vc), payload)
    src_thumb = edited_thumb(real, src_vc)
    if clone and src_thumb.is_file():
        try:
            dst = edited_thumb(real, vc, create_dir=True)
            dst.write_bytes(src_thumb.read_bytes())
        except OSError:
            pass
    return variant_path(real, vc)


def delete_variant(path: str | Path) -> None:
    real, vc = split_path(path)
    if not vc:
        raise ValueError("Not a variant")
    sidecar(real, vc).unlink(missing_ok=True)
    edited_thumb(real, vc).unlink(missing_ok=True)


def variant_meta(path: str | Path) -> dict:
    real, vc = split_path(path)
    payload = _read_payload(sidecar(real, vc)) or {}
    vcm = payload.get("virtualCopy") if isinstance(payload.get("virtualCopy"), dict) else {}
    return {"rating": int(vcm.get("rating") or 0), "label": str(vcm.get("colorLabel") or ""),
            "tags": list(vcm.get("tags") or []), "notes": str(vcm.get("notes") or ""), "storage": "variant"}


def write_variant_meta(path: str | Path, updates: dict) -> dict:
    """Rating/label/keywords/notes of a variant live in its own sidecar (2.x behaviour)."""
    from bbc.engines.xmp import _merge_updates
    real, vc = split_path(path)
    f = sidecar(real, vc)
    payload = _read_payload(f)
    if payload is None:
        raise FileNotFoundError("Not found")
    cur = variant_meta(path)
    m = _merge_updates(cur, updates)
    vcm = dict(payload.get("virtualCopy") or {"id": vc})
    vcm.update(rating=m["rating"], colorLabel=m["label"], tags=m["tags"], notes=m["notes"])
    payload["virtualCopy"] = vcm
    _atomic_json(f, payload)
    return {**m, "storage": "variant"}


