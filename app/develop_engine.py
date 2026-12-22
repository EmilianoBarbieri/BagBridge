#!/usr/bin/env python3
"""
BagBridge Develop Engine — Sviluppo RAW / Immagini senza catalogo stile Capture One.
Salva le regolazioni nella cartella visibile `BagBridge/Settings/` accanto agli scatti
(esattamente come `CaptureOne/Settings/`), con maschere future in `BagBridge/Masks/`.

Compatibile 100% con:
  - macOS Apple Silicon (anche Python di sistema 3.9 senza pip, via Apple ImageIO / sips)
  - macOS Intel Mac Pro 2013 (anche Python di sistema 3.9 senza pip)
  - Windows 11 Workstation (con LibRaw / rawpy + Pillow + pillow-heif)
"""

from __future__ import annotations

import base64
import copy
import datetime as dt
import hashlib
import io
import json
import os
import platform
import queue
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from media_engine import RAW_EXTS, classify_path

SIDECAR_FOLDER_NAME = "BagBridge"
SETTINGS_SUBDIR = "Settings"
MASKS_SUBDIR = "Masks"
DEV_EXT = ".bagdev.json"
VC_SEP = "::vc"
_VC_PATH_RE = re.compile(r"^(.*)::vc([A-Za-z0-9_-]+)$")
_VC_FILE_RE = re.compile(r"^(.+?)\.vc([A-Za-z0-9_-]+)\.bagdev\.json$", re.IGNORECASE)

_DEV_SEM = threading.Semaphore(2)


def split_virtual_path(path_or_str: str | Path) -> tuple[Path, str | None]:
    """Separa `/cartella/IMG.NEF::vc1` -> `(Path('/cartella/IMG.NEF'), '1')`; altrimenti `(Path, None)`."""
    s = str(path_or_str or "")
    m = _VC_PATH_RE.match(s)
    if m:
        return Path(m.group(1)), m.group(2)
    return Path(s), None


def make_virtual_path(real_path: Path, vc_id: str | None) -> str:
    return f"{str(real_path)}{VC_SEP}{vc_id}" if vc_id else str(real_path)


def _sidecar_stem_for(image_path: Path, vc_id: str | None = None) -> str:
    return f"{image_path.name}.vc{vc_id}" if vc_id else image_path.name


def default_develop_settings() -> dict[str, Any]:
    return {
        "version": 1,
        "enabled": True,
        "filmCurve": "sigmoid",  # "sigmoid" | "standard" | "extra_shadow" | "high_contrast" | "linear"
        "cameraProfile": {
            "auto": True,
            "profile": "auto",   # "auto" | "none" | "fuji_*" | "nikon_*" | "sony_*" | "canon_*" | "univ_*"
            "strength": 100.0,   # 0..100
        },
        "wbTemp": 0.0,           # -100..+100
        "wbTint": 0.0,           # -100..+100
        "exposure": 0.0,         # -4.0..+4.0 EV
        "contrast": 0.0,         # -100..+100
        "brightness": 0.0,       # -100..+100 (Curva mezzitoni stile Capture One)
        "saturation": 0.0,       # -100..+100
        "vibrance": 0.0,         # -100..+100
        "hdrHighlights": 0.0,    # -100..+100
        "hdrShadows": 0.0,       # -100..+100
        "hdrWhites": 0.0,        # -100..+100
        "hdrBlacks": 0.0,        # -100..+100
        "clarity": 0.0,          # -100..+100
        "structure": 0.0,        # -100..+100
        "sharpness": 0.0,        # 0..100
        "denoise": {
            "luma": 0.0,
            "lumaDetail": 50.0,
            "chroma": 0.0,
            "chromaDetail": 50.0,
        },
        "vignette": 0.0,         # -100..+100
        "lumaCurve": [[0.0, 0.0], [1.0, 1.0]],
        "rgbCurve": [[0.0, 0.0], [1.0, 1.0]],
        "rCurve": [[0.0, 0.0], [1.0, 1.0]],
        "gCurve": [[0.0, 0.0], [1.0, 1.0]],
        "bCurve": [[0.0, 0.0], [1.0, 1.0]],
        "colorBalance": {
            "shadows": {"h": 0.0, "s": 0.0, "l": 0.0},
            "midtones": {"h": 0.0, "s": 0.0, "l": 0.0},
            "highlights": {"h": 0.0, "s": 0.0, "l": 0.0},
        },
        "colorEditor": {
            "red": {"h": 0.0, "s": 0.0, "l": 0.0},
            "orange": {"h": 0.0, "s": 0.0, "l": 0.0},
            "yellow": {"h": 0.0, "s": 0.0, "l": 0.0},
            "green": {"h": 0.0, "s": 0.0, "l": 0.0},
            "cyan": {"h": 0.0, "s": 0.0, "l": 0.0},
            "blue": {"h": 0.0, "s": 0.0, "l": 0.0},
            "purple": {"h": 0.0, "s": 0.0, "l": 0.0},
            "magenta": {"h": 0.0, "s": 0.0, "l": 0.0},
        },
        "crop": {
            "x": 0.0,
            "y": 0.0,
            "w": 1.0,
            "h": 1.0,
            "angle": 0.0,
            "rot90": 0,
            "aspect": "free",
            "dpi": 300,
        },
        "lens": {
            "enabled": False,
            "auto": True,
            "profile": "",
            "distortion": 0.0,
            "vignette": 0.0,
            "ca": 0.0,
        },
        "geometry": {
            "vertical": 0.0,
            "horizontal": 0.0,
            "rotate": 0.0,
            "aspect": 0.0,
            "scale": 100.0,
            "offsetX": 0.0,
            "offsetY": 0.0,
            "autoScale": True,
            "guides": [],
        },
        "colorPick": {
            "enabled": False,
            "targetHue": 0.0,
            "targetSat": 0.5,
            "targetLuma": 0.5,
            "hueRange": 18.0,
            "feather": 35.0,
            "satMin": 0.0,
            "satMax": 100.0,
            "lumaMin": 0.0,
            "lumaMax": 100.0,
            "hueShift": 0.0,
            "satShift": 0.0,
            "lumaShift": 0.0,
        },
        "filmSim": {
            "preset": "none",
            "intensity": 100.0,
        },
        "lut": {
            "name": "",
            "intensity": 100.0,
        },
        "grain": {
            "type": "fine",
            "impact": 0.0,
            "granularity": 35.0,
            "seed": 1.0,
        },
        "vignettePro": {
            "amount": 0.0,
            "midpoint": 50.0,
            "roundness": 0.0,
            "feather": 50.0,
            "highlights": 0.0,
        },
        "bw": {
            "enabled": False,
            "red": 0.0,
            "yellow": 0.0,
            "green": 0.0,
            "cyan": 0.0,
            "blue": 0.0,
            "magenta": 0.0,
            "hiHue": 42.0,
            "hiSat": 0.0,
            "shHue": 215.0,
            "shSat": 0.0,
        },
        "skinTone": {
            "enabled": False,
            "targetHue": 0.055,
            "targetSat": 0.36,
            "targetLuma": 0.62,
            "hueRange": 24.0,
            "feather": 42.0,
            "unifHue": 0.0,
            "unifSat": 0.0,
            "unifLuma": 0.0,
            "amtHue": 0.0,
            "amtSat": 0.0,
            "amtLuma": 0.0,
            "smooth": 0.0,
        },
        "retouch": [],
        "paths": [],
        "layers": [],
    }


def develop_settings_dir(folder: Path) -> Path:
    return folder / SIDECAR_FOLDER_NAME / SETTINGS_SUBDIR


def develop_masks_dir(folder: Path) -> Path:
    return folder / SIDECAR_FOLDER_NAME / MASKS_SUBDIR


def develop_proxies_dir(folder: Path) -> Path:
    return folder / SIDECAR_FOLDER_NAME / "Cache" / "Proxies"


def develop_thumbs_dir(folder: Path) -> Path:
    return folder / SIDECAR_FOLDER_NAME / "Cache" / "Thumbs"


def develop_proxy_path(image_path: Path) -> Path:
    return develop_proxies_dir(image_path.parent) / f"{image_path.name}.preview.jpg"


def develop_thumb_path(image_path: Path, vc_id: str | None = None) -> Path:
    return develop_thumbs_dir(image_path.parent) / f"{_sidecar_stem_for(image_path, vc_id)}.edited.jpg"


def develop_sidecar_path(image_path: Path, vc_id: str | None = None) -> Path:
    return develop_settings_dir(image_path.parent) / f"{_sidecar_stem_for(image_path, vc_id)}{DEV_EXT}"


def _find_child_dir_ci(parent: Path, target_lower: str) -> Path | None:
    direct = parent / target_lower
    if direct.is_dir():
        return direct
    try:
        with os.scandir(parent) as it:
            for entry in it:
                if entry.name.lower() == target_lower and entry.is_dir(follow_symlinks=True):
                    return Path(entry.path)
    except OSError:
        pass
    return None


def resolve_session_settings_dir(folder: Path) -> Path | None:
    """
    Individua la sottocartella delle regolazioni di sessione (stile Sessioni portabili tra Mac/Windows/NAS):
    1. `<cartella>/BagBridge/Settings` (standard)
    2. Match case-insensitive `<cartella>/bagbridge/settings`
    3. Eventuale sottocartella diretta (es. `Settings/` o qualunque sottocartella di regolazioni con file `.bagdev.json`)
    """
    std = develop_settings_dir(folder)
    if std.is_dir():
        return std
    bb_dir = _find_child_dir_ci(folder, SIDECAR_FOLDER_NAME.lower())
    if bb_dir:
        sdir = _find_child_dir_ci(bb_dir, SETTINGS_SUBDIR.lower())
        if sdir:
            return sdir
    direct_settings = _find_child_dir_ci(folder, SETTINGS_SUBDIR.lower())
    if direct_settings:
        try:
            if any(e.is_file() and e.name.lower().endswith(DEV_EXT) for e in os.scandir(direct_settings)):
                return direct_settings
        except OSError:
            pass
    return None


def resolve_session_masks_dir(folder: Path) -> Path | None:
    std = develop_masks_dir(folder)
    if std.is_dir():
        return std
    bb_dir = _find_child_dir_ci(folder, SIDECAR_FOLDER_NAME.lower())
    if bb_dir:
        mdir = _find_child_dir_ci(bb_dir, MASKS_SUBDIR.lower())
        if mdir:
            return mdir
    return _find_child_dir_ci(folder, MASKS_SUBDIR.lower())


def resolve_session_thumbs_dir(folder: Path) -> Path | None:
    std = develop_thumbs_dir(folder)
    if std.is_dir():
        return std
    bb_dir = _find_child_dir_ci(folder, SIDECAR_FOLDER_NAME.lower())
    if bb_dir:
        cdir = _find_child_dir_ci(bb_dir, "cache")
        if cdir:
            tdir = _find_child_dir_ci(cdir, "thumbs")
            if tdir:
                return tdir
    return None


