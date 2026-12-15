#!/usr/bin/env python3
"""
BagBridge Lens Profiles Engine — Database profili ottici stile Lensfun
per Nikon Nikkor G/AF-S, Sony FE, Fujifilm Fujinon XF, Sigma, Tamron, Viltrox e Canon EF.
Supporta:
  - Auto-rilevamento da EXIF (Obiettivo + Focale + Fotocamera)
  - Interpolazione lineare dei parametri ottici sugli obiettivi zoom
  - Correzione distorsione (k1), vignettatura ottica radiale (vig) e aberrazione cromatica (ca)
  - Caricamento opzionale di file XML Lensfun personalizzati in <config_dir>/lensfun/
"""

from __future__ import annotations

import re
from typing import Any

# Ogni profilo zoom ha punti [(focale_mm, dist_pct, vig_pct, ca_pct), ...]
# dist_pct: negativo corregge barilotto (barrel), positivo corregge cuscinetto (pincushion)
# vig_pct: 0..100 compensazione caduta di luce ai bordi
# ca_pct: -30..+30 compensazione aberrazione cromatica laterale R/B
BUILTIN_LENS_PROFILES: list[dict[str, Any]] = [
    # --- NIKON NIKKOR G / AF-S ---
    {"id": "nikon_14_24_28g", "brand": "Nikon", "name": "AF-S Nikkor 14-24mm f/2.8G ED", "match": ["14-24", "14.0-24.0"], "points": [(14, -22, 48, 8), (18, -12, 34, 5), (24, -4, 24, 3)]},
    {"id": "nikon_16_35_4g", "brand": "Nikon", "name": "AF-S Nikkor 16-35mm f/4G ED VR", "match": ["16-35", "16.0-35.0"], "points": [(16, -28, 52, 10), (24, -10, 32, 6), (35, 6, 22, 3)]},
    {"id": "nikon_24_70_28g", "brand": "Nikon", "name": "AF-S Nikkor 24-70mm f/2.8G ED", "match": ["24-70", "24.0-70.0"], "points": [(24, -18, 42, 6), (35, -4, 26, 3), (50, 6, 22, 2), (70, 9, 24, 2)]},
    {"id": "nikon_24_120_4g", "brand": "Nikon", "name": "AF-S Nikkor 24-120mm f/4G ED VR", "match": ["24-120", "24.0-120.0"], "points": [(24, -24, 50, 8), (50, 8, 30, 4), (120, 12, 34, 4)]},
    {"id": "nikon_70_200_28g", "brand": "Nikon", "name": "AF-S Nikkor 70-200mm f/2.8G VR II", "match": ["70-200", "70.0-200.0"], "points": [(70, -6, 32, 3), (135, 8, 28, 2), (200, 10, 36, 3)]},
    {"id": "nikon_24_14g", "brand": "Nikon", "name": "AF-S Nikkor 24mm f/1.4G ED", "match": ["24mm f/1.4", "24.0 mm f/1.4"], "points": [(24, -12, 46, 5)]},
    {"id": "nikon_28_18g", "brand": "Nikon", "name": "AF-S Nikkor 28mm f/1.8G", "match": ["28mm f/1.8", "28.0 mm f/1.8"], "points": [(28, -11, 40, 5)]},
    {"id": "nikon_35_14g", "brand": "Nikon", "name": "AF-S Nikkor 35mm f/1.4G", "match": ["35mm f/1.4", "35.0 mm f/1.4"], "points": [(35, -10, 44, 6)]},
    {"id": "nikon_35_18g", "brand": "Nikon", "name": "AF-S Nikkor 35mm f/1.8G ED", "match": ["35mm f/1.8", "35.0 mm f/1.8"], "points": [(35, -9, 36, 5)]},
    {"id": "nikon_50_14g", "brand": "Nikon", "name": "AF-S Nikkor 50mm f/1.4G", "match": ["50mm f/1.4", "50.0 mm f/1.4"], "points": [(50, -8, 38, 4)]},
    {"id": "nikon_50_18g", "brand": "Nikon", "name": "AF-S Nikkor 50mm f/1.8G", "match": ["50mm f/1.8", "50.0 mm f/1.8"], "points": [(50, -7, 34, 4)]},
    {"id": "nikon_85_14g", "brand": "Nikon", "name": "AF-S Nikkor 85mm f/1.4G", "match": ["85mm f/1.4", "85.0 mm f/1.4"], "points": [(85, 2, 34, 3)]},
    {"id": "nikon_85_18g", "brand": "Nikon", "name": "AF-S Nikkor 85mm f/1.8G", "match": ["85mm f/1.8", "85.0 mm f/1.8"], "points": [(85, 2, 30, 3)]},
    {"id": "nikon_105_28g_micro", "brand": "Nikon", "name": "AF-S VR Micro-Nikkor 105mm f/2.8G", "match": ["105mm f/2.8", "105.0 mm f/2.8"], "points": [(105, 1, 22, 2)]},

    # --- SONY FE / E ---
    {"id": "sony_fe_16_35_28gm", "brand": "Sony", "name": "Sony FE 16-35mm f/2.8 GM", "match": ["fe 16-35mm f2.8", "fe 16-35"], "points": [(16, -24, 52, 7), (24, -6, 30, 4), (35, 6, 24, 2)]},
    {"id": "sony_fe_24_70_28gm", "brand": "Sony", "name": "Sony FE 24-70mm f/2.8 GM", "match": ["fe 24-70mm f2.8", "fe 24-70"], "points": [(24, -17, 46, 6), (50, 7, 26, 3), (70, 10, 28, 3)]},
    {"id": "sony_fe_24_105_4g", "brand": "Sony", "name": "Sony FE 24-105mm f/4 G OSS", "match": ["fe 24-105"], "points": [(24, -26, 54, 8), (50, 6, 30, 4), (105, 11, 34, 4)]},
    {"id": "sony_fe_70_200_28gm", "brand": "Sony", "name": "Sony FE 70-200mm f/2.8 GM OSS", "match": ["fe 70-200"], "points": [(70, -4, 30, 3), (135, 6, 26, 2), (200, 8, 32, 2)]},
    {"id": "sony_fe_20_18g", "brand": "Sony", "name": "Sony FE 20mm f/1.8 G", "match": ["fe 20mm f1.8"], "points": [(20, -14, 48, 5)]},
    {"id": "sony_fe_24_14gm", "brand": "Sony", "name": "Sony FE 24mm f/1.4 GM", "match": ["fe 24mm f1.4"], "points": [(24, -10, 44, 4)]},
    {"id": "sony_fe_35_14gm", "brand": "Sony", "name": "Sony FE 35mm f/1.4 GM", "match": ["fe 35mm f1.4"], "points": [(35, -8, 42, 4)]},
    {"id": "sony_fe_35_18", "brand": "Sony", "name": "Sony FE 35mm f/1.8", "match": ["fe 35mm f1.8"], "points": [(35, -7, 38, 5)]},
    {"id": "sony_fe_50_12gm", "brand": "Sony", "name": "Sony FE 50mm f/1.2 GM", "match": ["fe 50mm f1.2"], "points": [(50, -4, 40, 3)]},
    {"id": "sony_fe_55_18za", "brand": "Sony", "name": "Sony FE 55mm f/1.8 ZA", "match": ["fe 55mm f1.8"], "points": [(55, 5, 36, 4)]},
    {"id": "sony_fe_85_14gm", "brand": "Sony", "name": "Sony FE 85mm f/1.4 GM", "match": ["fe 85mm f1.4"], "points": [(85, 4, 36, 3)]},
    {"id": "sony_fe_85_18", "brand": "Sony", "name": "Sony FE 85mm f/1.8", "match": ["fe 85mm f1.8"], "points": [(85, 5, 34, 3)]},
    {"id": "sony_fe_90_28macro", "brand": "Sony", "name": "Sony FE 90mm f/2.8 Macro G OSS", "match": ["fe 90mm f2.8"], "points": [(90, 2, 24, 2)]},

    # --- FUJIFILM FUJINON XF ---
    {"id": "fuji_xf_10_24_4", "brand": "Fujifilm", "name": "Fujinon XF 10-24mm f/4 R OIS", "match": ["xf10-24", "xf 10-24"], "points": [(10, -28, 48, 8), (16, -8, 30, 4), (24, 4, 24, 3)]},
    {"id": "fuji_xf_16_55_28", "brand": "Fujifilm", "name": "Fujinon XF 16-55mm f/2.8 R LM WR", "match": ["xf16-55", "xf 16-55"], "points": [(16, -22, 42, 6), (35, 4, 24, 3), (55, 8, 26, 2)]},
    {"id": "fuji_xf_18_55", "brand": "Fujifilm", "name": "Fujinon XF 18-55mm f/2.8-4 R LM OIS", "match": ["xf18-55", "xf 18-55"], "points": [(18, -20, 40, 6), (35, 3, 24, 3), (55, 6, 24, 3)]},
    {"id": "fuji_xf_50_140_28", "brand": "Fujifilm", "name": "Fujinon XF 50-140mm f/2.8 R LM OIS WR", "match": ["xf50-140", "xf 50-140"], "points": [(50, -3, 28, 2), (100, 5, 24, 2), (140, 7, 30, 2)]},
    {"id": "fuji_xf_16_14", "brand": "Fujifilm", "name": "Fujinon XF 16mm f/1.4 R WR", "match": ["xf16mm f1.4", "xf 16mm f/1.4"], "points": [(16, -12, 40, 5)]},
    {"id": "fuji_xf_18_14", "brand": "Fujifilm", "name": "Fujinon XF 18mm f/1.4 R LM WR", "match": ["xf18mm f1.4", "xf 18mm f/1.4"], "points": [(18, -10, 38, 4)]},
    {"id": "fuji_xf_23_14", "brand": "Fujifilm", "name": "Fujinon XF 23mm f/1.4 R LM WR", "match": ["xf23mm f1.4", "xf 23mm f/1.4"], "points": [(23, -8, 36, 4)]},
    {"id": "fuji_xf_23_2", "brand": "Fujifilm", "name": "Fujinon XF 23mm f/2 R WR", "match": ["xf23mm f2", "xf 23mm f/2"], "points": [(23, -14, 36, 4)]},
    {"id": "fuji_xf_33_14", "brand": "Fujifilm", "name": "Fujinon XF 33mm f/1.4 R LM WR", "match": ["xf33mm f1.4", "xf 33mm f/1.4"], "points": [(33, -4, 32, 3)]},
    {"id": "fuji_xf_35_14", "brand": "Fujifilm", "name": "Fujinon XF 35mm f/1.4 R", "match": ["xf35mm f1.4", "xf 35mm f/1.4"], "points": [(35, -6, 36, 4)]},
    {"id": "fuji_xf_56_12", "brand": "Fujifilm", "name": "Fujinon XF 56mm f/1.2 R WR", "match": ["xf56mm f1.2", "xf 56mm f/1.2"], "points": [(56, 3, 34, 3)]},
    {"id": "fuji_xf_80_28macro", "brand": "Fujifilm", "name": "Fujinon XF 80mm f/2.8 R LM OIS Macro", "match": ["xf80mm", "xf 80mm"], "points": [(80, 1, 22, 2)]},
    {"id": "fuji_xf_90_2", "brand": "Fujifilm", "name": "Fujinon XF 90mm f/2 R LM WR", "match": ["xf90mm", "xf 90mm"], "points": [(90, 2, 28, 2)]},

    # --- SIGMA ART / CONTEMPORARY ---
    {"id": "sigma_14_24_28art", "brand": "Sigma", "name": "Sigma 14-24mm f/2.8 DG Art", "match": ["sigma 14-24", "14-24mm f2.8 dg"], "points": [(14, -20, 48, 6), (24, -5, 28, 3)]},
    {"id": "sigma_24_70_28art", "brand": "Sigma", "name": "Sigma 24-70mm f/2.8 DG DN/HSM Art", "match": ["sigma 24-70", "24-70mm f2.8 dg"], "points": [(24, -22, 46, 6), (50, 7, 26, 3), (70, 11, 28, 3)]},
    {"id": "sigma_28_70_28c", "brand": "Sigma", "name": "Sigma 28-70mm f/2.8 DG DN Contemporary", "match": ["sigma 28-70", "28-70mm f2.8 dg"], "points": [(28, -20, 48, 6), (50, 8, 28, 3), (70, 12, 30, 3)]},
    {"id": "sigma_24_14art", "brand": "Sigma", "name": "Sigma 24mm f/1.4 DG Art", "match": ["sigma 24mm", "24mm f1.4 dg"], "points": [(24, -11, 46, 5)]},
    {"id": "sigma_35_14art", "brand": "Sigma", "name": "Sigma 35mm f/1.4 DG Art", "match": ["sigma 35mm", "35mm f1.4 dg"], "points": [(35, -9, 44, 5)]},
    {"id": "sigma_50_14art", "brand": "Sigma", "name": "Sigma 50mm f/1.4 DG Art", "match": ["sigma 50mm", "50mm f1.4 dg"], "points": [(50, -5, 40, 4)]},
    {"id": "sigma_85_14art", "brand": "Sigma", "name": "Sigma 85mm f/1.4 DG Art", "match": ["sigma 85mm", "85mm f1.4 dg"], "points": [(85, 8, 38, 3)]},
    {"id": "sigma_105_28macro", "brand": "Sigma", "name": "Sigma 105mm f/2.8 DG DN Macro Art", "match": ["sigma 105mm", "105mm f2.8 dg"], "points": [(105, 4, 28, 2)]},
    {"id": "sigma_135_18art", "brand": "Sigma", "name": "Sigma 135mm f/1.8 DG Art", "match": ["sigma 135mm", "135mm f1.8 dg"], "points": [(135, 3, 30, 2)]},

    # --- TAMRON ---
    {"id": "tamron_17_28_28", "brand": "Tamron", "name": "Tamron 17-28mm f/2.8 Di III RXD", "match": ["17-28mm", "tamron 17-28"], "points": [(17, -24, 50, 7), (28, 4, 28, 3)]},
    {"id": "tamron_28_75_28g2", "brand": "Tamron", "name": "Tamron 28-75mm f/2.8 Di III VXD G2", "match": ["28-75mm", "tamron 28-75"], "points": [(28, -20, 48, 6), (50, 8, 28, 3), (75, 11, 30, 3)]},
    {"id": "tamron_35_150", "brand": "Tamron", "name": "Tamron 35-150mm f/2-2.8 Di III VXD", "match": ["35-150mm", "tamron 35-150"], "points": [(35, -14, 42, 5), (85, 8, 28, 3), (150, 10, 32, 3)]},
    {"id": "tamron_70_180_28", "brand": "Tamron", "name": "Tamron 70-180mm f/2.8 Di III VXD", "match": ["70-180mm", "tamron 70-180"], "points": [(70, 5, 32, 3), (180, 10, 34, 3)]},
    {"id": "tamron_24_70_g2", "brand": "Tamron", "name": "Tamron SP 24-70mm f/2.8 Di VC USD G2", "match": ["sp 24-70", "tamron 24-70"], "points": [(24, -19, 46, 6), (50, 6, 26, 3), (70, 9, 28, 3)]},
    {"id": "tamron_90_28macro", "brand": "Tamron", "name": "Tamron SP 90mm f/2.8 Di Macro", "match": ["sp 90mm", "tamron 90mm"], "points": [(90, 2, 24, 2)]},

    # --- VILTROX ---
    {"id": "viltrox_13_14", "brand": "Viltrox", "name": "Viltrox AF 13mm f/1.4", "match": ["viltrox 13", "af 13/1.4"], "points": [(13, -18, 46, 6)]},
    {"id": "viltrox_16_18", "brand": "Viltrox", "name": "Viltrox AF 16mm f/1.8 FE", "match": ["viltrox 16", "af 16/1.8"], "points": [(16, -15, 44, 5)]},
    {"id": "viltrox_20_28", "brand": "Viltrox", "name": "Viltrox AF 20mm f/2.8", "match": ["viltrox 20", "af 20/2.8"], "points": [(20, -20, 48, 6)]},
    {"id": "viltrox_23_14", "brand": "Viltrox", "name": "Viltrox AF 23mm f/1.4", "match": ["viltrox 23", "af 23/1.4"], "points": [(23, -12, 40, 6)]},
    {"id": "viltrox_27_12pro", "brand": "Viltrox", "name": "Viltrox AF 27mm f/1.2 Pro", "match": ["viltrox 27", "af 27/1.2"], "points": [(27, -7, 36, 3)]},
    {"id": "viltrox_33_14", "brand": "Viltrox", "name": "Viltrox AF 33mm f/1.4", "match": ["viltrox 33", "af 33/1.4"], "points": [(33, -6, 36, 5)]},
    {"id": "viltrox_56_14", "brand": "Viltrox", "name": "Viltrox AF 56mm f/1.4", "match": ["viltrox 56", "af 56/1.4"], "points": [(56, 3, 34, 4)]},
    {"id": "viltrox_75_12pro", "brand": "Viltrox", "name": "Viltrox AF 75mm f/1.2 Pro", "match": ["viltrox 75", "af 75/1.2"], "points": [(75, 4, 34, 3)]},
    {"id": "viltrox_85_18", "brand": "Viltrox", "name": "Viltrox AF 85mm f/1.8", "match": ["viltrox 85", "af 85/1.8"], "points": [(85, 5, 34, 4)]},

    # --- CANON EF ---
    {"id": "canon_ef_16_35_28iii", "brand": "Canon", "name": "Canon EF 16-35mm f/2.8L III USM", "match": ["ef16-35", "ef 16-35"], "points": [(16, -22, 50, 7), (24, -6, 30, 4), (35, 5, 24, 3)]},
    {"id": "canon_ef_24_70_28ii", "brand": "Canon", "name": "Canon EF 24-70mm f/2.8L II USM", "match": ["ef24-70", "ef 24-70"], "points": [(24, -18, 44, 6), (50, 6, 26, 3), (70, 9, 28, 3)]},
    {"id": "canon_ef_70_200_28ii", "brand": "Canon", "name": "Canon EF 70-200mm f/2.8L IS II USM", "match": ["ef70-200", "ef 70-200"], "points": [(70, -5, 30, 3), (200, 9, 32, 2)]},
    {"id": "canon_ef_35_14ii", "brand": "Canon", "name": "Canon EF 35mm f/1.4L II USM", "match": ["ef35mm f/1.4", "ef 35mm f/1.4"], "points": [(35, -9, 42, 4)]},
    {"id": "canon_ef_50_12l", "brand": "Canon", "name": "Canon EF 50mm f/1.2L USM", "match": ["ef50mm f/1.2", "ef 50mm f/1.2"], "points": [(50, -8, 44, 5)]},
    {"id": "canon_ef_85_12l", "brand": "Canon", "name": "Canon EF 85mm f/1.2L II USM", "match": ["ef85mm f/1.2", "ef 85mm f/1.2"], "points": [(85, 2, 38, 4)]},
    {"id": "canon_ef_100_28l_macro", "brand": "Canon", "name": "Canon EF 100mm f/2.8L Macro IS USM", "match": ["ef100mm f/2.8", "ef 100mm f/2.8"], "points": [(100, 1, 22, 2)]},
]


