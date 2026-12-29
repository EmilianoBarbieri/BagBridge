"""BagBridge 3 — Lensfun lens profiles: search, evaluation at a focal length, automatic match from EXIF (phase 6b).

Database: data/lensfun_db.json, 827 profiles converted from Lensfun (CC-BY-SA 3.0) by BagBridge 2.x:
points = [[focal mm, distortion (poly3 k1·1000), vignetting (edge fall-off %), lateral CA ((vr − vb)/2·50000)], ...].
Matching rules ported from BagBridge 2.x lens_profiles.py. Qwen draft, reviewed by Claude.
"""

from __future__ import annotations

import json
import re
import threading
import unicodedata
from pathlib import Path
from typing import Any

DB_PATH: Path = Path(__file__).resolve().parent.parent / "data" / "lensfun_db.json"

_BRAND_ALIASES: dict[str, str] = {
    "nikkor": "nikon",
    "nikon": "nikon",
    "canon": "canon",
    "sony": "sony",
    "fe": "sony",
    "fujifilm": "fujifilm",
    "fujinon": "fujifilm",
    "fuji": "fujifilm",
    "sigma": "sigma",
    "tamron": "tamron",
    "viltrox": "viltrox",
    "zeiss": "zeiss",
    "carl zeiss": "zeiss",
    "samyang": "samyang",
    "rokinon": "samyang",
    "tokina": "tokina",
    "voigtlander": "voigtländer",
    "voigtländer": "voigtländer",
}

_STOP_TOKENS: set[str] = {
    "mm", "f", "ed", "vr", "ii", "iii", "iv", "usm", "stm", "is", "ois", "oss",
    "wr", "lm", "r", "dg", "dn", "dc", "hsm", "ex", "di", "vc", "usd", "vxd",
    "rxd", "af", "af-s", "af-p", "asph", "if", "macro", "lens", "nikkor",
    "fujinon", "carl", "with", "extender", "converter", "zoom",
}

_PROFILES_CACHE: list[dict[str, Any]] | None = None
_LOCK = threading.Lock()