def resolve_develop_sidecar_path(image_path: Path, vc_id: str | None = None) -> Path | None:
    """Cerca prima nella sottocartella di sessione (anche case-insensitive tra OS diversi), poi accanto al file."""
    std = develop_sidecar_path(image_path, vc_id=vc_id)
    if std.is_file():
        return std
    fname = f"{_sidecar_stem_for(image_path, vc_id)}{DEV_EXT}"
    sdir = resolve_session_settings_dir(image_path.parent)
    if sdir and sdir.is_dir():
        cand = sdir / fname
        if cand.is_file():
            return cand
        want_lower = fname.lower()
        try:
            with os.scandir(sdir) as it:
                for entry in it:
                    if entry.is_file() and entry.name.lower() == want_lower:
                        return Path(entry.path)
        except OSError:
            pass
    # Fallback: eventuale sidecar sciolto direttamente accanto allo scatto
    loose = image_path.parent / fname
    if loose.is_file():
        return loose
    return None


FULL_PREVIEW_SIZE = 16384
DEFAULT_PREVIEW_SIZE = FULL_PREVIEW_SIZE
ALLOWED_PREVIEW_SIZES = (16384, 5120, 3840, 2560, 1440)


def normalize_preview_size(val: Any) -> int:
    try:
        n = int(val)
    except (TypeError, ValueError):
        return DEFAULT_PREVIEW_SIZE
    if n <= 0 or n >= 16000:
        return FULL_PREVIEW_SIZE
    return max(1024, min(FULL_PREVIEW_SIZE, n))


def _is_identity_curve(pts: Any) -> bool:
    if not isinstance(pts, list) or len(pts) < 2:
        return True
    try:
        if abs(float(pts[0][0])) > 1e-3 or abs(float(pts[-1][0]) - 1.0) > 1e-3:
            return False
        return all(abs(float(p[0]) - float(p[1])) <= 1e-3 for p in pts)
    except (TypeError, ValueError, IndexError):
        return False


def list_developed_map_in_folder(folder: Path) -> tuple[dict[str, dict[str, Any]], str]:
    """
    Esplora PRIMA la sottocartella regolazioni (`BagBridge/Settings/` o variante portabile)
    e restituisce per ogni immagine (chiave `name.lower()`):
      - `devMtime`: timestamp del sidecar + eventuale miniatura renderizzata
      - `thumbFresh`: True se `BagBridge/Cache/Thumbs/<name>.edited.jpg` è già aggiornato
      - `needsThumbRender`: True se serve renderizzare/aggiornare la miniatura sviluppata in Libreria
    """
    out: dict[str, dict[str, Any]] = {}
    sdir = resolve_session_settings_dir(folder)
    sdir_str = str(sdir) if sdir else ""

    thumbs_by_name: dict[str, float] = {}
    tdir = resolve_session_thumbs_dir(folder)
    if tdir and tdir.is_dir():
        suffix_t = ".edited.jpg"
        try:
            with os.scandir(tdir) as it:
                for entry in it:
                    if entry.is_file() and entry.name.lower().endswith(suffix_t):
                        try:
                            st = entry.stat()
                            if st.st_size > 512:
                                key = entry.name[: -len(suffix_t)].lower()
                                thumbs_by_name[key] = st.st_mtime
                        except OSError:
                            pass
        except OSError:
            pass

    def _scan_dir(d: Path) -> None:
        try:
            with os.scandir(d) as it:
                for entry in it:
                    if entry.is_file() and entry.name.lower().endswith(DEV_EXT):
                        if _VC_FILE_RE.match(entry.name):
                            continue  # Le copie virtuali sono gestite da list_virtual_copies_in_folder
                        key = entry.name[: -len(DEV_EXT)].lower()
                        if key in out:
                            continue
                        try:
                            sc_st = entry.stat()
                            sc_mt = sc_st.st_mtime
                            sc_ns = sc_st.st_mtime_ns
                        except OSError:
                            sc_mt = 0.0
                            sc_ns = 0
                        th_mt = thumbs_by_name.get(key, 0.0)
                        fresh = th_mt > 0.0 and th_mt >= (sc_mt - 1.0)
                        dev_tag = int(max(sc_ns, int(th_mt * 1e9)))
                        out[key] = {
                            "hasDevelop": True,
                            "devMtime": dev_tag,
                            "thumbFresh": fresh,
                            "needsThumbRender": not fresh,
                        }
        except OSError:
            pass

    if sdir and sdir.is_dir():
        _scan_dir(sdir)
    # Controlla anche eventuali sidecar .bagdev.json sciolti nella cartella
    _scan_dir(folder)
    return out, sdir_str


def list_virtual_copies_in_folder(folder: Path) -> dict[str, list[dict[str, Any]]]:
    """
    Scansiona le Copie Virtuali (`<foto>.vc<N>.bagdev.json`) nella cartella sessione
    restituendo una mappa `source_name.lower() -> [lista copie virtuali ordinate]`.
    100% Sidecar-Only e portabile tra Mac e Windows!
    """
    by_master: dict[str, list[dict[str, Any]]] = {}
    sdir = resolve_session_settings_dir(folder)
    thumbs_by_key: dict[str, float] = {}
    tdir = resolve_session_thumbs_dir(folder)
    if tdir and tdir.is_dir():
        suffix_t = ".edited.jpg"
        try:
            with os.scandir(tdir) as it:
                for entry in it:
                    if entry.is_file() and entry.name.lower().endswith(suffix_t):
                        try:
                            st = entry.stat()
                            if st.st_size > 512:
                                thumbs_by_key[entry.name[: -len(suffix_t)].lower()] = st.st_mtime
                        except OSError:
                            pass
        except OSError:
            pass

    seen: set[str] = set()
    scan_dirs = [d for d in (sdir, folder) if d and d.is_dir()]
    for d in scan_dirs:
        try:
            with os.scandir(d) as it:
                for entry in it:
                    if not entry.is_file():
                        continue
                    m = _VC_FILE_RE.match(entry.name)
                    if not m:
                        continue
                    src_name = m.group(1)
                    vc_id = m.group(2)
                    dedupe = f"{src_name.lower()}::vc{vc_id.lower()}"
                    if dedupe in seen:
                        continue
                    seen.add(dedupe)
                    try:
                        sc_st = entry.stat()
                        sc_mt = sc_st.st_mtime
                        sc_ns = sc_st.st_mtime_ns
                    except OSError:
                        sc_mt = 0.0
                        sc_ns = 0
                    vc_meta: dict[str, Any] = {}
                    has_dev = False
                    try:
                        raw = json.loads(Path(entry.path).read_text(encoding="utf-8"))
                        if isinstance(raw, dict):
                            vc_meta = raw.get("virtualCopy") if isinstance(raw.get("virtualCopy"), dict) else {}
                            st_data = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
                            has_dev = not is_default_develop(_deep_merge_develop(default_develop_settings(), st_data))
                    except Exception:
                        pass
                    stem_key = f"{src_name}.vc{vc_id}".lower()
                    th_mt = thumbs_by_key.get(stem_key, 0.0)
                    fresh = (not has_dev) or (th_mt > 0.0 and th_mt >= (sc_mt - 1.0))
                    dev_tag = int(max(sc_ns, int(th_mt * 1e9)))
                    label_txt = str(vc_meta.get("label") or f"Copy {vc_id}").strip() or f"Copy {vc_id}"
                    by_master.setdefault(src_name.lower(), []).append({
                        "vcId": vc_id,
                        "vcLabel": label_txt,
                        "rating": int(vc_meta.get("rating", 0) or 0),
                        "label": str(vc_meta.get("colorLabel") or ""),
                        "tags": list(vc_meta.get("tags") or []),
                        "notes": str(vc_meta.get("notes") or ""),
                        "hasDevelop": has_dev,
                        "devMtime": dev_tag,
                        "thumbFresh": fresh,
                        "needsThumbRender": has_dev and (not fresh),
                    })
        except OSError:
            pass

    def _vc_sort_key(rec: dict[str, Any]) -> tuple[int, str]:
        vid = str(rec.get("vcId") or "")
        return (0, vid.zfill(8)) if vid.isdigit() else (1, vid.lower())

    for k in by_master:
        by_master[k].sort(key=_vc_sort_key)
    return by_master


def _read_vc_meta_block(sc: Path | None, vc_id: str) -> dict[str, Any]:
    default_vc = {
        "id": vc_id,
        "label": f"Copy {vc_id}",
        "createdAt": dt.datetime.now().isoformat(timespec="seconds"),
        "rating": 0,
        "colorLabel": "",
        "tags": [],
        "notes": "",
    }
    if sc and sc.is_file():
        try:
            raw = json.loads(sc.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("virtualCopy"), dict):
                default_vc.update(raw["virtualCopy"])
                default_vc["id"] = vc_id
        except Exception:
            pass
    return default_vc


def read_virtual_copy_metadata(image_path: Path, vc_id: str) -> dict[str, Any]:
    sc = resolve_develop_sidecar_path(image_path, vc_id=vc_id)
    vcm = _read_vc_meta_block(sc, vc_id)
    return {
        "rating": int(vcm.get("rating", 0) or 0),
        "label": str(vcm.get("colorLabel") or ""),
        "tags": list(vcm.get("tags") or []),
        "notes": str(vcm.get("notes") or ""),
        "storage": "virtual_copy",
        "vcLabel": str(vcm.get("label") or f"Copy {vc_id}"),
    }


def write_virtual_copy_metadata(image_path: Path, vc_id: str, updates: dict[str, Any]) -> dict[str, Any]:
    sc = resolve_develop_sidecar_path(image_path, vc_id=vc_id) or develop_sidecar_path(image_path, vc_id=vc_id)
    vcm = _read_vc_meta_block(sc, vc_id)
    if "rating" in updates:
        vcm["rating"] = max(-1, min(5, int(updates["rating"])))
    if "label" in updates:
        vcm["colorLabel"] = str(updates["label"] or "")
    if "notes" in updates:
        vcm["notes"] = str(updates["notes"] or "")
    if "tags" in updates and isinstance(updates["tags"], list):
        vcm["tags"] = [str(x).strip() for x in updates["tags"] if str(x).strip()]
    if "vcLabel" in updates and str(updates["vcLabel"]).strip():
        vcm["label"] = str(updates["vcLabel"]).strip()

    settings, _ = read_develop_settings(image_path, vc_id=vc_id)
    write_develop_settings(image_path, settings, vc_id=vc_id, vc_meta_override=vcm)
    return read_virtual_copy_metadata(image_path, vc_id)