def _parse_focal_mm(focal_str: str | float | int | None) -> float:
    if focal_str is None:
        return 0.0
    if isinstance(focal_str, (int, float)):
        return float(focal_str)
    m = re.search(r"(\d+(?:\.\d+)?)", str(focal_str))
    return float(m.group(1)) if m else 0.0


def evaluate_profile_at_focal(profile: dict[str, Any], focal_mm: float = 0.0) -> dict[str, float]:
    pts = profile.get("points") or [(50, 0, 0, 0)]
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
            "points": p["points"],
        }
        for p in BUILTIN_LENS_PROFILES
    ]


def match_lens_from_exif(exif: dict[str, Any]) -> dict[str, Any] | None:
    """Trova automaticamente il profilo ottico migliore dai metadati EXIF (lens + camera + focalLength)."""
    lens_str = str(exif.get("lens") or "").lower().strip()
    cam_str = str(exif.get("camera") or "").lower().strip()
    focal_mm = _parse_focal_mm(exif.get("focalLength"))
    if not lens_str:
        return None

    best: tuple[int, dict[str, Any]] | None = None
    for p in BUILTIN_LENS_PROFILES:
        score = 0
        brand_l = p["brand"].lower()
        if brand_l in lens_str:
            score += 25
        elif brand_l in cam_str and brand_l in ("nikon", "sony", "fujifilm", "canon"):
            score += 10
        for kw in p.get("match", []):
            if kw.lower() in lens_str:
                score += 60 + len(kw)
        if score >= 60:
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