def _normalize_text(s: str) -> str:
    s = (s or "").lower()
    s = s.replace("voigtlander", "voigtländer")
    s = re.sub(r"(\d)mm\s*f(?=\s*/?\s*\d)", r"\1mm f", s)          # "23mmF1.4" → "23mm f1.4" (Fujifilm style)
    s = re.sub(r"(\d+)\.0(?=\b|mm|-|/)", r"\1", s)
    s = re.sub(r"(?<![a-z])f\s*/?\s*(\d+(?:\.\d+)?)", r" f/\1 ", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*mm", r" \1-\2mm ", s)
    s = re.sub(r"(?<![\d.-])(\d+(?:\.\d+)?)\s*mm", r" \1mm ", s)     # not the end of a zoom range (2.x bug)
    return re.sub(r"\s+", " ", s).strip()


def _extract_focal_sig(norm_text: str) -> str:
    m = re.search(r"\b(\d+(?:\.\d+)?-\d+(?:\.\d+)?)mm\b", norm_text)
    if m:
        return m.group(1)
    m = re.search(r"\b(\d+(?:\.\d+)?)mm\b", norm_text)
    if m:
        return m.group(1)
    m = re.search(r"\b(\d+(?:\.\d+)?-\d+(?:\.\d+)?)\b", norm_text)
    if m:
        return m.group(1)
    return ""


def _extract_aperture_sig(norm_text: str) -> str:
    m = re.search(r"f/(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)", norm_text)
    return m.group(1) if m else ""


def _extract_mount_tokens(norm_text: str) -> set[str]:
    mounts: set[str] = set()
    padded = f" {norm_text} "
    if re.search(r"\brf-?s(?=\s|\d)", norm_text):
        mounts.add("rf-s")
    elif re.search(r"\brf(?=\s|\d)", norm_text):
        mounts.add("rf")
    if re.search(r"\bef-?s(?=\s|\d)", norm_text):
        mounts.add("ef-s")
    elif re.search(r"\bef-?m(?=\s|\d)", norm_text):
        mounts.add("ef-m")
    elif re.search(r"\bef(?=\s|\d)", norm_text):
        mounts.add("ef")
    if "nikkor z" in padded or " z " in padded or re.search(r"\bz(?=\d)", norm_text):
        mounts.add("nikon_z")
    if " dx " in padded:
        mounts.add("nikon_dx")
    if re.search(r"\bfe(?=\s|\d)", norm_text):
        mounts.add("sony_fe")
    if re.search(r"\bxf(?=\s|\d)", norm_text):
        mounts.add("fuji_xf")
    if re.search(r"\bxc(?=\s|\d)", norm_text):
        mounts.add("fuji_xc")
    if re.search(r"\bgf(?=\s|\d)", norm_text):
        mounts.add("fuji_gf")
    if "dg dn" in padded:
        mounts.add("dg_dn")
    if "dg hsm" in padded:
        mounts.add("dg_hsm")
    if "di iii" in padded:
        mounts.add("di_iii")
    if " gm" in padded:
        mounts.add("sony_gm")
    return mounts


def _tokens(norm: str) -> set[str]:
    t = {x for x in re.findall(r"[a-z0-9./-]+", norm) if len(x) >= 2 and x not in _STOP_TOKENS}
    if re.search(r"\d\s?l\b", norm):          # Canon "f/2.8L": the L series is another lens
        t.add("l-series")
    if re.search(r"\bis\b|\bvr\b|\boss\b|\bois\b|\bvc\b", norm):
        t.add("stabilised")
    return t


def _precompute_profile_meta(p: dict[str, Any]) -> dict[str, Any]:
    norm = _normalize_text(p.get("name", ""))
    tokens = _tokens(norm)
    p["_norm"] = norm
    p["_brand_l"] = str(p.get("brand", "")).lower().strip()
    p["_focal_sig"] = _extract_focal_sig(norm)
    p["_ap_sig"] = _extract_aperture_sig(norm)
    p["_mounts"] = _extract_mount_tokens(norm)
    p["_tokens"] = tokens
    return p


def _get_profiles() -> list[dict[str, Any]]:
    global _PROFILES_CACHE
    if _PROFILES_CACHE is not None:
        return _PROFILES_CACHE
    with _LOCK:
        if _PROFILES_CACHE is None:
            _PROFILES_CACHE = _load()
    return _PROFILES_CACHE


def _load() -> list[dict[str, Any]]:

    loaded: list[dict[str, Any]] = []
    if DB_PATH.is_file():
        try:
            raw_list = json.loads(DB_PATH.read_text(encoding="utf-8"))
            if isinstance(raw_list, list) and raw_list:
                loaded = [_precompute_profile_meta(dict(item)) for item in raw_list if isinstance(item, dict)]
        except Exception:  # noqa: BLE001 - a broken database disables lens profiles, never the app
            loaded = []
    for p in loaded:
        p["points"] = sorted((list(map(float, pt[:4])) for pt in p.get("points") or [] if len(pt) >= 4), key=lambda q: q[0])
    return loaded


def _parse_focal_mm(focal_str: str | float | int | None) -> float:
    if focal_str is None:
        return 0.0
    if isinstance(focal_str, (int, float)):
        return float(focal_str)
    m = re.search(r"(\d+(?:\.\d+)?)", str(focal_str))
    return float(m.group(1)) if m else 0.0


def _detect_brand(text: str) -> str:
    low = (text or "").lower()
    for alias, canon in _BRAND_ALIASES.items():
        if re.search(rf"\b{re.escape(alias)}\b", low):
            return canon
    return ""


def profiles() -> list[dict]:
    """Return all loaded profiles (thread-safe, cached)."""
    return [
        {
            "id": p["id"],
            "brand": p["brand"],
            "name": p["name"],
            "crop": p.get("crop", 1.0),
            "points": p["points"],
        }
        for p in _get_profiles()
    ]


def get(profile_id: str) -> dict | None:
    """Return a single profile by id, or None."""
    for p in _get_profiles():
        if p["id"] == profile_id:
            return {
                "id": p["id"],
                "brand": p["brand"],
                "name": p["name"],
                "crop": p.get("crop", 1.0),
                "points": p["points"],
            }
    return None


def search(query: str = "", limit: int = 200) -> list[dict]:
    """Search profiles by query string (case-insensitive, accents ignored)."""
    norm_query = unicodedata.normalize("NFKD", (query or "").lower())
    norm_query = re.sub(r"[^\w\s]", "", norm_query)
    words = norm_query.split()

    results: list[dict[str, str]] = []
    for p in _get_profiles():
        norm_name = unicodedata.normalize("NFKD", p["_norm"]).lower()
        norm_name = re.sub(r"[^\w\s]", "", norm_name)
        combined = f"{p['_brand_l']} {norm_name}"
        if words:
            if all(w in combined for w in words):
                results.append({"id": p["id"], "brand": p["brand"], "name": p["name"]})
        else:
            results.append({"id": p["id"], "brand": p["brand"], "name": p["name"]})

    results.sort(key=lambda r: (r["brand"].lower(), r["name"].lower()))
    return results[:limit]


def evaluate(profile: dict, focal: float | None, fnumber: float | None = None) -> dict:
    """Evaluate a profile at a focal length (linear interpolation). The database keeps the wide-open vignetting:
    with the shot's f-number it is reduced by about 40 % per stop closed down (approximation, never below 10 %)."""
    out = _evaluate(profile, focal)
    n = _parse_focal_mm(fnumber)
    n0 = _parse_focal_mm(_extract_aperture_sig(_normalize_text(str(profile.get("name") or ""))).split("-")[0] or 0)
    v = min(float(out["vignette"]), 60.0)
    if n > 0 and n0 > 0 and n > n0:
        import math
        stops = 2.0 * math.log2(n / n0)
        v *= max(0.1, 1.0 - 0.4 * stops)
    out["vignette"] = round(v, 1)
    return out


def _evaluate(profile: dict, focal: float | None) -> dict:
    pts = profile.get("points") or [[50.0, 0.0, 0.0, 0.0]]
    focal = _parse_focal_mm(focal) or None
    if len(pts) == 1 or focal is None or focal <= 0:
        f0, d0, v0, c0 = pts[0]
        return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal or f0)}
    if focal <= pts[0][0]:
        _, d0, v0, c0 = pts[0]
        return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal)}
    if focal >= pts[-1][0]:
        _, d0, v0, c0 = pts[-1]
        return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal)}
    for i in range(len(pts) - 1):
        f0, d0, v0, c0 = pts[i]
        f1, d1, v1, c1 = pts[i + 1]
        if f0 <= focal <= f1:
            t = (focal - f0) / max(1e-5, (f1 - f0))
            return {
                "distortion": round(d0 + (d1 - d0) * t, 2),
                "vignette": round(v0 + (v1 - v0) * t, 1),
                "ca": round(c0 + (c1 - c0) * t, 2),
                "focal": float(focal),
            }
    _, d0, v0, c0 = pts[0]
    return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal)}