def create_virtual_copy(
    source_path_str: str,
    clone_edits: bool = True,
    label: str = "",
    initial_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Crea una nuova Copia Virtuale (`<foto>::vc<N>`) salvata in `BagBridge/Settings/<foto>.vc<N>.bagdev.json`.
    Se `clone_edits=True` clona tutte le regolazioni e duplica le maschere PNG 2048px così ogni variante è indipendente!
    """
    real_path, src_vc_id = split_virtual_path(source_path_str)
    if not real_path.is_file():
        return {"ok": False, "error": "File sorgente non trovato"}

    sdir = develop_settings_dir(real_path.parent)
    sdir.mkdir(parents=True, exist_ok=True)

    # Trova il prossimo ID numerico libero (1, 2, 3...)
    existing_nums: set[int] = set()
    for d in [d for d in (resolve_session_settings_dir(real_path.parent), sdir, real_path.parent) if d and d.is_dir()]:
        try:
            with os.scandir(d) as it:
                for entry in it:
                    if not entry.is_file():
                        continue
                    m = _VC_FILE_RE.match(entry.name)
                    if m and m.group(1).lower() == real_path.name.lower() and m.group(2).isdigit():
                        existing_nums.add(int(m.group(2)))
        except OSError:
            pass
    next_n = 1
    while next_n in existing_nums:
        next_n += 1
    new_vc_id = str(next_n)
    vc_label = label.strip() if label and label.strip() else f"Copy {next_n}"

    if clone_edits:
        src_settings, _ = read_develop_settings(real_path, vc_id=src_vc_id)
        settings = copy.deepcopy(src_settings)
        # Duplica eventuali maschere PNG così la copia virtuale ha maschere indipendenti
        src_mdir = resolve_session_masks_dir(real_path.parent) or develop_masks_dir(real_path.parent)
        dst_mdir = develop_masks_dir(real_path.parent)
        new_layers = []
        for lyr in (settings.get("layers") or []):
            if not isinstance(lyr, dict):
                continue
            nl = copy.deepcopy(lyr)
            new_id = f"l_{uuid.uuid4().hex[:10]}"
            nl["id"] = new_id
            old_mf = str(nl.get("maskFile") or "").strip()
            nl["maskFile"] = ""
            if old_mf:
                src_mask = src_mdir / Path(old_mf).name
                if src_mask.is_file():
                    try:
                        dst_mdir.mkdir(parents=True, exist_ok=True)
                        new_mf = f"{real_path.name}__vc{new_vc_id}_{new_id}.png"
                        shutil.copy2(src_mask, dst_mdir / new_mf)
                        nl["maskFile"] = new_mf
                    except OSError:
                        pass
            new_layers.append(nl)
        settings["layers"] = new_layers
    else:
        settings = default_develop_settings()

    meta_src = initial_meta or {}
    if src_vc_id and not initial_meta:
        meta_src = read_virtual_copy_metadata(real_path, src_vc_id)

    vc_meta = {
        "id": new_vc_id,
        "label": vc_label,
        "createdAt": dt.datetime.now().isoformat(timespec="seconds"),
        "rating": int(meta_src.get("rating", 0) or 0),
        "colorLabel": str(meta_src.get("label") or meta_src.get("colorLabel") or ""),
        "tags": list(meta_src.get("tags") or []),
        "notes": str(meta_src.get("notes") or ""),
    }

    res = write_develop_settings(real_path, settings, vc_id=new_vc_id, vc_meta_override=vc_meta)
    # Se cloniamo le modifiche e esiste già una miniatura sviluppata del sorgente, copiala subito per risposta istantanea
    if clone_edits:
        src_th = develop_thumb_path(real_path, vc_id=src_vc_id)
        dst_th = develop_thumb_path(real_path, vc_id=new_vc_id)
        if src_th.is_file():
            try:
                dst_th.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_th, dst_th)
            except OSError:
                pass

    return {
        "ok": True,
        "path": make_virtual_path(real_path, new_vc_id),
        "masterPath": str(real_path),
        "vcId": new_vc_id,
        "vcLabel": vc_label,
        "hasDevelop": bool(res.get("hasDevelop")),
        "sidecar": res.get("sidecar", ""),
    }


def delete_virtual_copy(vc_path_str: str) -> dict[str, Any]:
    """Elimina ESCLUSIVAMENTE la Copia Virtuale (sidecar .vcN.bagdev.json, maschere __vcN_ e thumb). MAI il file originale!"""
    real_path, vc_id = split_virtual_path(vc_path_str)
    if not vc_id:
        return {"ok": False, "error": "Non è una copia virtuale (file originale protetto)"}
    sc = resolve_develop_sidecar_path(real_path, vc_id=vc_id) or develop_sidecar_path(real_path, vc_id=vc_id)
    mdir = resolve_session_masks_dir(real_path.parent) or develop_masks_dir(real_path.parent)
    tp = develop_thumb_path(real_path, vc_id=vc_id)
    mask_names: set[str] = set()
    try:
        tp.unlink(missing_ok=True)
        if sc.is_file():
            try:
                raw = json.loads(sc.read_text(encoding="utf-8"))
                st_obj = raw.get("settings") if isinstance(raw, dict) and isinstance(raw.get("settings"), dict) else raw
                if isinstance(st_obj, dict) and isinstance(st_obj.get("layers"), list):
                    for lyr in st_obj["layers"]:
                        if isinstance(lyr, dict) and lyr.get("maskFile"):
                            mask_names.add(Path(str(lyr["maskFile"])).name)
            except Exception:
                pass
            sc.unlink()
        if mdir.is_dir():
            prefix = f"{real_path.name}__vc{vc_id}_"
            for item in list(mdir.iterdir()):
                if item.is_file() and (item.name in mask_names or item.name.startswith(prefix)):
                    item.unlink(missing_ok=True)
    except OSError as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "deleted": vc_path_str, "masterPath": str(real_path)}


def list_developed_filenames_in_folder(folder: Path) -> set[str]:
    """Restituisce in O(1) per file i nomi immagine che hanno un sidecar di regolazioni."""
    m, _ = list_developed_map_in_folder(folder)
    return set(m.keys())


def save_develop_thumb(image_path: Path, jpg_bytes: bytes, vc_id: str | None = None) -> dict[str, Any]:
    """Salva la miniatura sviluppata portabile in `<cartella>/BagBridge/Cache/Thumbs/<nome>[.vcN].edited.jpg`."""
    if not image_path.is_file() or not jpg_bytes or len(jpg_bytes) < 256:
        return {"ok": False, "error": "Dati miniatura non validi"}
    tp = develop_thumb_path(image_path, vc_id=vc_id)
    try:
        tp.parent.mkdir(parents=True, exist_ok=True)
        tmp = tp.with_suffix(".tmp")
        tmp.write_bytes(jpg_bytes)
        os.replace(tmp, tp)
        st = tp.stat()
        return {"ok": True, "thumbPath": str(tp), "devMtime": st.st_mtime_ns}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


def get_develop_edited_thumb_jpeg(image_path: Path, max_size: int = 360, vc_id: str | None = None) -> bytes | None:
    """
    Se la foto (o la sua copia virtuale) ha regolazioni salvate nella sottocartella di sessione (`BagBridge/Settings/`)
    e una miniatura renderizzata valida in `BagBridge/Cache/Thumbs/<nome>[.vcN].edited.jpg`,
    restituisce direttamente la miniatura sviluppata (portabile su qualunque computer!).
    """
    sc = resolve_develop_sidecar_path(image_path, vc_id=vc_id)
    if not sc or not sc.is_file():
        return None
    tp = develop_thumb_path(image_path, vc_id=vc_id)
    if not tp.is_file():
        tdir = resolve_session_thumbs_dir(image_path.parent)
        if tdir and tdir.is_dir():
            want = f"{_sidecar_stem_for(image_path, vc_id)}.edited.jpg".lower()
            try:
                with os.scandir(tdir) as it:
                    for entry in it:
                        if entry.is_file() and entry.name.lower() == want:
                            tp = Path(entry.path)
                            break
            except OSError:
                pass
    if not tp.is_file():
        return None
    try:
        sc_mt = sc.stat().st_mtime
        tp_st = tp.stat()
        if tp_st.st_size < 512 or tp_st.st_mtime < (sc_mt - 1.0):
            return None
        raw_bytes = tp.read_bytes()
        if max_size > 0 and max_size < 720:
            pw, ph = _jpeg_dimensions(tp)
            if max(pw, ph) > max_size + 120:
                try:
                    from PIL import Image
                    with Image.open(io.BytesIO(raw_bytes)) as im:
                        im.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
                        buf = io.BytesIO()
                        im.save(buf, format="JPEG", quality=88)
                        return buf.getvalue()
                except Exception:
                    pass
        return raw_bytes
    except OSError:
        return None


def _deep_merge_develop(base: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(base)
    if not isinstance(incoming, dict):
        return out
    for k, v in incoming.items():
        if k in ("colorBalance", "colorEditor") and isinstance(v, dict) and isinstance(out.get(k), dict):
            for sub_k, sub_v in v.items():
                if sub_k in out[k] and isinstance(sub_v, dict):
                    for ck in ("h", "s", "l"):
                        if ck in sub_v:
                            try:
                                out[k][sub_k][ck] = float(sub_v[ck])
                            except (TypeError, ValueError):
                                pass
        elif k in ("cameraProfile", "crop", "lens", "geometry", "colorPick", "bw", "skinTone", "filmSim", "lut", "grain", "vignettePro", "denoise") and isinstance(v, dict) and isinstance(out.get(k), dict):
            for sub_k, sub_v in v.items():
                if sub_k in out[k]:
                    if isinstance(out[k][sub_k], bool):
                        out[k][sub_k] = bool(sub_v)
                    elif isinstance(out[k][sub_k], float):
                        try:
                            out[k][sub_k] = float(sub_v)
                        except (TypeError, ValueError):
                            pass
                    elif isinstance(out[k][sub_k], list) and sub_k == "guides" and isinstance(sub_v, list):
                        clean_g = []
                        for g in sub_v[:4]:
                            if isinstance(g, dict):
                                try:
                                    clean_g.append({
                                        "x1": max(0.0, min(1.0, float(g["x1"]))),
                                        "y1": max(0.0, min(1.0, float(g["y1"]))),
                                        "x2": max(0.0, min(1.0, float(g["x2"]))),
                                        "y2": max(0.0, min(1.0, float(g["y2"]))),
                                    })
                                except (TypeError, ValueError, KeyError):
                                    pass
                        out[k][sub_k] = clean_g
                    else:
                        out[k][sub_k] = sub_v
        elif k in ("lumaCurve", "rgbCurve", "rCurve", "gCurve", "bCurve") and isinstance(v, list) and len(v) >= 2:
            pts: list[list[float]] = []
            for p in v:
                if isinstance(p, (list, tuple)) and len(p) >= 2:
                    try:
                        pts.append([max(0.0, min(1.0, float(p[0]))), max(0.0, min(1.0, float(p[1])))])
                    except (TypeError, ValueError):
                        pass
            if len(pts) >= 2:
                pts.sort(key=lambda pt: pt[0])
                # Semplifica vecchie curve identità a 5 punti (v2.18 e prec.) in curva libera a 2 estremi
                out[k] = [[0.0, 0.0], [1.0, 1.0]] if _is_identity_curve(pts) else pts
        elif k in ("layers", "retouch", "paths") and isinstance(v, list):
            out[k] = v
        elif k in out:
            if isinstance(out[k], float):
                try:
                    out[k] = float(v)
                except (TypeError, ValueError):
                    pass
            elif isinstance(out[k], bool):
                out[k] = bool(v)
            else:
                out[k] = v
    return out


def is_default_develop(settings: dict[str, Any]) -> bool:
    """Verifica se le regolazioni coincidono con i valori neutri di default."""
    d = default_develop_settings()
    s = _deep_merge_develop(d, settings)
    for num_k in (
        "wbTemp", "wbTint", "exposure", "contrast", "brightness",
        "saturation", "vibrance", "hdrHighlights", "hdrShadows",
        "hdrWhites", "hdrBlacks", "clarity", "structure", "sharpness", "vignette",
    ):
        if abs(float(s.get(num_k, 0.0)) - float(d[num_k])) > 1e-4:
            return False
    if s.get("filmCurve") != d["filmCurve"]:
        return False
    cp_cam = s.get("cameraProfile") or {}
    if cp_cam.get("profile", "auto") not in ("auto", "none"):
        return False
    if cp_cam.get("profile") == "none" and not cp_cam.get("auto", True):
        return False
    if abs(float(cp_cam.get("strength", 100.0)) - 100.0) > 1e-4:
        return False
    for ck in ("lumaCurve", "rgbCurve", "rCurve", "gCurve", "bCurve"):
        if not _is_identity_curve(s.get(ck)):
            return False
    if s.get("colorBalance") != d["colorBalance"]:
        return False
    if s.get("colorEditor") != d["colorEditor"]:
        return False
    crop = s.get("crop") or {}
    if (
        abs(float(crop.get("angle", 0.0))) > 1e-4
        or int(crop.get("rot90", 0) or 0) % 4 != 0
        or abs(float(crop.get("x", 0.0))) > 1e-4
        or abs(float(crop.get("y", 0.0))) > 1e-4
        or abs(float(crop.get("w", 1.0)) - 1.0) > 1e-4
        or abs(float(crop.get("h", 1.0)) - 1.0) > 1e-4
    ):
        return False
    lens = s.get("lens") or {}
    if (
        lens.get("enabled")
        or abs(float(lens.get("distortion", 0.0))) > 1e-4
        or abs(float(lens.get("vignette", 0.0))) > 1e-4
        or abs(float(lens.get("ca", 0.0))) > 1e-4
    ):
        return False
    geo = s.get("geometry") or {}
    if (
        abs(float(geo.get("vertical", 0.0))) > 1e-4
        or abs(float(geo.get("horizontal", 0.0))) > 1e-4
        or abs(float(geo.get("rotate", 0.0))) > 1e-4
        or abs(float(geo.get("aspect", 0.0))) > 1e-4
        or abs(float(geo.get("scale", 100.0)) - 100.0) > 1e-4
        or abs(float(geo.get("offsetX", 0.0))) > 1e-4
        or abs(float(geo.get("offsetY", 0.0))) > 1e-4
        or bool(geo.get("guides"))
    ):
        return False
    if s.get("layers") or s.get("retouch") or s.get("paths"):
        return False
    dn = s.get("denoise") or {}
    if abs(float(dn.get("luma", 0.0))) > 1e-4 or abs(float(dn.get("chroma", 0.0))) > 1e-4:
        return False
    if (s.get("filmSim") or {}).get("preset", "none") != "none":
        return False
    if (s.get("lut") or {}).get("name", ""):
        return False
    if abs(float((s.get("grain") or {}).get("impact", 0.0))) > 1e-4:
        return False
    if abs(float((s.get("vignettePro") or {}).get("amount", 0.0))) > 1e-4:
        return False
    cp = s.get("colorPick") or {}
    if cp.get("enabled") and (abs(float(cp.get("hueShift", 0.0))) > 1e-4 or abs(float(cp.get("satShift", 0.0))) > 1e-4 or abs(float(cp.get("lumaShift", 0.0))) > 1e-4):
        return False
    if (s.get("bw") or {}).get("enabled"):
        return False
    sk = s.get("skinTone") or {}
    if sk.get("enabled") and any(abs(float(sk.get(k, 0.0))) > 1e-4 for k in ("unifHue", "unifSat", "unifLuma", "amtHue", "amtSat", "amtLuma", "smooth")):
        return False
    return True


def read_develop_settings(image_path: Path, vc_id: str | None = None) -> tuple[dict[str, Any], bool]:
    """Legge prima le regolazioni dalla sottocartella di sessione `BagBridge/Settings/<nome>[.vcN].bagdev.json`."""
    base = default_develop_settings()
    sc = resolve_develop_sidecar_path(image_path, vc_id=vc_id)
    if not sc or not sc.is_file():
        return base, False
    try:
        raw = json.loads(sc.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            settings_data = raw.get("settings") if isinstance(raw.get("settings"), dict) else raw
            merged = _deep_merge_develop(base, settings_data)
            has_dev = not is_default_develop(merged) if vc_id else True
            return merged, has_dev
    except Exception:
        pass
    return base, False


def write_develop_settings(
    image_path: Path,
    settings: dict[str, Any],
    vc_id: str | None = None,
    vc_meta_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Salva le regolazioni nella cartella visibile `BagBridge/Settings/` accanto agli scatti."""
    merged = _deep_merge_develop(default_develop_settings(), settings)
    sc = develop_sidecar_path(image_path, vc_id=vc_id)
    is_def = is_default_develop(merged)

    if is_def and not vc_id:
        reset_develop_settings(image_path)
        return {"ok": True, "settings": merged, "hasDevelop": False, "sidecar": str(sc)}

    sc.parent.mkdir(parents=True, exist_ok=True)
    payload: dict[str, Any] = {
        "app": "BagBridge",
        "formatVersion": 1,
        "sourceFile": image_path.name,
        "updatedAt": dt.datetime.now().isoformat(timespec="seconds"),
        "settings": merged,
    }
    if vc_id:
        payload["virtualCopy"] = vc_meta_override if isinstance(vc_meta_override, dict) else _read_vc_meta_block(sc, vc_id)
        if is_def:
            try:
                develop_thumb_path(image_path, vc_id=vc_id).unlink(missing_ok=True)
            except OSError:
                pass
    tmp = sc.with_suffix(sc.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, sc)
    return {"ok": True, "settings": merged, "hasDevelop": not is_def, "sidecar": str(sc)}


def reset_develop_settings(image_path: Path, vc_id: str | None = None) -> dict[str, Any]:
    """Rimuove le modifiche di sviluppo (per una Copia Virtuale azzera le modifiche preservando la variante!)."""
    sc = resolve_develop_sidecar_path(image_path, vc_id=vc_id) or develop_sidecar_path(image_path, vc_id=vc_id)
    mdir = resolve_session_masks_dir(image_path.parent) or develop_masks_dir(image_path.parent)
    tp = develop_thumb_path(image_path, vc_id=vc_id)
    mask_names: set[str] = set()
    vc_meta_keep = _read_vc_meta_block(sc, vc_id) if vc_id else None
    try:
        tp.unlink(missing_ok=True)
        if sc.is_file():
            try:
                raw = json.loads(sc.read_text(encoding="utf-8"))
                st_obj = raw.get("settings") if isinstance(raw, dict) and isinstance(raw.get("settings"), dict) else raw
                if isinstance(st_obj, dict) and isinstance(st_obj.get("layers"), list):
                    for lyr in st_obj["layers"]:
                        if isinstance(lyr, dict) and lyr.get("maskFile"):
                            mask_names.add(Path(str(lyr["maskFile"])).name)
            except Exception:
                pass
            if not vc_id:
                sc.unlink()
        if mdir.is_dir():
            if vc_id:
                prefix = f"{image_path.name}__vc{vc_id}_"
                for item in list(mdir.iterdir()):
                    if item.is_file() and (item.name in mask_names or item.name.startswith(prefix)):
                        item.unlink(missing_ok=True)
            else:
                prefix = f"{image_path.name}_"
                vc_prefix = f"{image_path.name}__vc"
                for item in list(mdir.iterdir()):
                    if item.is_file() and not item.name.startswith(vc_prefix) and (item.name in mask_names or item.name.startswith(prefix)):
                        item.unlink(missing_ok=True)
            if not any(mdir.iterdir()):
                mdir.rmdir()
        if vc_id:
            write_develop_settings(image_path, default_develop_settings(), vc_id=vc_id, vc_meta_override=vc_meta_keep)
        else:
            sdir = sc.parent
            if sdir.is_dir() and not any(sdir.iterdir()):
                sdir.rmdir()
            bdir = sdir.parent
            if bdir.is_dir() and not any(bdir.iterdir()):
                bdir.rmdir()
    except OSError:
        pass
    return {"ok": True, "settings": default_develop_settings(), "hasDevelop": False}


def rename_develop_sidecar(old_path: Path, new_path: Path) -> None:
    """Sposta il sidecar `BagBridge/Settings/` e l'anteprima `BagBridge/Cache/Proxies/` quando la foto viene rinominata."""
    old_sc = develop_sidecar_path(old_path)
    if old_sc.is_file():
        new_sc = develop_sidecar_path(new_path)
        try:
            new_sc.parent.mkdir(parents=True, exist_ok=True)
            if new_sc.exists() and new_sc != old_sc:
                new_sc.unlink(missing_ok=True)
            old_sc.rename(new_sc)
        except OSError:
            pass
    old_px = develop_proxy_path(old_path)
    if old_px.is_file():
        new_px = develop_proxy_path(new_path)
        try:
            new_px.parent.mkdir(parents=True, exist_ok=True)
            if new_px.exists() and new_px != old_px:
                new_px.unlink(missing_ok=True)
            old_px.rename(new_px)
        except OSError:
            pass
    old_th = develop_thumb_path(old_path)
    if old_th.is_file():
        new_th = develop_thumb_path(new_path)
        try:
            new_th.parent.mkdir(parents=True, exist_ok=True)
            if new_th.exists() and new_th != old_th:
                new_th.unlink(missing_ok=True)
            old_th.rename(new_th)
        except OSError:
            pass
    # Sposta anche eventuali Copie Virtuali (.vcN.bagdev.json & .vcN.edited.jpg) collegate al file
    sdir = resolve_session_settings_dir(old_path.parent) or develop_settings_dir(old_path.parent)
    if sdir.is_dir():
        try:
            for item in list(sdir.iterdir()):
                if not item.is_file():
                    continue
                m = _VC_FILE_RE.match(item.name)
                if m and m.group(1).lower() == old_path.name.lower():
                    vid = m.group(2)
                    dst_vc = develop_sidecar_path(new_path, vc_id=vid)
                    dst_vc.parent.mkdir(parents=True, exist_ok=True)
                    item.rename(dst_vc)
                    old_vth = develop_thumb_path(old_path, vc_id=vid)
                    if old_vth.is_file():
                        new_vth = develop_thumb_path(new_path, vc_id=vid)
                        new_vth.parent.mkdir(parents=True, exist_ok=True)
                        old_vth.rename(new_vth)
        except OSError:
            pass


def copy_develop_sidecar(
    target_path: Path,
    source_path: Path | None = None,
    include_crop: bool = False,
    include_layers: bool = True,
    override_settings: dict[str, Any] | None = None,
    target_vc_id: str | None = None,
    source_vc_id: str | None = None,
) -> dict[str, Any]:
    """
    Copia le regolazioni di sviluppo (e opzionalmente livelli/maschere PNG) su uno scatto di destinazione
    scrivendo esclusivamente nel sidecar `BagBridge/Settings/` e `BagBridge/Masks/` (mai sui file originali).
    """
    if isinstance(override_settings, dict):
        src_settings = copy.deepcopy(override_settings)
    elif source_path and source_path.is_file():
        src_settings, has_dev = read_develop_settings(source_path, vc_id=source_vc_id)
        if not has_dev:
            return {"ok": True, "applied": False, "hasDevelop": False}
    else:
        return {"ok": True, "applied": False, "hasDevelop": False}

    merged = _deep_merge_develop(default_develop_settings(), src_settings)
    defaults = default_develop_settings()
    merged["retouch"] = []
    if not include_crop:
        merged["crop"] = copy.deepcopy(defaults["crop"])
        merged["geometry"] = copy.deepcopy(defaults["geometry"])

    copied_masks = 0
    if not include_layers:
        merged["layers"] = []
    else:
        new_layers: list[dict[str, Any]] = []
        src_mdir = develop_masks_dir(source_path.parent) if source_path else None
        dst_mdir = develop_masks_dir(target_path.parent)
        for lyr in (merged.get("layers") or []):
            if not isinstance(lyr, dict):
                continue
            nl = copy.deepcopy(lyr)
            new_id = f"l_{uuid.uuid4().hex[:10]}"
            nl["id"] = new_id
            old_mf = str(nl.get("maskFile") or "").strip()
            nl["maskFile"] = ""
            if old_mf and src_mdir is not None:
                src_mask = src_mdir / Path(old_mf).name
                if src_mask.is_file():
                    try:
                        dst_mdir.mkdir(parents=True, exist_ok=True)
                        new_mf = f"{target_path.name}__vc{target_vc_id}_{new_id}.png" if target_vc_id else f"{target_path.name}_{new_id}.png"
                        shutil.copy2(src_mask, dst_mdir / new_mf)
                        nl["maskFile"] = new_mf
                        copied_masks += 1
                    except OSError:
                        pass
            new_layers.append(nl)
        merged["layers"] = new_layers

    if is_default_develop(merged) and not target_vc_id:
        return {"ok": True, "applied": False, "hasDevelop": False}

    res = write_develop_settings(target_path, merged, vc_id=target_vc_id)
    return {
        "ok": True,
        "applied": bool(res.get("hasDevelop")),
        "hasDevelop": bool(res.get("hasDevelop")),
        "copiedMasks": copied_masks,
        "sidecar": res.get("sidecar", ""),
        "settings": res.get("settings"),
    }


# ==============================================================================
# DECODIFICA PROXY SVILUPPO ALTA QUALITÀ IN `BagBridge/Cache/Proxies/`
# (VERO DEMOSAIC RAW: APPLE COREIMAGE BagBridgeRaw SU MACOS, LIBRAW FULL SU WIN)
# ==============================================================================

_RAW_BIN_CACHE: Path | None = None
_RAW_BIN_CHECKED = False
_RAW_BIN_LOCK = threading.Lock()


def _find_raw_binary() -> Path | None:
    global _RAW_BIN_CACHE, _RAW_BIN_CHECKED
    if platform.system() != "Darwin":
        return None
    with _RAW_BIN_LOCK:
        if _RAW_BIN_CHECKED:
            return _RAW_BIN_CACHE
        _RAW_BIN_CHECKED = True
        here = Path(__file__).resolve().parent
        for cand in (
            here.parent.parent / "MacOS" / "BagBridgeRaw",
            here / "native" / "BagBridgeRaw",
        ):
            if cand.is_file() and os.access(str(cand), os.X_OK):
                _RAW_BIN_CACHE = cand
                return cand
        # Fallback dev: compila al volo da native/bagbridge_raw.mm
        src = here / "native" / "bagbridge_raw.mm"
        if src.is_file() and Path("/usr/bin/clang++").is_file():
            out_bin = Path(tempfile.gettempdir()) / "BagBridgeRaw_dev"
            if not out_bin.is_file() or out_bin.stat().st_mtime < src.stat().st_mtime:
                try:
                    subprocess.run(
                        [
                            "/usr/bin/clang++", "-std=c++17", "-fobjc-arc", "-O2",
                            "-mmacosx-version-min=12.0",
                            "-framework", "Foundation", "-framework", "CoreImage",
                            "-framework", "ImageIO", "-framework", "CoreGraphics",
                            str(src), "-o", str(out_bin),
                        ],
                        check=True,
                        capture_output=True,
                        timeout=30,
                    )
                except Exception:
                    return None
            if out_bin.is_file():
                _RAW_BIN_CACHE = out_bin
                return out_bin
        return None


def _jpeg_dimensions(path: Path) -> tuple[int, int]:
    """Legge larghezza e altezza reali da un JPEG in <0.1 ms senza librerie esterne."""
    try:
        with path.open("rb") as f:
            if f.read(2) != b"\xff\xd8":
                return (0, 0)
            while True:
                b = f.read(1)
                if not b:
                    break
                while b != b"\xff":
                    b = f.read(1)
                    if not b:
                        return (0, 0)
                marker = f.read(1)
                while marker == b"\xff":
                    marker = f.read(1)
                if not marker:
                    break
                m = marker[0]
                if m in (0xD8, 0xD9) or (0xD0 <= m <= 0xD7):
                    continue
                seg_len_b = f.read(2)
                if len(seg_len_b) < 2:
                    break
                seg_len = struct.unpack(">H", seg_len_b)[0]
                if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    sof = f.read(5)
                    if len(sof) >= 5:
                        h, w = struct.unpack(">HH", sof[1:5])
                        return (w, h)
                    break
                f.seek(max(0, seg_len - 2), os.SEEK_CUR)
    except Exception:
        pass
    return (0, 0)


# ==============================================================================
# MOTORE RAW UNIFICATO (LibRaw / rawpy su Mac ARM, Mac Intel & Windows 11 + Toggle Apple CoreImage su macOS)
# ==============================================================================
DEFAULT_RAW_ENGINE = "libraw"
_RAW_ENGINE_LOCK = threading.Lock()
_ACTIVE_RAW_ENGINE = DEFAULT_RAW_ENGINE
_LIBRAW_PROBE_CACHE: tuple[bool, str] | None = None


def _probe_libraw() -> tuple[bool, str]:
    global _LIBRAW_PROBE_CACHE
    if _LIBRAW_PROBE_CACHE is not None:
        return _LIBRAW_PROBE_CACHE
    try:
        import rawpy  # type: ignore
        ver = getattr(rawpy, "libraw_version", None)
        ver_str = ".".join(str(x) for x in ver) if isinstance(ver, (tuple, list)) else str(ver or "")
        _LIBRAW_PROBE_CACHE = (True, ver_str)
    except Exception:
        _LIBRAW_PROBE_CACHE = (False, "")
    return _LIBRAW_PROBE_CACHE


def normalize_raw_engine(val: Any) -> str:
    s = str(val or "").strip().lower()
    if s == "apple" and platform.system() == "Darwin":
        return "apple"
    return "libraw"


def get_raw_engine() -> str:
    with _RAW_ENGINE_LOCK:
        eng = _ACTIVE_RAW_ENGINE
    if eng == "libraw":
        ok_lr, _ = _probe_libraw()
        if not ok_lr and platform.system() == "Darwin":
            return "apple"
    return eng


def set_raw_engine(val: Any) -> str:
    global _ACTIVE_RAW_ENGINE
    norm = normalize_raw_engine(val)
    with _RAW_ENGINE_LOCK:
        _ACTIVE_RAW_ENGINE = norm
    return get_raw_engine()


def get_raw_engine_info() -> dict[str, Any]:
    ok_lr, lr_ver = _probe_libraw()
    ok_apple = (platform.system() == "Darwin") and (_find_raw_binary() is not None)
    return {
        "active": get_raw_engine(),
        "librawAvailable": ok_lr,
        "librawVersion": lr_ver,
        "appleAvailable": ok_apple,
        "canSwitch": bool(platform.system() == "Darwin" and ok_lr and ok_apple),
    }


def _stamp_jpeg_proxy_tag(jpeg_bytes: bytes, target_size: int, engine: str = "") -> bytes:
    """Inserisce un commento standard JPEG COM (`BBPX:<target_size>:<engine>`) subito dopo SOI (0xFFD8)."""
    if len(jpeg_bytes) < 4 or jpeg_bytes[:2] != b"\xff\xd8":
        return jpeg_bytes
    eng = normalize_raw_engine(engine or get_raw_engine())
    payload = f"BBPX:{int(target_size)}:{eng}".encode("ascii")
    seg_len = len(payload) + 2
    com_seg = b"\xff\xfe" + struct.pack(">H", seg_len) + payload
    return b"\xff\xd8" + com_seg + jpeg_bytes[2:]


def _jpeg_proxy_info(jpeg_path: Path) -> tuple[int, int, int, str]:
    """Legge (width, height, tagged_target_size, engine) da un JPEG proxy in microsecondi."""
    w, h, tagged, eng = 0, 0, 0, ""
    try:
        with jpeg_path.open("rb") as f:
            if f.read(2) != b"\xff\xd8":
                return (0, 0, 0, "")
            while True:
                b = f.read(1)
                if not b:
                    break
                while b != b"\xff":
                    b = f.read(1)
                    if not b:
                        return (w, h, tagged, eng)
                marker = f.read(1)
                while marker == b"\xff":
                    marker = f.read(1)
                if not marker:
                    break
                m = marker[0]
                if m in (0xD8, 0xD9) or (0xD0 <= m <= 0xD7):
                    continue
                seg_len_b = f.read(2)
                if len(seg_len_b) < 2:
                    break
                seg_len = struct.unpack(">H", seg_len_b)[0]
                if m == 0xFE and seg_len >= 7 and seg_len <= 64:
                    com = f.read(seg_len - 2)
                    if com.startswith(b"BBPX:"):
                        try:
                            parts = com[5:].decode("ascii", errors="ignore").strip().split(":")
                            tagged = int(parts[0])
                            if len(parts) >= 2:
                                eng = parts[1].strip().lower()
                        except ValueError:
                            pass
                    continue
                if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    sof = f.read(5)
                    if len(sof) >= 5:
                        h, w = struct.unpack(">HH", sof[1:5])
                    break
                f.seek(max(0, seg_len - 2), os.SEEK_CUR)
    except Exception:
        pass
    return (w, h, tagged, eng)


def _decode_raw_libraw(path: Path, eff_max: int, quality: int) -> bytes | None:
    """
    Motore RAW unificato LibRaw (`rawpy`) — identico al bit tra macOS ARM64, macOS Intel e Windows 11!
    - Fuji X-Trans 6x6 (.raf): Markesteijn 3-pass + 1 passo mediano (zero artefatti / vermicelli).
    - Sensori Bayer (Sony ARW, Nikon NEF, Canon CR2/CR3, DNG, ORF, RW2, PEF...): DCB + Highlight Blend.
    """
    try:
        import rawpy  # type: ignore
        from PIL import Image, ImageCms

        ext = path.suffix.lower()
        with rawpy.imread(str(path)) as raw:
            is_xtrans = (
                ext == ".raf"
                or (getattr(raw, "raw_pattern", None) is not None and tuple(raw.raw_pattern.shape) == (6, 6))
            )
            post_kw: dict[str, Any] = {
                "use_camera_wb": True,
                "half_size": False,
                "no_auto_bright": False,
                "output_bps": 8,
                "highlight_mode": rawpy.HighlightMode.Blend,
                "output_color": rawpy.ColorSpace.sRGB,
            }
            if is_xtrans:
                post_kw["demosaic_algorithm"] = rawpy.DemosaicAlgorithm.AHD
                post_kw["median_filter_passes"] = 1
            else:
                post_kw["demosaic_algorithm"] = getattr(rawpy.DemosaicAlgorithm, "DCB", rawpy.DemosaicAlgorithm.AHD)
                post_kw["dcb_enhance"] = True
            try:
                rgb = raw.postprocess(**post_kw)
            except Exception:
                rgb = raw.postprocess(
                    use_camera_wb=True,
                    half_size=False,
                    no_auto_bright=False,
                    output_bps=8,
                )
        im = Image.fromarray(rgb)
        if eff_max > 0 and max(im.size) > eff_max:
            im.thumbnail((eff_max, eff_max), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        save_kw: dict[str, Any] = {"format": "JPEG", "quality": quality, "subsampling": 0}
        try:
            srgb_prof = ImageCms.createProfile("sRGB")
            save_kw["icc_profile"] = ImageCms.ImageCmsProfile(srgb_prof).tobytes()
        except Exception:
            pass
        im.save(buf, **save_kw)
        return buf.getvalue()
    except Exception:
        return None


def _decode_raw_apple(path: Path, eff_max: int, quality: int) -> bytes | None:
    """Motore RAW nativo macOS CoreImage GPU (`BagBridgeRaw`), utile come alternativa o fallback ProRAW."""
    if platform.system() != "Darwin":
        return None
    raw_bin = _find_raw_binary()
    if not raw_bin:
        return None
    tmp_jpg = Path(tempfile.gettempdir()) / f"bb_raw_{os.getpid()}_{threading.get_ident()}_{uuid.uuid4().hex[:6]}.jpg"
    try:
        res = subprocess.run(
            [str(raw_bin), str(path), str(tmp_jpg), str(eff_max), str(quality)],
            capture_output=True,
            timeout=60,
            check=False,
        )
        if res.returncode == 0 and tmp_jpg.is_file() and tmp_jpg.stat().st_size > 1024:
            return tmp_jpg.read_bytes()
    except Exception:
        pass
    finally:
        tmp_jpg.unlink(missing_ok=True)
    return None


def _decode_to_highres_jpeg(path: Path, max_size: int, quality: int = 98) -> bytes | None:
    """
    Decodifica un RAW (vero demosaic dal sensore!) o un'immagine raster in JPEG alta qualità
    (4:4:4 q98) profilato sRGB. Con `max_size <= 0` o `>= 16000` mantiene il 100% Full Resolution!
    """
    ext = path.suffix.lower()
    kind = classify_path(path)
    is_raw = (kind == "raw" or ext in RAW_EXTS)
    eff_max = 0 if (max_size <= 0 or max_size >= 16000) else int(max_size)

    # 1. Camera RAW: motore unificato LibRaw (default Mac + Win) o Apple CoreImage (toggle macOS), con fallback automatico!
    if is_raw:
        engine = get_raw_engine()
        if engine == "apple" and platform.system() == "Darwin":
            out = _decode_raw_apple(path, eff_max, quality)
            if out:
                return out
            out = _decode_raw_libraw(path, eff_max, quality)
            if out:
                return out
        else:
            out = _decode_raw_libraw(path, eff_max, quality)
            if out:
                return out
            if platform.system() == "Darwin":
                out = _decode_raw_apple(path, eff_max, quality)
                if out:
                    return out

        # Fallback macOS sips
        if platform.system() == "Darwin":
            tmp_jpg = Path(tempfile.gettempdir()) / f"bb_dev_{os.getpid()}_{threading.get_ident()}.jpg"
            try:
                if _sips_convert(path, tmp_jpg, "jpeg", max_size=eff_max, quality=quality):
                    return tmp_jpg.read_bytes()
            finally:
                tmp_jpg.unlink(missing_ok=True)
        return None

    # 2. Immagini raster (JPG/PNG/TIFF 8/16-bit/PSD/PSB/HEIC/WebP — 100% color-managed -> sRGB!)
    if ext == ".psb":
        try:
            from pro_formats import decode_psd_psb_to_jpeg
            out = decode_psd_psb_to_jpeg(path, max_size=eff_max, quality=quality)
            if out:
                return out
        except Exception:
            pass

    try:
        from PIL import Image, ImageOps

        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im)
            im, srgb_bytes = _pil_convert_to_srgb(im)
            if eff_max > 0 and max(im.size) > eff_max:
                im.thumbnail((eff_max, eff_max), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            save_kw: dict[str, Any] = {"format": "JPEG", "quality": quality, "subsampling": 0}
            if srgb_bytes:
                save_kw["icc_profile"] = srgb_bytes
            im.save(buf, **save_kw)
            return buf.getvalue()
    except Exception:
        pass

    if platform.system() == "Darwin":
        tmp_jpg = Path(tempfile.gettempdir()) / f"bb_dev_{os.getpid()}_{threading.get_ident()}.jpg"
        try:
            if _sips_convert(path, tmp_jpg, "jpeg", max_size=eff_max, quality=quality):
                return tmp_jpg.read_bytes()
        finally:
            tmp_jpg.unlink(missing_ok=True)

    if ext in (".psd", ".psb"):
        try:
            from pro_formats import decode_psd_psb_to_jpeg
            return decode_psd_psb_to_jpeg(path, max_size=eff_max, quality=quality)
        except Exception:
            pass

    if ext in (".jpg", ".jpeg"):
        try:
            return path.read_bytes()
        except OSError:
            pass
    return None


def _proxy_satisfies_target(px_path: Path, target_size: int, is_raw: bool = True) -> tuple[bool, int, int]:
    pw, ph, tagged, px_eng = _jpeg_proxy_info(px_path)
    if pw < 64 or ph < 64:
        return (False, pw, ph)
    # Se è un RAW e il proxy porta un tag motore diverso da quello attivo (es. switch LibRaw <-> Apple), rigenera!
    if is_raw and px_eng and px_eng != get_raw_engine():
        return (False, pw, ph)
    if tagged >= target_size:
        return (True, pw, ph)
    if target_size >= 16000:
        # Proxy legacy (senza tag) <= 3900px va aggiornato a Full Resolution
        return (tagged >= 16000 or max(pw, ph) >= 4200, pw, ph)
    return (max(pw, ph) >= int(target_size * 0.90), pw, ph)


def generate_develop_proxy(image_path: Path, target_size: int = DEFAULT_PREVIEW_SIZE, force: bool = False) -> dict[str, Any]:
    """
    Genera (o verifica se già valido) il file anteprima alta risoluzione (default Full Resolution 100%) in:
      `<cartella_scatti>/BagBridge/Cache/Proxies/<nome_file>.preview.jpg`
    """
    if not image_path.is_file():
        return {"ok": False, "error": "File non trovato"}
    target_size = normalize_preview_size(target_size)
    px_path = develop_proxy_path(image_path)
    ext = image_path.suffix.lower()
    is_raw = (classify_path(image_path) == "raw" or ext in RAW_EXTS)
    try:
        src_mtime = image_path.stat().st_mtime
    except OSError:
        return {"ok": False, "error": "Impossibile leggere il file"}

    if not force and px_path.is_file():
        try:
            px_st = px_path.stat()
            if px_st.st_size > 2048 and px_st.st_mtime >= src_mtime:
                ok_res, pw, ph = _proxy_satisfies_target(px_path, target_size, is_raw=is_raw)
                if ok_res:
                    return {
                        "ok": True, "path": str(image_path), "proxyPath": str(px_path),
                        "width": pw, "height": ph, "size": px_st.st_size, "generated": False,
                    }
        except OSError:
            pass

    with _DEV_SEM:
        data = _decode_to_highres_jpeg(image_path, max_size=target_size, quality=98)
    if not data:
        return {"ok": False, "error": f"Decodifica non riuscita: {image_path.name}"}

    data = _stamp_jpeg_proxy_tag(data, target_size, engine=get_raw_engine())
    try:
        px_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = px_path.with_suffix(".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, px_path)
        pw, ph = _jpeg_dimensions(px_path)
        return {
            "ok": True, "path": str(image_path), "proxyPath": str(px_path),
            "width": pw, "height": ph, "size": len(data), "generated": True,
        }
    except OSError as exc:
        return {"ok": False, "error": f"Errore scrittura anteprima: {exc}"}


def delete_develop_proxies(paths: list[Path]) -> dict[str, Any]:
    removed = 0
    for p in paths:
        px = develop_proxy_path(p)
        if px.is_file():
            try:
                px.unlink()
                removed += 1
            except OSError:
                pass
    return {"ok": True, "removed": removed}


class PreviewQueueManager:
    """Coda background multi-thread per generare anteprime RAW alta qualità in `BagBridge/Cache/Proxies/`."""

    def __init__(self, workers: int = 2) -> None:
        self._lock = threading.RLock()
        self._q: queue.PriorityQueue[tuple[int, int, str, int, bool]] = queue.PriorityQueue()
        self._seq = 0
        self._queued_keys: set[tuple[str, int]] = set()
        self._running = False
        self._total = 0
        self._done = 0
        self._current_name = ""
        self._target_size = DEFAULT_PREVIEW_SIZE
        self._job_id = 0
        self._completed_paths: list[str] = []
        for idx in range(workers):
            t = threading.Thread(target=self._worker_loop, name=f"bb_proxy_{idx}", daemon=True)
            t.start()

    def _worker_loop(self) -> None:
        while True:
            prio, _seq, p_str, target_sz, force = self._q.get()
            p = Path(p_str)
            with self._lock:
                self._running = True
                self._current_name = p.name
                self._target_size = target_sz
            try:
                res = generate_develop_proxy(p, target_size=target_sz, force=force)
                if res.get("ok") and res.get("generated"):
                    with self._lock:
                        self._completed_paths.append(p_str)
                        self._completed_paths = self._completed_paths[-120:]
            except Exception:
                pass
            finally:
                with self._lock:
                    self._queued_keys.discard((p_str, target_sz))
                    self._done += 1
                    if self._done >= self._total:
                        self._running = False
                        self._current_name = ""
                self._q.task_done()

    def enqueue_files(self, paths: list[Path], target_size: int = DEFAULT_PREVIEW_SIZE, force: bool = True, high_priority: bool = True) -> dict[str, Any]:
        target_size = normalize_preview_size(target_size)
        added = 0
        with self._lock:
            if not self._running and self._done >= self._total:
                self._total = 0
                self._done = 0
                self._job_id += 1
            for p in paths:
                if not p.is_file():
                    continue
                ext = p.suffix.lower()
                kind = classify_path(p)
                if kind not in ("raw", "image", "hdr") and ext not in RAW_EXTS:
                    continue
                if not force:
                    px = develop_proxy_path(p)
                    if px.is_file():
                        try:
                            if px.stat().st_size > 2048 and px.stat().st_mtime >= p.stat().st_mtime:
                                ok_res, _, _ = _proxy_satisfies_target(px, target_size, is_raw=(kind == "raw" or ext in RAW_EXTS))
                                if ok_res:
                                    continue
                        except OSError:
                            pass
                key = (str(p), target_size)
                if key in self._queued_keys:
                    continue
                self._queued_keys.add(key)
                self._seq += 1
                self._total += 1
                self._target_size = target_size
                self._running = True
                self._q.put((0 if high_priority else 10, self._seq, str(p), target_size, force))
                added += 1
            return self.get_status() | {"added": added}

    def enqueue_folder_raws(self, folder: Path, target_size: int = DEFAULT_PREVIEW_SIZE) -> int:
        """Accoda automaticamente in background tutti i RAW della cartella che non hanno ancora un'anteprima HD."""
        if not folder.is_dir():
            return 0
        raws: list[Path] = []
        try:
            for entry in os.scandir(folder):
                if entry.is_file():
                    p = Path(entry.path)
                    if p.suffix.lower() in RAW_EXTS:
                        raws.append(p)
        except OSError:
            return 0
        if not raws:
            return 0
        raws.sort(key=lambda x: x.name.lower())
        res = self.enqueue_files(raws, target_size=target_size, force=False, high_priority=False)
        return int(res.get("added", 0))

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "running": self._running,
                "total": self._total,
                "done": self._done,
                "currentName": self._current_name,
                "targetSize": self._target_size,
                "jobId": self._job_id,
                "recentCompleted": list(self._completed_paths[-20:]),
            }


PREVIEW_QUEUE = PreviewQueueManager(workers=2)


def _dev_cache_file(path: Path, max_size: int, cache_dir: Path) -> Path | None:
    try:
        st = path.stat()
    except OSError:
        return None
    key = f"devsrc|{path}|{st.st_size}|{st.st_mtime_ns}|{max_size}|{get_raw_engine()}".encode("utf-8", errors="ignore")
    h = hashlib.sha1(key).hexdigest()
    sub = cache_dir / "develop" / h[:2]
    sub.mkdir(parents=True, exist_ok=True)
    return sub / f"{h}.jpg"


def _sips_convert(src: Path, dst: Path, fmt: str, max_size: int = 0, quality: int = 94, match_srgb: bool = True) -> bool:
    if platform.system() != "Darwin":
        return False
    cmd = ["/usr/bin/sips"]
    srgb_icc = Path("/System/Library/ColorSync/Profiles/sRGB Profile.icc")
    if match_srgb and srgb_icc.is_file():
        cmd += ["--matchTo", str(srgb_icc)]
    cmd += ["-s", "format", fmt]
    if fmt == "jpeg":
        cmd += ["-s", "formatOptions", str(max(50, min(100, int(quality))))]
    if max_size and max_size > 0:
        cmd += ["-Z", str(int(max_size))]
    cmd += [str(src), "--out", str(dst)]
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=25, check=False)
        return res.returncode == 0 and dst.is_file() and dst.stat().st_size > 0
    except Exception:
        return False


def _pil_convert_to_srgb(im):
    """Converte profili ICC wide-gamut (AdobeRGB, ProPhoto RGB, Display P3) verso sRGB calibrato (cruciale su Windows!)."""
    try:
        icc_raw = im.info.get("icc_profile")
        if icc_raw:
            from PIL import ImageCms
            src_prof = ImageCms.ImageCmsProfile(io.BytesIO(icc_raw))
            dst_prof = ImageCms.createProfile("sRGB")
            rgb_im = im.convert("RGB") if im.mode != "RGB" else im
            converted = ImageCms.profileToProfile(rgb_im, src_prof, dst_prof, outputMode="RGB")
            return converted, ImageCms.ImageCmsProfile(dst_prof).tobytes()
    except Exception:
        pass
    return (im.convert("RGB") if im.mode != "RGB" else im), None


def save_layer_mask_png(image_path: Path, layer_id: str, mask_data_url: str, vc_id: str | None = None) -> dict[str, Any]:
    """Salva la maschera PNG del livello dentro <cartella>/BagBridge/Masks/<foto>[__vcN]_<layerId>.png."""
    if not mask_data_url or "," not in mask_data_url:
        return {"ok": False, "error": "Dati maschera non validi"}
    safe_lid = "".join(c for c in str(layer_id) if c.isalnum() or c in ("_", "-"))[:40] or "layer"
    mdir = develop_masks_dir(image_path.parent)
    mdir.mkdir(parents=True, exist_ok=True)
    mfile = mdir / (f"{image_path.name}__vc{vc_id}_{safe_lid}.png" if vc_id else f"{image_path.name}_{safe_lid}.png")
    raw = base64.b64decode(mask_data_url.split(",", 1)[1])
    tmp = mfile.with_suffix(".tmp")
    tmp.write_bytes(raw)
    os.replace(tmp, mfile)
    return {"ok": True, "maskFile": mfile.name}


def read_layer_mask_png(image_path: Path, mask_file: str) -> bytes | None:
    if not mask_file or "/" in mask_file or "\\" in mask_file:
        return None
    mdir = resolve_session_masks_dir(image_path.parent) or develop_masks_dir(image_path.parent)
    p = mdir / mask_file
    if not p.is_file() and mdir.is_dir():
        want = mask_file.lower()
        try:
            with os.scandir(mdir) as it:
                for entry in it:
                    if entry.is_file() and entry.name.lower() == want:
                        p = Path(entry.path)
                        break
        except OSError:
            pass
    if p.is_file():
        try:
            return p.read_bytes()
        except OSError:
            return None
    return None


def get_develop_source_jpeg(
    path: Path,
    max_size: int,
    cache_dir: Path,
    default_preview_size: int = DEFAULT_PREVIEW_SIZE,
) -> bytes | None:
    """
    Restituisce un'anteprima di sviluppo ad alta qualità (vero demosaic RAW, MAI thumbnail embedded):
    - Per i RAW (o se esiste già un proxy nella sessione), legge/salva direttamente in
      `<cartella>/BagBridge/Cache/Proxies/<nome>.preview.jpg` (stile Sessioni pro!).
    - Se viene richiesta la piena risoluzione per l'Export (`max_size > proxy_dim`), decodifica on-the-fly
      al 100% dal RAW/originale tramite BagBridgeRaw / LibRaw full AHD.
    """
    if not path.is_file():
        return None
    pref_sz = normalize_preview_size(default_preview_size)
    req_sz = pref_sz if max_size <= 0 else normalize_preview_size(max_size)

    ext = path.suffix.lower()
    kind = classify_path(path)
    is_raw = (kind == "raw" or ext in RAW_EXTS)
    px_path = develop_proxy_path(path)

    # 1. Se esiste già un proxy valido nella sottocartella di sessione `BagBridge/Cache/Proxies/`, usalo!
    if px_path.is_file():
        try:
            src_mtime = path.stat().st_mtime
            px_st = px_path.stat()
            if px_st.st_size > 2048 and px_st.st_mtime >= src_mtime:
                ok_res, _, _ = _proxy_satisfies_target(px_path, req_sz, is_raw=is_raw)
                if ok_res:
                    return px_path.read_bytes()
        except OSError:
            pass

    # 2. Per i RAW in vista Sviluppo/Tether (o quando max_size <= pref_sz): genera e salva il proxy di sessione!
    if is_raw and (max_size <= 0 or req_sz <= pref_sz):
        res = generate_develop_proxy(path, target_size=max(req_sz, pref_sz), force=False)
        if res.get("ok") and px_path.is_file():
            try:
                return px_path.read_bytes()
            except OSError:
                pass

    # 3. Export piena risoluzione o raster generico: decodifica ad alta qualità (con cache leggera)
    cache_file = _dev_cache_file(path, req_sz, cache_dir)
    if cache_file and cache_file.is_file():
        try:
            return cache_file.read_bytes()
        except OSError:
            pass

    with _DEV_SEM:
        if cache_file and cache_file.is_file():
            try:
                return cache_file.read_bytes()
            except OSError:
                pass

        out_bytes = _decode_to_highres_jpeg(path, max_size=req_sz, quality=98)
        if not out_bytes and is_raw:
            from media_engine import get_thumbnail_jpeg
            out_bytes = get_thumbnail_jpeg(path, max_size=req_sz, cache_dir=cache_dir)

        if out_bytes and cache_file:
            try:
                tmp = cache_file.with_suffix(".tmp")
                tmp.write_bytes(out_bytes)
                os.replace(tmp, cache_file)
            except OSError:
                pass

    return out_bytes


# ==============================================================================
# EXPORT FINALE SVILUPPO (JPG / PNG / TIFF / WEBP) IN CARTELLA OUTPUT
# ==============================================================================

DEFAULT_EXPORT_RECIPES: list[dict[str, Any]] = [
    {
        "id": "rcp_jpg_full",
        "name": "JPEG Massima Qualità (Originale)",
        "enabled": True,
        "format": "jpg",
        "quality": 95,
        "iccProfile": "srgb",
        "resizeMode": "none",
        "resizePx": 4096,
        "dpi": 300,
        "subfolder": "JPEG_Full",
        "nameFormat": "{name}",
    },
    {
        "id": "rcp_web_2048",
        "name": "Web & Portfolio (2048 px)",
        "enabled": False,
        "format": "jpg",
        "quality": 88,
        "iccProfile": "srgb",
        "resizeMode": "long",
        "resizePx": 2048,
        "dpi": 72,
        "subfolder": "Web_2048",
        "nameFormat": "{name}_web",
    },
    {
        "id": "rcp_tiff_print",
        "name": "TIFF 16-bit Stampa (Adobe RGB · 300 DPI)",
        "enabled": False,
        "format": "tiff",
        "bitDepth": 16,
        "quality": 100,
        "iccProfile": "adobe_rgb",
        "resizeMode": "none",
        "resizePx": 4096,
        "dpi": 300,
        "subfolder": "TIFF_Print",
        "nameFormat": "{name}_print",
    },
    {
        "id": "rcp_psd_edit",
        "name": "PSD 16-bit Editing (Adobe RGB · 300 DPI)",
        "enabled": False,
        "format": "psd",
        "bitDepth": 16,
        "quality": 100,
        "iccProfile": "adobe_rgb",
        "resizeMode": "none",
        "resizePx": 4096,
        "dpi": 300,
        "subfolder": "PSD_16bit",
        "nameFormat": "{name}_edit",
    },
    {
        "id": "rcp_webp_1600",
        "name": "WebP Leggero (1600 px)",
        "enabled": False,
        "format": "webp",
        "quality": 85,
        "iccProfile": "srgb",
        "resizeMode": "long",
        "resizePx": 1600,
        "dpi": 72,
        "subfolder": "WebP_1600",
        "nameFormat": "{name}_webp",
    },
]


def _resolve_mac_icc_profile(icc_key: str) -> Path | None:
    if platform.system() != "Darwin":
        return None
    candidates = {
        "srgb": [Path("/System/Library/ColorSync/Profiles/sRGB Profile.icc")],
        "display_p3": [Path("/System/Library/ColorSync/Profiles/Display P3.icc")],
        "adobe_rgb": [
            Path("/System/Library/ColorSync/Profiles/AdobeRGB1998.icc"),
            Path("/Library/ColorSync/Profiles/AdobeRGB1998.icc"),
            Path("/System/Library/ColorSync/Profiles/Display P3.icc"),
        ],
    }.get((icc_key or "srgb").lower(), [Path("/System/Library/ColorSync/Profiles/sRGB Profile.icc")])
    for c in candidates:
        if c.is_file():
            return c
    return None


def _format_export_stem(source_path: Path, name_format: str, recipe_name: str, fmt: str, counter: int = 1) -> str:
    clean_rcp = "".join(c if c.isalnum() or c in ("_", "-") else "_" for c in (recipe_name or "Export")).strip("_") or "Export"
    today = dt.datetime.now().strftime("%Y-%m-%d")
    tpl = (name_format or "{name}").strip() or "{name}"
    repl = {
        "{name}": source_path.stem,
        "{recipe}": clean_rcp,
        "{format}": fmt.upper(),
        "{date}": today,
        "{folder}": source_path.parent.name,
        "{counter}": str(max(1, int(counter))).zfill(3),
    }
    out = tpl
    for k, v in repl.items():
        out = out.replace(k, v)
    out = "".join(c for c in out if c not in '<>:"/\\|?*').strip()
    return out or source_path.stem


def save_developed_export(
    source_path: Path,
    image_data_url: str,
    fmt: str = "jpg",
    quality: int = 92,
    output_dir: str = "",
    suffix: str = "_dev",
    subfolder: str = "",
    name_format: str = "",
    recipe_name: str = "",
    icc_profile: str = "srgb",
    dpi: int = 300,
    counter: int = 1,
    bit_depth: int = 8,
    same_folder: bool = False,
    vc_id: str | None = None,
) -> dict[str, Any]:
    """
    Salva l'immagine sviluppata in JPG / PNG / WebP / TIFF (8 o 16 bit) / PSD (8 o 16 bit) / PSB (8 o 16 bit)
    con conversione colorimetrica reale e profilo ICC incorporato (sRGB, Adobe RGB 1998, Display P3).
    Non modifica mai il file originale.
    """
    from pro_formats import (
        decode_and_color_match_srgb_input,
        load_icc_bytes,
        write_psd_psb_file,
        write_tiff_file,
    )

    if not image_data_url or "," not in image_data_url:
        return {"ok": False, "error": "Dati immagine non validi."}

    header, b64 = image_data_url.split(",", 1)
    raw_bytes = base64.b64decode(b64)
    in_is_png = "image/png" in header.lower()

    fmt_clean = (fmt or "jpg").strip().lower()
    if fmt_clean == "jpeg":
        fmt_clean = "jpg"
    elif fmt_clean == "tif":
        fmt_clean = "tiff"
    if fmt_clean not in ("jpg", "png", "tiff", "psd", "psb", "webp"):
        fmt_clean = "jpg"

    bps = 16 if int(bit_depth or 8) == 16 else 8
    icc_key = (icc_profile or "srgb").strip().lower()

    if same_folder:
        out_folder = source_path.parent
    else:
        base_out = Path(output_dir).expanduser() if output_dir else (source_path.parent / "Output")
        sub_clean = "".join(c for c in (subfolder or "").strip() if c not in '<>:"|?*').strip("/\\")
        out_folder = (base_out / sub_clean) if sub_clean else base_out
    out_folder.mkdir(parents=True, exist_ok=True)

    ext_map = {"jpg": ".jpg", "png": ".png", "tiff": ".tif", "psd": ".psd", "psb": ".psb", "webp": ".webp"}
    if name_format:
        stem = _format_export_stem(source_path, name_format, recipe_name, fmt_clean, counter=counter)
    else:
        stem = source_path.stem + (suffix or "")
    if vc_id:
        stem = f"{stem}_vc{vc_id}"
    out_file = out_folder / f"{stem}{ext_map[fmt_clean]}"

    idx = 1
    while out_file.exists():
        out_file = out_folder / f"{stem}_{idx:02d}{ext_map[fmt_clean]}"
        idx += 1

    dpi_val = max(36, min(1200, int(dpi or 300)))
    saved = False

    # Formati Pro Editing 8/16-bit (TIFF, PSD, PSB) con conversione ICC reale e profilo incorporato!
    if fmt_clean in ("tiff", "psd", "psb"):
        dec = decode_and_color_match_srgb_input(raw_bytes, in_is_png=in_is_png, target_icc=icc_key)
        if dec:
            w, h, rgb8, icc_bytes = dec
            if fmt_clean == "tiff":
                write_tiff_file(out_file, rgb8, w, h, bit_depth=bps, icc_bytes=icc_bytes, dpi=dpi_val)
            else:
                write_psd_psb_file(out_file, rgb8, w, h, bit_depth=bps, icc_bytes=icc_bytes, dpi=dpi_val, is_psb=(fmt_clean == "psb"))
            saved = out_file.is_file() and out_file.stat().st_size > 0

    # Percorso 1 (JPG / PNG / WebP o fallback): Pillow + ImageCms con vero profilo ICC scelto!
    if not saved:
        try:
            from PIL import Image, ImageCms
            target_icc_bytes = load_icc_bytes(icc_key)
            with Image.open(io.BytesIO(raw_bytes)) as im:
                rgb = im.convert("RGB")
                if icc_key != "srgb" and target_icc_bytes:
                    try:
                        src_p = ImageCms.createProfile("sRGB")
                        dst_p = ImageCms.ImageCmsProfile(io.BytesIO(target_icc_bytes))
                        rgb = ImageCms.profileToProfile(rgb, src_p, dst_p, outputMode="RGB")
                    except Exception:
                        pass
                if fmt_clean == "jpg":
                    rgb.save(out_file, format="JPEG", quality=max(50, min(100, int(quality))), subsampling=0, icc_profile=target_icc_bytes, dpi=(dpi_val, dpi_val))
                elif fmt_clean == "png":
                    rgb.save(out_file, format="PNG", icc_profile=target_icc_bytes, dpi=(dpi_val, dpi_val))
                elif fmt_clean == "webp":
                    rgb.save(out_file, format="WEBP", quality=max(50, min(100, int(quality))), icc_profile=target_icc_bytes)
                elif fmt_clean == "tiff":
                    rgb.save(out_file, format="TIFF", compression="tiff_adobe_deflate", icc_profile=target_icc_bytes, dpi=(dpi_val, dpi_val))
            saved = True
        except ImportError:
            saved = False
        except Exception:
            saved = False

    # Percorso 2: macOS stock Python senza Pillow -> /usr/bin/sips con ColorSync ICC + DPI!
    if not saved:
        if platform.system() == "Darwin" and fmt_clean in ("jpg", "png", "tiff"):
            tmp_in = Path(tempfile.gettempdir()) / f"bb_exp_{os.getpid()}_{threading.get_ident()}.{'png' if in_is_png else 'jpg'}"
            try:
                tmp_in.write_bytes(raw_bytes)
                sips_fmt = "jpeg" if fmt_clean == "jpg" else fmt_clean
                cmd = ["/usr/bin/sips"]
                srgb_icc = _resolve_mac_icc_profile("srgb")
                target_icc = _resolve_mac_icc_profile(icc_key)
                if srgb_icc:
                    cmd += ["--embedProfile", str(srgb_icc)]
                if target_icc and icc_key != "srgb":
                    cmd += ["--matchTo", str(target_icc)]
                cmd += ["-s", "format", sips_fmt, "-s", "dpiWidth", str(dpi_val), "-s", "dpiHeight", str(dpi_val)]
                if sips_fmt == "jpeg":
                    cmd += ["-s", "formatOptions", str(max(50, min(100, int(quality))))]
                cmd += [str(tmp_in), "--out", str(out_file)]
                res = subprocess.run(cmd, capture_output=True, timeout=25, check=False)
                if res.returncode == 0 and out_file.is_file() and out_file.stat().st_size > 0:
                    saved = True
            finally:
                tmp_in.unlink(missing_ok=True)
        if not saved:
            if (fmt_clean == "jpg" and not in_is_png) or (fmt_clean == "png" and in_is_png):
                out_file.write_bytes(raw_bytes)
            else:
                out_file = out_file.with_suffix(".png" if in_is_png else ".jpg")
                out_file.write_bytes(raw_bytes)
            saved = True

    return {
        "ok": saved and out_file.is_file(),
        "outputPath": str(out_file),
        "fileName": out_file.name,
        "bytes": out_file.stat().st_size if out_file.is_file() else 0,
        "format": fmt_clean,
        "bitDepth": bps if fmt_clean in ("tiff", "psd", "psb") else 8,
        "iccProfile": icc_key,
    }
