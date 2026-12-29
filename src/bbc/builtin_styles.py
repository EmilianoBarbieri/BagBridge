"""BagBridge 3 — styles included with the app (written by Claude, 2026-12-29, original settings, CC0 like the app).

Shown first in Color → Styles and presets as the source "BagBridge", read-only (they cannot be removed or re-imported).
Every style only sets the keys it names: exposure, white balance, crop and detail of the photo are left alone, so a
style can be tried with the hover preview and applied on top of the photo's own corrections.
"""

from __future__ import annotations

SOURCE = "builtin:bagbridge"
SOURCE_NAME = "BagBridge"


def _cb(sh=None, md=None, hi=None):
    z = {"h": 0, "s": 0, "l": 0}
    return {"shadows": {**z, **(sh or {})}, "midtones": {**z, **(md or {})}, "highlights": {**z, **(hi or {})}}


def _bw(**k):
    base = {"enabled": True, "red": 0, "yellow": 0, "green": 0, "cyan": 0, "blue": 0, "magenta": 0,
            "hiHue": 42, "hiSat": 0, "shHue": 215, "shSat": 0}
    return {"bw": {**base, **k}}


def _film(preset, intensity=100, **extra):
    return {"filmSim": {"preset": preset, "intensity": intensity}, **extra}


_S_CURVE_SOFT = [[0, 0], [0.25, 0.22], [0.5, 0.5], [0.75, 0.78], [1, 1]]
_S_CURVE = [[0, 0], [0.25, 0.2], [0.5, 0.5], [0.75, 0.81], [1, 1]]
_MATTE = [[0, 0.07], [0.25, 0.25], [0.5, 0.5], [0.8, 0.8], [1, 0.96]]
_FADE = [[0, 0.1], [0.3, 0.32], [0.7, 0.7], [1, 0.93]]

