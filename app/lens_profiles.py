#!/usr/bin/env python3
"""
BagBridge Lens Profiles Engine — Open-Source Lensfun Optical Database (827+ profiles)
Covers Nikon (F / Z), Canon (EF / EF-S / EF-M / RF), Sony (FE / E / A),
Fujifilm (XF / XC / GF), Sigma, Tamron, Viltrox, Zeiss, Samyang, Tokina & Voigtländer.

Supports:
  - 827 laboratory-measured optical profiles loaded from lensfun_db.json (Lensfun CC-BY-SA-3.0)
  - Automatic EXIF lens matching (brand + focal range + aperture + mount tokens)
  - Linear focal-length interpolation for zoom lenses (distortion, optical vignette, lateral CA)
  - Optional user custom Lensfun XML files placed in <config_dir>/lensfun/*.xml
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

# Compact fallback if lensfun_db.json is absent
FALLBACK_LENS_PROFILES: list[dict[str, Any]] = [
    {"id": "nikon_24_70_28g", "brand": "Nikon", "name": "AF-S Nikkor 24-70mm f/2.8G ED", "crop": 1.0, "points": [[24, -18.0, 42.0, 0.0], [35, -4.0, 26.0, 0.0], [50, 6.0, 22.0, 0.0], [70, 9.0, 24.0, 0.0]]},
    {"id": "canon_ef_24_70_28ii", "brand": "Canon", "name": "Canon EF 24-70mm f/2.8L II USM", "crop": 1.0, "points": [[24, -23.3, 75.0, 0.0], [50, 2.9, 72.8, 0.0], [70, 6.9, 66.5, 0.0]]},
    {"id": "sony_fe_24_70_28gm", "brand": "Sony", "name": "Sony FE 24-70mm f/2.8 GM", "crop": 1.0, "points": [[24, -17.0, 46.0, 0.0], [50, 7.0, 26.0, 0.0], [70, 10.0, 28.0, 0.0]]},
    {"id": "fuji_xf_16_55_28", "brand": "Fujifilm", "name": "Fujifilm XF16-55mmF2.8 R LM WR", "crop": 1.53, "points": [[16, -37.2, 42.0, 0.0], [35, 4.6, 24.0, 0.0], [55, 23.9, 26.0, 0.0]]},
]

_PROFILES_CACHE: list[dict[str, Any]] | None = None

_BRAND_ALIASES = {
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

_STOP_TOKENS = {
    "mm", "f", "ed", "vr", "ii", "iii", "iv", "usm", "stm", "is", "ois", "oss",
    "wr", "lm", "r", "dg", "dn", "dc", "hsm", "ex", "di", "vc", "usd", "vxd",
    "rxd", "af", "af-s", "af-p", "asph", "if", "macro", "lens", "nikkor",
    "fujinon", "carl", "with", "extender", "converter", "zoom",
}


def _normalize_text(s: str) -> str:
    s = (s or "").lower()
    s = s.replace("voigtlander", "voigtländer")
    s = re.sub(r"(\d+)\.0(?=\b|mm|-|/)", r"\1", s)
    s = re.sub(r"(?<![a-z])f\s*/?\s*(\d+(?:\.\d+)?)", r" f/\1 ", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*mm", r" \1-\2mm ", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*mm", r" \1mm ", s)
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


def _precompute_profile_meta(p: dict[str, Any]) -> dict[str, Any]:
    norm = _normalize_text(p.get("name", ""))
    tokens = {
        t for t in re.findall(r"[a-z0-9./-]+", norm)
        if len(t) >= 2 and t not in _STOP_TOKENS
    }
    p["_norm"] = norm
    p["_brand_l"] = str(p.get("brand", "")).lower().strip()
    p["_focal_sig"] = _extract_focal_sig(norm)
    p["_ap_sig"] = _extract_aperture_sig(norm)
    p["_mounts"] = _extract_mount_tokens(norm)
    p["_tokens"] = tokens
    return p


def _load_custom_lensfun_xmls() -> list[dict[str, Any]]:
    """Loads optional user Lensfun XML files from ~/.config/bagbridge/lensfun/."""
    custom_dir = Path.home() / ".config" / "bagbridge" / "lensfun"
    if not custom_dir.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for xml_path in sorted(custom_dir.glob("*.xml")):
        try:
            root = ET.parse(xml_path).getroot()
        except Exception:
            continue
        for lens_el in root.findall(".//lens"):
            maker = (lens_el.findtext("maker") or "Custom").strip()
            model = (lens_el.findtext("model") or "").strip()
            if not model:
                continue
            crop = float(lens_el.findtext("cropfactor") or 1.0)
            cal = lens_el.find("calibration")
            if cal is None:
                continue
            pts_by_f: dict[float, list[float]] = {}
            for d_el in cal.findall("distortion"):
                try:
                    f = round(float(d_el.attrib.get("focal", "50")), 1)
                    mdl = d_el.attrib.get("model", "")
                    if mdl == "poly3":
                        k_eq = float(d_el.attrib.get("k1", "0"))
                    elif mdl == "ptlens":
                        a = float(d_el.attrib.get("a", "0"))
                        b = float(d_el.attrib.get("b", "0"))
                        c = float(d_el.attrib.get("c", "0"))
                        k_eq = a + b + c
                    elif mdl == "poly5":
                        k_eq = float(d_el.attrib.get("k1", "0")) + float(d_el.attrib.get("k2", "0"))
                    else:
                        continue
                    dist = max(-100.0, min(100.0, round(k_eq * 1000.0, 1)))
                    pts_by_f.setdefault(f, [f, 0.0, 0.0, 0.0])[1] = dist
                except Exception:
                    continue
            for v_el in cal.findall("vignetting"):
                try:
                    f = round(float(v_el.attrib.get("focal", "50")), 1)
                    k1 = float(v_el.attrib.get("k1", "0"))
                    k2 = float(v_el.attrib.get("k2", "0"))
                    k3 = float(v_el.attrib.get("k3", "0"))
                    edge_drop = max(0.0, -(k1 + k2 + k3))
                    vig = max(0.0, min(75.0, round(edge_drop * 100.0, 1)))
                    if f in pts_by_f:
                        pts_by_f[f][2] = max(pts_by_f[f][2], vig)
                    else:
                        pts_by_f[f] = [f, 0.0, vig, 0.0]
                except Exception:
                    continue
            for t_el in cal.findall("tca"):
                try:
                    f = round(float(t_el.attrib.get("focal", "50")), 1)
                    vr = float(t_el.attrib.get("vr", "1.0"))
                    vb = float(t_el.attrib.get("vb", "1.0"))
                    ca = max(-50.0, min(50.0, round(((vr - vb) * 0.5) * 50000.0, 1)))
                    if f in pts_by_f:
                        pts_by_f[f][3] = ca
                except Exception:
                    continue
            if not pts_by_f:
                continue
            pts = [pts_by_f[k] for k in sorted(pts_by_f.keys())]
            slug = re.sub(r"[^a-z0-9]+", "_", f"custom_{maker}_{model}".lower()).strip("_")
            out.append(_precompute_profile_meta({
                "id": slug,
                "brand": maker,
                "name": f"{maker} {model}" if not model.lower().startswith(maker.lower()) else model,
                "crop": crop,
                "points": pts,
            }))
    return out


def _get_profiles() -> list[dict[str, Any]]:
    global _PROFILES_CACHE
    if _PROFILES_CACHE is not None:
        return _PROFILES_CACHE

    loaded: list[dict[str, Any]] = []
    db_path = Path(__file__).resolve().parent / "lensfun_db.json"
    if db_path.is_file():
        try:
            raw_list = json.loads(db_path.read_text(encoding="utf-8"))
            if isinstance(raw_list, list) and raw_list:
                loaded = [_precompute_profile_meta(dict(item)) for item in raw_list if isinstance(item, dict)]
        except Exception:
            loaded = []

    if not loaded:
        loaded = [_precompute_profile_meta(dict(item)) for item in FALLBACK_LENS_PROFILES]

    # Merge any user custom Lensfun XML profiles
    custom = _load_custom_lensfun_xmls()
    if custom:
        seen = {p["id"] for p in loaded}
        for cp in custom:
            if cp["id"] not in seen:
                loaded.append(cp)
                seen.add(cp["id"])

    _PROFILES_CACHE = loaded
    return _PROFILES_CACHE


def _parse_focal_mm(focal_str: str | float | int | None) -> float:
    if focal_str is None:
        return 0.0
    if isinstance(focal_str, (int, float)):
        return float(focal_str)
    m = re.search(r"(\d+(?:\.\d+)?)", str(focal_str))
    return float(m.group(1)) if m else 0.0


def evaluate_profile_at_focal(profile: dict[str, Any], focal_mm: float = 0.0) -> dict[str, float]:
    pts = profile.get("points") or [[50.0, 0.0, 0.0, 0.0]]
    if len(pts) == 1 or focal_mm <= 0:
        f0, d0, v0, c0 = pts[0]
        return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal_mm or f0)}
    if focal_mm <= pts[0][0]:
        _, d0, v0, c0 = pts[0]
        return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal_mm)}
    if focal_mm >= pts[-1][0]:
        _, d0, v0, c0 = pts[-1]
        return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal_mm)}
    for i in range(len(pts) - 1):
        f0, d0, v0, c0 = pts[i]
        f1, d1, v1, c1 = pts[i + 1]
        if f0 <= focal_mm <= f1:
            t = (focal_mm - f0) / max(1e-5, (f1 - f0))
            return {
                "distortion": round(d0 + (d1 - d0) * t, 2),
                "vignette": round(v0 + (v1 - v0) * t, 1),
                "ca": round(c0 + (c1 - c0) * t, 2),
                "focal": float(focal_mm),
            }
    _, d0, v0, c0 = pts[0]
    return {"distortion": float(d0), "vignette": float(v0), "ca": float(c0), "focal": float(focal_mm)}


def list_lens_profiles() -> list[dict[str, Any]]:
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


def _detect_brand(text: str) -> str:
    low = (text or "").lower()
    for alias, canon in _BRAND_ALIASES.items():
        if re.search(rf"\b{re.escape(alias)}\b", low):
            return canon
    return ""


def match_lens_from_exif(exif: dict[str, Any]) -> dict[str, Any] | None:
    """
    Matches EXIF lens + camera + focal length against the 827+ Lensfun database.
    Uses normalized focal signature, aperture signature, brand/mount priority, and token overlap.
    """
    raw_lens = str(exif.get("lens") or "").strip()
    raw_cam = str(exif.get("camera") or "").strip()
    focal_mm = _parse_focal_mm(exif.get("focalLength"))
    if not raw_lens:
        return None

    norm_lens = _normalize_text(raw_lens)
    lens_brand = _detect_brand(raw_lens)
    cam_brand = _detect_brand(raw_cam)
    target_brand = lens_brand or cam_brand
    q_focal = _extract_focal_sig(norm_lens)
    q_ap = _extract_aperture_sig(norm_lens)
    q_mounts = _extract_mount_tokens(norm_lens)
    q_tokens = {
        t for t in re.findall(r"[a-z0-9./-]+", norm_lens)
        if len(t) >= 2 and t not in _STOP_TOKENS
    }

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
                score -= 28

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

        # Prefer full-frame or matching crop profiles slightly on tie
        if len(p.get("points") or []) >= 3:
            score += 2

        if score >= 85:
            if best is None or score > best[0]:
                best = (score, p)

    if not best:
        return None
    prof = best[1]
    vals = evaluate_profile_at_focal(prof, focal_mm)
    return {
        "id": prof["id"],
        "brand": prof["brand"],
        "name": prof["name"],
        **vals,
    }