def match(exif: dict) -> dict | None:
    """Match EXIF data against the lens database. Returns None on no match."""
    if not isinstance(exif, dict):
        return None
    raw_lens = str(exif.get("lens") or "").strip()
    raw_cam = str(exif.get("camera") or exif.get("make") or "").strip()
    focal_mm = _parse_focal_mm(exif.get("focal"))
    if not raw_lens:
        return None

    norm_lens = _normalize_text(raw_lens)
    lens_brand = _detect_brand(raw_lens)
    cam_brand = _detect_brand(raw_cam)
    target_brand = lens_brand or cam_brand
    q_focal = _extract_focal_sig(norm_lens)
    q_ap = _extract_aperture_sig(norm_lens)
    q_mounts = _extract_mount_tokens(norm_lens)
    q_tokens = _tokens(norm_lens)

    best: tuple[int, dict[str, Any]] | None = None
    for p in _get_profiles():
        score = 0
        pb = p["_brand_l"]

        # Brand match / mismatch penalty
        if lens_brand:
            if pb == lens_brand:
                score += 40
            else:
                score -= 35
        elif cam_brand:
            if pb == cam_brand:
                score += 22

        # Exact focal signature (e.g. "24-70" or "50") is the strongest signal
        pf = p["_focal_sig"]
        if q_focal and pf:
            if q_focal == pf:
                score += 75
            else:
                # Wrong focal length/range → skip unless near-identical
                continue
        elif q_focal and not pf:
            continue

        # Aperture match (e.g. "2.8", "1.4", "3.5-5.6")
        pa = p["_ap_sig"]
        if q_ap and pa:
            if q_ap == pa:
                score += 45
            elif q_ap.split("-")[0] == pa.split("-")[0]:
                score += 14
            else:
                continue                      # an f/1.4 lens is never an f/4 one (2.x only lowered the score)

        # Mount tokens (RF vs EF, Z vs F, XF vs GF, FE vs A)
        pm = p["_mounts"]
        if q_mounts and pm:
            shared_m = q_mounts & pm
            if shared_m:
                score += 28 * len(shared_m)
            else:
                score -= 22

        # General token overlap (e.g. "gm", "art", "wr", "vr", "ii", "iii")
        shared_t = q_tokens & p["_tokens"]
        if shared_t:
            score += min(40, 10 * len(shared_t))
        for marker in ("l-series", "stabilised"):          # present on one side only: another optical design
            if (marker in q_tokens) != (marker in p["_tokens"]):
                score -= 12

        # Prefer full-frame or matching crop profiles slightly on tie
        if len(p.get("points") or []) >= 3:
            score += 2

        if score >= 85:
            if best is None or score > best[0]:
                best = (score, p)

    if not best:
        return None
    prof = best[1]
    vals = evaluate(prof, focal_mm, exif.get("fnumber"))
    return {
        "id": prof["id"],
        "brand": prof["brand"],
        "name": prof["name"],
        **vals,
    }