COLLECTIONS = [
    ("cbbquick01", "Correzioni rapide", [
        ("Più contrasto", {"contrast": 25, "hdrBlacks": -8}),
        ("Contrasto morbido", {"contrast": -20, "hdrHighlights": -15, "hdrShadows": 15}),
        ("Recupera luci e ombre", {"hdrHighlights": -45, "hdrShadows": 40, "hdrWhites": 8, "hdrBlacks": -6}),
        ("Più vivace", {"vibrance": 30, "saturation": 6, "clarity": 8}),
        ("Più chiarezza", {"clarity": 30, "structure": 15}),
        ("Dettaglio paesaggio", {"structure": 35, "clarity": 15, "hdrHighlights": -15}),
        ("Schiarisci le ombre", {"hdrShadows": 50, "hdrBlacks": 6}),
        ("Taglio foschia", {"contrast": 18, "clarity": 25, "hdrBlacks": -15, "vibrance": 15}),
    ]),
    ("cbbport001", "Ritratto", [
        ("Ritratto naturale", {"contrast": -6, "clarity": -8, "vibrance": 8,
                               "colorEditor": {"orange": {"h": 0, "s": -8, "l": 6}, "red": {"h": 0, "s": -5, "l": 0}}}),
        ("Pelle luminosa", {"exposure": 0.15, "hdrShadows": 20, "clarity": -15,
                            "colorEditor": {"orange": {"h": -3, "s": -10, "l": 12}}}),
        ("Ritratto morbido", {"contrast": -18, "clarity": -20, "hdrHighlights": -20, "rgbCurve": _MATTE,
                              "colorEditor": {"orange": {"h": 0, "s": -6, "l": 8}}}),
        ("Ritratto caldo", {"vibrance": 6, "colorBalance": _cb(sh={"h": 30, "s": 10}, hi={"h": 40, "s": 12}),
                            "colorEditor": {"orange": {"h": 0, "s": -4, "l": 5}}}),
        ("Ritratto drammatico", {"contrast": 30, "clarity": 20, "saturation": -20, "hdrBlacks": -10,
                                 "vignettePro": {"amount": -30, "midpoint": 40, "roundness": 0, "feather": 60, "highlights": 0}}),
        ("Studio pulito", {"contrast": 10, "hdrWhites": 10, "clarity": 5, "saturation": -5}),
    ]),
    ("cbbland001", "Paesaggio", [
        ("Paesaggio vivace", {"vibrance": 30, "contrast": 12, "structure": 20,
                              "colorEditor": {"green": {"h": 0, "s": 12, "l": 0}, "blue": {"h": 0, "s": 15, "l": -8}}}),
        ("Cielo profondo", {"hdrHighlights": -35, "colorEditor": {"blue": {"h": 0, "s": 20, "l": -18}, "cyan": {"h": 0, "s": 10, "l": -6}}}),
        ("Verdi naturali", {"colorEditor": {"green": {"h": 6, "s": -15, "l": 0}, "yellow": {"h": -6, "s": -10, "l": 0}}, "vibrance": 10}),
        ("Autunno", {"vibrance": 15, "colorBalance": _cb(md={"h": 35, "s": 12}),
                     "colorEditor": {"orange": {"h": 0, "s": 18, "l": 0}, "yellow": {"h": -10, "s": 15, "l": 0}, "green": {"h": -15, "s": -10, "l": 0}}}),
        ("Ora d'oro", {"exposure": 0.1, "colorBalance": _cb(sh={"h": 25, "s": 8}, md={"h": 40, "s": 14}, hi={"h": 45, "s": 18}),
                       "hdrHighlights": -20, "vibrance": 12}),
        ("Mattino freddo", {"colorBalance": _cb(sh={"h": 210, "s": 12}, hi={"h": 200, "s": 6}), "contrast": -5, "saturation": -10}),
        ("Notte urbana", {"contrast": 15, "hdrShadows": 15, "clarity": 15,
                          "splitToning": {"shHue": 215, "shSat": 18, "hiHue": 35, "hiSat": 14, "balance": 0}}),
        ("Mare e spiaggia", {"exposure": 0.1, "vibrance": 20, "colorEditor": {"cyan": {"h": 0, "s": 15, "l": 6}, "blue": {"h": -5, "s": 10, "l": 4}}}),
    ]),
    ("cbbbw00001", "Bianco e nero", [
        ("B/N neutro", _bw()),
        ("B/N contrastato", {**_bw(red=10, yellow=10, blue=-20), "contrast": 30, "clarity": 15}),
        ("B/N filtro rosso", {**_bw(red=40, yellow=25, green=-20, cyan=-30, blue=-45), "contrast": 15}),
        ("B/N filtro verde", _bw(red=-15, yellow=15, green=35, cyan=10, blue=-10)),
        ("B/N morbido", {**_bw(), "contrast": -15, "rgbCurve": _MATTE}),
        ("B/N seppia", _bw(red=10, yellow=10, hiHue=38, hiSat=35, shHue=30, shSat=25)),
        ("B/N selenio", {**_bw(shHue=285, shSat=25, hiHue=40, hiSat=8), "contrast": 10}),
        ("B/N cianotipia", _bw(blue=10, shHue=210, shSat=50, hiHue=200, hiSat=30)),
        ("B/N reportage", {**_film("mono_reportage400"), "grain": {"impact": 30, "granularity": 40, "seed": 1}, "clarity": 15}),
    ]),
    ("cbbfilm001", "Pellicola", [
        ("Negativo ritratto", _film("portrait400", 90, rgbCurve=_S_CURVE_SOFT)),
        ("Negativo caldo", _film("gold200", 90, grain={"impact": 15, "granularity": 35, "seed": 1})),
        ("Negativo quotidiano", _film("everyday400", 90, grain={"impact": 20, "granularity": 35, "seed": 1})),
        ("Diapositiva vivace", _film("slide_vivid100", 85, rgbCurve=_S_CURVE)),
        ("Diapositiva classica", _film("slide_classic64", 90)),
        ("Pellicola sbiadita", {**_film("color200", 80), "rgbCurve": _FADE, "saturation": -10,
                                "grain": {"impact": 25, "granularity": 45, "seed": 1}}),
        ("Istantanea", {**_film("instant_integral", 90), "vignettePro": {"amount": -20, "midpoint": 45, "roundness": 20, "feather": 70, "highlights": 0}}),
        ("Lomo", _film("lomo400", 90, vignettePro={"amount": -40, "midpoint": 35, "roundness": 30, "feather": 55, "highlights": 0})),
    ]),
    ("cbbcine001", "Cinema e creativi", [
        ("Verde acqua e arancio", {"splitToning": {"shHue": 190, "shSat": 25, "hiHue": 32, "hiSat": 22, "balance": 0},
                                   "contrast": 12, "colorEditor": {"orange": {"h": 0, "s": 8, "l": 0}, "blue": {"h": -10, "s": 0, "l": 0}}}),
        ("Cinema notte", _film("cine_night800", 85, contrast=10)),
        ("Cinema tungsteno", _film("cine_tungsten500", 85)),
        ("Cinema giorno", _film("cine_day250", 85, rgbCurve=_S_CURVE_SOFT)),
        ("Opaco", {"rgbCurve": _MATTE, "contrast": -10, "saturation": -12}),
        ("Vintage", {"rgbCurve": _FADE, "saturation": -20, "colorBalance": _cb(sh={"h": 200, "s": 10}, hi={"h": 45, "s": 15}),
                     "grain": {"impact": 20, "granularity": 40, "seed": 1}}),
        ("Desaturato freddo", {"saturation": -35, "contrast": 15, "colorBalance": _cb(sh={"h": 215, "s": 12}, md={"h": 210, "s": 5})}),
        ("Bleach bypass", {"saturation": -45, "contrast": 35, "clarity": 20, "hdrBlacks": -10}),
        ("Cross processing", {"rCurve": [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]], "gCurve": [[0, 0.02], [0.5, 0.52], [1, 1]],
                              "bCurve": [[0, 0.12], [0.5, 0.45], [1, 0.88]], "contrast": 10, "saturation": 10}),
    ]),
]

_BY_ID = {cid: (name, styles) for cid, name, styles in COLLECTIONS}


def _style_id(i: int) -> str:
    return f"s{i:03d}"


def listing() -> dict:
    """The source entry for /api/styles."""
    return {"name": SOURCE_NAME, "path": SOURCE, "builtin": True, "collections": [
        {"id": cid, "name": name, "rel": name, "styles": [{"id": _style_id(i), "name": sn, "kind": "bagbridge", "n": 0}
                                                               for i, (sn, _st) in enumerate(styles)]}
        for cid, name, styles in COLLECTIONS]}


def get(cid: str, sid: str) -> dict | None:
    c = _BY_ID.get(cid)
    if not c:
        return None
    for i, (sn, st) in enumerate(c[1]):
        if _style_id(i) == sid:
            return {"id": sid, "name": sn, "kind": "bagbridge", "settings": st, "notes": []}
    return None


def is_builtin(cid: str) -> bool:
    return cid in _BY_ID
