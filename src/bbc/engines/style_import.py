"""BagBridge 3 — import of Capture One styles and Lightroom / Camera Raw presets (phase 9; written by Claude).

Reads the user's own files and converts them into BagBridge settings (2.x key names):
  * Capture One  .costyle (XML <SL><E K= V=/>), .costylepack (zip of styles + ICC profiles);
    an ICC profile named by a style (film looks) is baked into a 33³ .cube LUT with LittleCMS (Pillow ImageCms).
  * Lightroom / Camera Raw  .xmp presets (crs: attributes) and .lrtemplate (Lua table) presets,
    with linear / radial local corrections turned into BagBridge layers.
  * .cube LUTs (one style per LUT).
  * .zip archives holding any of the above.

The engines differ, so a conversion is an approximation: each style keeps `notes` listing what was approximated or
left out (sharpening, noise reduction, lens and geometry are never imported: they belong to the camera and the photo).
Only open formats are parsed; nothing is executed (the Lua presets are read by a small data-only parser).
"""

from __future__ import annotations

import hashlib
import io
import math
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath

MAX_FILE = 16 * 1024 * 1024
STYLE_EXT = {".costyle", ".xmp", ".lrtemplate", ".cube", ".dcp"}
ARCHIVE_EXT = {".costylepack", ".zip"}
LUT_N = 33

CE_BANDS = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta"]
LR_BANDS = ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"]
CE_HUES = [0.48, 0.98, 1.92, 2.48, 3.40, 4.60, 5.25, 5.75]          # OKLCh hue of the BagBridge bands (radians)
CE_H_PER_UNIT = 0.5 / 100                                             # colour editor: hue 100 → 0.5 rad

# Lightroom → BagBridge factors measured against Camera Raw (Photoshop 2026) renderings of the same RAW files
# (D810, 5DS R, X-H2, A7R II; one setting at a time, difference to each program's own default, 24×16 grid;
# _dev/REVIEW_LOG.md "taratura su Camera Raw").
LR_CAL = {"contrastPos": 1.0, "contrastNeg": 0.8, "blacks": 0.8, "saturation": 1.2, "vibrance": 0.8,
          "curve": 0.8, "shadowsCurve": 0.05, "whitesCurve": 0.18, "param": (1.0, 3.0, 4.0, 3.0),
          "splitSh": 0.75, "splitHi": 1.25, "splitHiHue": -15.0, "gradeMid": 1.2, "vigAmount": 2.0, "vigMid": 0.5}


def clamp(v, a, b):
    return a if v < a else b if v > b else v


def num(v, d=0.0):
    try:
        return float(str(v).strip().lstrip("+"))
    except (TypeError, ValueError):
        return d


def r2(v, k=2):
    return round(float(v), k)


# ------------------------------------------------------------------ curves
def monotone(points):
    """Monotone cubic (Fritsch–Carlson) through points → f(x); identical to the UI curve."""
    p = sorted((clamp(x, 0, 1), clamp(y, 0, 1)) for x, y in points)
    q = []
    for pt in p:
        if not q or pt[0] - q[-1][0] > 1e-4:
            q.append(pt)
    if len(q) < 2:
        q = [(0.0, 0.0), (1.0, 1.0)]
    xs, ys = [a for a, _ in q], [b for _, b in q]
    n = len(q)
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [0.0] * n
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        m[i] = 0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2
    for i in range(n - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
            continue
        a, b = m[i] / d[i], m[i + 1] / d[i]
        h = a * a + b * b
        if h > 9:
            t = 3 / math.sqrt(h)
            m[i], m[i + 1] = t * a * d[i], t * b * d[i]

    def f(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-1]
        i = 0
        while i < n - 2 and x > xs[i + 1]:
            i += 1
        h = xs[i + 1] - xs[i]
        t = (x - xs[i]) / h
        t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1])
    return f


def is_identity(f, tol=1.5 / 255):
    return all(abs(f(i / 16) - i / 16) < tol for i in range(17))


def sample(f, n=17):
    """f → control points (enough for the monotone cubic to follow it closely)."""
    return [[r2(i / (n - 1), 4), r2(clamp(f(i / (n - 1)), 0, 1), 4)] for i in range(n)]


def curve_or_none(f):
    return None if is_identity(f) else sample(f)


def points_curve(pts):
    """Points as given (0..1) → control points list (kept as is when few), or None for identity."""
    pts = [(clamp(x, 0, 1), clamp(y, 0, 1)) for x, y in pts]
    if len(pts) < 2:
        return None
    f = monotone(pts)
    if is_identity(f):
        return None
    if len(pts) <= 16:
        return [[r2(x, 4), r2(y, 4)] for x, y in sorted(pts)]
    return sample(f)


# ------------------------------------------------------------------ colour helpers
def oklch_hue(r, g, b):
    """Encoded sRGB 0..1 → OKLCh hue (radians, 0..2π) and chroma."""
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (r, g, b)]
    R, G, B = lin
    l_ = (0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B) ** (1 / 3)
    m_ = (0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B) ** (1 / 3)
    s_ = (0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B) ** (1 / 3)
    a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    h = math.atan2(bb, a)
    return (h + 2 * math.pi) % (2 * math.pi), math.hypot(a, bb)


def nearest_band(h):
    best, bd = 0, 9.0
    for i, c in enumerate(CE_HUES):
        d = abs((h - c + math.pi) % (2 * math.pi) - math.pi)
        if d < bd:
            best, bd = i, d
    return CE_BANDS[best]


def tint_to_wheel(d):
    """Zero-mean log2 RGB tint (EV) → BagBridge colour-balance wheel {h, s} (inverse of engine wheelTint)."""
    r, g, b = d
    x = (r - (g + b) / 2) / 1.5
    y = (g - b) / math.sqrt(3)
    amp = math.hypot(x, y)
    if amp < 1e-5:
        return 0.0, 0.0
    h = math.degrees(math.atan2(y, x)) % 360
    return h, clamp(amp / 0.5 * 100, 0, 100)


def wheel_vec(h, s):
    """Wheel {h°, s 0..100} → RGB tint vector (as the engine)."""
    a = math.radians(h)
    k = clamp(s, 0, 100) / 100 * 0.5
    return [math.cos(a) * k, math.cos(a - 2.0943951) * k, math.cos(a + 2.0943951) * k]


# ------------------------------------------------------------------ result
class Style:
    __slots__ = ("name", "group", "settings", "notes", "kind", "luts", "src", "camera")

    def __init__(self, name, kind, group=""):
        self.name, self.kind, self.group = name, kind, group
        self.settings: dict = {}
        self.notes: list[str] = []
        self.luts: list[tuple[str, str]] = []      # (lut name, cube text) to store with the style
        self.src = ""
        self.camera = ""                           # DCP: the camera the profile was made for

    def note(self, code):
        if code not in self.notes:
            self.notes.append(code)

    def to_json(self):
        d = {"name": self.name, "kind": self.kind, "group": self.group, "settings": self.settings,
             "notes": self.notes, "src": self.src}
        if self.camera:
            d["camera"] = self.camera
        return d


# ------------------------------------------------------------------ Capture One
def _c1_floats(v, sep=";"):
    return [num(x) for x in str(v).split(sep) if x.strip() != ""]


def _c1_curve(v):
    pts = []
    for part in str(v).split(";"):
        xy = part.split(",")
        if len(xy) >= 2:
            pts.append((num(xy[0]), num(xy[1])))
    return pts


def _levels_fn(s0, h0, ts, th, mid):
    """C1 levels (input black/white, output black/white, midtone shift) → f(x)."""
    span = max(1e-4, h0 - s0)
    m = clamp(0.5 + mid, 0.05, 0.95)
    g = math.log(0.5) / math.log(m)

    def f(x):
        t = clamp((x - s0) / span, 0, 1) ** g
        return ts + (th - ts) * t
    return f


def _compose(f, g):
    return lambda x: f(g(x))


def _kv(el):
    out = {}
    for e in el.iter("E"):
        k = e.get("K")
        if k:
            out[k] = e.get("V", "")
    return out


def convert_costyle(text: str, icc_loader=None, name_hint="") -> Style:
    """A style is <SL> (global) optionally followed by <LDS> (layers, each <LA> adjustments + <MD> mask)."""
    body = re.sub(r"^\s*<\?xml[^>]*\?>", "", text.strip())
    root = ET.fromstring(f"<ROOT>{body}</ROOT>")
    sl = root.find("SL")
    kv = _kv(sl if sl is not None else root)
    name = kv.get("Name") or name_hint or "Style"
    st = Style(name, "c1")
    _c1_settings(kv, st, icc_loader)
    # layers: filled layers (C1 MaskType 1) are folded into the global settings, weighted by their opacity
    for ld in root.iter("LD"):
        la, md = ld.find("LA"), ld.find("MD")
        if la is None:
            continue
        lkv = _kv(la)
        if str(lkv.get("Enabled", "1")) == "0":
            continue
        mk = _kv(md) if md is not None else {}
        if str(mk.get("MaskType", "1")) != "1":
            st.note("localOther")
            continue
        op = clamp(num(lkv.get("Opacity"), 100) / 100 * num(mk.get("Density"), 1), 0, 1)
        tmp = Style("", "c1")
        _c1_settings(lkv, tmp, icc_loader)
        _fold(st, tmp, op)
    return st


SCALARS = ("exposure", "contrast", "brightness", "saturation", "vibrance", "hdrHighlights", "hdrShadows", "hdrWhites",
           "hdrBlacks", "clarity", "structure")


def _fold(st: Style, layer: Style, op: float):
    """Merges a full-coverage layer into the style with opacity op."""
    s, L = st.settings, layer.settings
    for k in SCALARS:
        if k in L:
            lim = 5 if k == "exposure" else 100
            s[k] = r2(clamp(num(s.get(k)) + op * num(L[k]), -lim, lim), 2)
    for k in ("rgbCurve", "rCurve", "gCurve", "bCurve", "lumaCurve"):
        if k in L and L[k]:
            base = monotone(s[k]) if s.get(k) else (lambda x: x)
            lf = monotone(L[k])
            f = (lambda x, base=base, lf=lf: (lambda y: y + op * (lf(y) - y))(base(x)))
            s[k] = curve_or_none(f) or [[0, 0], [1, 1]]
            for o in ("rgbCurve", "rCurve", "gCurve", "bCurve"):
                if k != "lumaCurve":
                    s.setdefault(o, [[0, 0], [1, 1]])
    if L.get("colorEditor"):
        ce = s.setdefault("colorEditor", {})
        for band, v in L["colorEditor"].items():
            b = ce.setdefault(band, {"h": 0.0, "s": 0.0, "l": 0.0})
            for c in ("h", "s", "l"):
                b[c] = r2(clamp(num(b.get(c)) + op * num(v.get(c)), -100, 100), 1)
    if L.get("colorBalance"):
        cb = s.setdefault("colorBalance", {})
        for z, v in L["colorBalance"].items():
            a = cb.get(z) or {"h": 0, "s": 0, "l": 0}
            vec = [x + op * y for x, y in zip(wheel_vec(num(a.get("h")), num(a.get("s"))), wheel_vec(num(v.get("h")), num(v.get("s"))))]
            m = sum(vec) / 3
            h, sat = tint_to_wheel([x - m for x in vec])
            cb[z] = {"h": r2(h, 1), "s": r2(sat, 1), "l": r2(clamp(num(a.get("l")) + op * num(v.get("l")), -100, 100), 1)}
    for k, v in L.items():
        if k not in s:
            s[k] = v
    st.luts += layer.luts
    for n in layer.notes:
        st.note(n)


def _c1_settings(kv: dict, st: Style, icc_loader=None):
    name = st.name
    s = st.settings
    if "Exposure" in kv:
        s["exposure"] = r2(clamp(num(kv["Exposure"]), -5, 5))
    if "Contrast" in kv:
        s["contrast"] = r2(clamp(num(kv["Contrast"]) * 1.5, -100, 100), 1)
    if "Brightness" in kv:
        s["brightness"] = r2(clamp(num(kv["Brightness"]) * 1.2, -100, 100), 1)
    if "Saturation" in kv:
        s["saturation"] = r2(clamp(num(kv["Saturation"]), -100, 100), 1)
    hr = kv.get("HighlightRecovery", kv.get("HighlightRecoveryEx"))
    if hr is not None:
        s["hdrHighlights"] = r2(-clamp(num(hr), 0, 100), 1)
    if "WhiteRecovery" in kv:
        s["hdrWhites"] = r2(clamp(-num(kv["WhiteRecovery"]), -100, 100), 1)
    if "BlackRecovery" in kv:
        s["hdrBlacks"] = r2(clamp(num(kv["BlackRecovery"]), -100, 100), 1)
    if "ShadowRecovery" in kv:
        s["hdrShadows"] = r2(clamp(num(kv["ShadowRecovery"]), 0, 100), 1)
    if "Clarity" in kv:
        s["clarity"] = r2(clamp(num(kv["Clarity"]) * 0.8, -100, 100), 1)
    if "ClarityStructure" in kv:
        s["structure"] = r2(clamp(num(kv["ClarityStructure"]) * 0.8, -100, 100), 1)
    dh = num(kv.get("DehazeAmount"))
    if dh:
        _dehaze(s, dh)
        st.note("dehaze")
    # levels + curves (C1: levels, then the curves)
    lv = {}
    for key in ("Shadow", "Highlight", "TargetShadow", "TargetHighlight", "Midtone"):
        if key in kv:
            vals = _c1_floats(kv[key])
            if len(vals) >= 4:
                lv[key] = vals
    def lev(ch):
        if not lv:
            return None
        g = lambda k, d: lv[k][ch] if k in lv else d
        f = _levels_fn(g("Shadow", 0), g("Highlight", 1), g("TargetShadow", 0), g("TargetHighlight", 1), g("Midtone", 0))
        return None if is_identity(f, 0.5 / 255) else f
    ident = lambda x: x
    curves = {}
    for key, out, ch in (("GradationCurve", "rgbCurve", 3), ("GradationCurveRed", "rCurve", 0),
                         ("GradationCurveGreen", "gCurve", 1), ("GradationCurveBlue", "bCurve", 2)):
        c = monotone(_c1_curve(kv[key])) if key in kv and len(_c1_curve(kv[key])) >= 2 else ident
        L = lev(ch)
        f = _compose(c, L) if L else c
        if key in kv or L:
            curves[out] = curve_or_none(f)
    if "GradationCurveY" in kv:
        curves["lumaCurve"] = points_curve(_c1_curve(kv["GradationCurveY"]))
    for k, v in curves.items():
        s[k] = v if v else [[0, 0], [1, 1]]
    fc = kv.get("FilmCurve", "")
    if fc:
        low = fc.lower()
        if "linear" in low:
            s["contrast"] = r2(clamp(num(s.get("contrast")) - 30, -100, 100), 1)
        elif "high contrast" in low:
            s["contrast"] = r2(clamp(num(s.get("contrast")) + 15, -100, 100), 1)
        elif "extra shadow" in low:
            s["hdrShadows"] = r2(clamp(num(s.get("hdrShadows")) + 15, -100, 100), 1)
        if "standard" not in low:
            st.note("filmCurve")
    # colour balance: multipliers per zone (+ master)
    def lg(key):
        v = _c1_floats(kv[key]) if key in kv else []
        if len(v) < 3:
            return None
        L = [math.log2(max(1e-4, x)) for x in v[:3]]
        mean = sum(L) / 3
        return [x - mean for x in L], mean
    master = lg("ColorBalance")
    cb = {}
    for key, zone in (("ColorBalanceShadow", "shadows"), ("ColorBalanceMidtone", "midtones"),
                      ("ColorBalanceHighlight", "highlights")):
        z = lg(key)
        d = [0.0, 0.0, 0.0]
        mean = 0.0
        if z:
            d, mean = z
        if master:
            d = [a + b for a, b in zip(d, master[0])]
            mean += master[1]
        h, sat = tint_to_wheel(d)
        lgt = clamp(mean / 0.6 * 100, -100, 100)
        if sat > 0.5 or abs(lgt) > 0.5:
            cb[zone] = {"h": r2(h, 1), "s": r2(sat, 1), "l": r2(lgt, 1)}
    if cb:
        s["colorBalance"] = cb
    # colour editor (advanced): entries of 18 numbers, [3..5] = hue°, saturation, lightness, [6..8] = centre RGB 0..255
    if kv.get("ColorCorrections"):
        ce: dict = {}
        for entry in kv["ColorCorrections"].split(";"):
            f = [num(x) for x in entry.split(",")]
            if len(f) < 9 or not f[0]:
                continue
            dh_, ds_, dl_ = f[3], f[4], f[5]
            if not (dh_ or ds_ or dl_):
                continue
            hue, chroma = oklch_hue(clamp(f[6] / 255, 0, 1), clamp(f[7] / 255, 0, 1), clamp(f[8] / 255, 0, 1))
            if chroma < 0.02:
                continue
            band = nearest_band(hue)
            b = ce.setdefault(band, {"h": 0.0, "s": 0.0, "l": 0.0})
            b["h"] = r2(clamp(b["h"] + math.radians(dh_) / CE_H_PER_UNIT, -100, 100), 1)
            b["s"] = r2(clamp(b["s"] + ds_, -100, 100), 1)
            b["l"] = r2(clamp(b["l"] + dl_, -100, 100), 1)
        if ce:
            s["colorEditor"] = ce
            st.note("colorEditor")
    # black & white
    if num(kv.get("BwEnabled")):
        bw = {"enabled": True}
        for k, out in (("BwRed", "red"), ("BwYellow", "yellow"), ("BwGreen", "green"), ("BwCyan", "cyan"),
                       ("BwBlue", "blue"), ("BwMagenta", "magenta")):
            if k in kv:
                bw[out] = r2(clamp(num(kv[k]), -100, 100), 1)
        if "BwDarkHue" in kv:
            bw["shHue"], bw["shSat"] = r2(num(kv["BwDarkHue"]) % 360, 1), r2(clamp(num(kv.get("BwDarkSaturation")), 0, 100), 1)
        if "BwLightHue" in kv:
            bw["hiHue"], bw["hiSat"] = r2(num(kv["BwLightHue"]) % 360, 1), r2(clamp(num(kv.get("BwLightSaturation")), 0, 100), 1)
        s["bw"] = bw
    elif "BwEnabled" in kv:
        s["bw"] = {"enabled": False}
    # grain, vignette
    if num(kv.get("FilmGrainAmount")):
        s["grain"] = {"impact": r2(clamp(num(kv["FilmGrainAmount"]), 0, 100), 1),
                      "granularity": r2(clamp(num(kv.get("FilmGrainGranularity"), 35), 0, 100), 1), "seed": 1}
    if kv.get("Vignetting"):
        parts = str(kv["Vignetting"]).split("|")
        amt = num(parts[0])
        if amt:
            s["vignettePro"] = {"amount": r2(clamp(amt * 50, -100, 100), 1), "midpoint": 50, "feather": 50, "roundness": 0}
    # white balance
    if "WhiteBalanceTemperature" in kv and num(kv["WhiteBalanceTemperature"]) > 1500:
        s["wbMode"] = "custom"
        s["wbKelvin"] = int(round(clamp(num(kv["WhiteBalanceTemperature"]), 2000, 50000)))
        s["wbTintC"] = r2(clamp(num(kv.get("WhiteBalanceTint")), -100, 100), 1)
    # film look carried by an ICC profile
    if kv.get("ICCProfile"):
        cube = icc_loader(kv["ICCProfile"]) if icc_loader else None
        if cube:
            st.luts.append((name, cube))
            s["lut"] = {"name": "", "intensity": 100}     # name filled in when the LUT is stored
        else:
            st.note("iccMissing")
    for k in ("UsmAmount", "NrAmount", "CnrAmount"):
        if k in kv and num(kv[k]):
            st.note("detail")
            break
    return st


def _dehaze(s, v):
    """No dehaze in BagBridge: approximated with contrast, black point and saturation."""
    v = clamp(v, -100, 100)
    s["contrast"] = r2(clamp(num(s.get("contrast")) + 0.35 * v, -100, 100), 1)
    s["hdrBlacks"] = r2(clamp(num(s.get("hdrBlacks")) - 0.25 * v, -100, 100), 1)
    s["saturation"] = r2(clamp(num(s.get("saturation")) + 0.12 * v, -100, 100), 1)


# ------------------------------------------------------------------ ICC → cube
def icc_to_cube(data: bytes, n=LUT_N) -> str | None:
    """Bake an ICC look (input profile RGB → PCS) as sRGB → sRGB 3D LUT (.cube text)."""
    try:
        from PIL import Image, ImageCms
        import numpy as np
    except Exception:          # pragma: no cover
        return None
    try:
        prof = ImageCms.ImageCmsProfile(io.BytesIO(data))
        if prof.profile.xcolor_space.strip() != "RGB":
            return None
        srgb = ImageCms.createProfile("sRGB")
        tr = ImageCms.buildTransform(prof, srgb, "RGB", "RGB", renderingIntent=0)
    except Exception:
        return None
    g = np.linspace(0, 255, n)
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")      # .cube order: red fastest
    grid = np.stack([r, gg, b], -1).reshape(1, -1, 3)
    img = Image.fromarray(np.round(grid).astype(np.uint8), "RGB")
    out = np.asarray(ImageCms.applyTransform(img, tr), dtype=np.float64).reshape(-1, 3) / 255.0
    lines = [f"TITLE \"BagBridge ICC look\"", f"LUT_3D_SIZE {n}"]
    lines += [f"{a:.5f} {c:.5f} {d:.5f}" for a, c, d in out]
    return "\n".join(lines) + "\n"


# ------------------------------------------------------------------ Lightroom: XMP
RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
CRS = "http://ns.adobe.com/camera-raw-settings/1.0/"


def _local(tag):
    return tag.split("}", 1)[1] if "}" in tag else tag


def _rdf_value(el):
    """rdf element → python value (Seq/Bag → list, Alt → first, li/Description with attributes → dict)."""
    for c in el:
        t = _local(c.tag)
        if t in ("Seq", "Bag"):
            return [_li(li) for li in c if _local(li.tag) == "li"]
        if t == "Alt":
            lis = [li for li in c if _local(li.tag) == "li"]
            return (lis[0].text or "") if lis else ""
        if t == "Description":
            return _desc(c)
    if el.attrib and any(k.startswith("{" + CRS) for k in el.attrib):
        return _desc(el)
    return (el.text or "").strip()


def _li(li):
    attrs = {_local(k): v for k, v in li.attrib.items() if k.startswith("{" + CRS)}
    kids = [c for c in li]
    if attrs or (kids and any(_local(c.tag) != "Description" for c in kids) and li.get(f"{{{RDF}}}parseType") == "Resource"):
        d = attrs
        for c in kids:
            d[_local(c.tag)] = _rdf_value(c)
        return d
    if kids and _local(kids[0].tag) == "Description":
        return _desc(kids[0])
    return (li.text or "").strip()


def _desc(d):
    out = {_local(k): v for k, v in d.attrib.items() if k.startswith("{" + CRS)}
    for c in d:
        if c.tag.startswith("{" + CRS):
            out[_local(c.tag)] = _rdf_value(c)
    return out


def parse_xmp(text: str) -> dict | None:
    root = ET.fromstring(text)
    merged: dict = {}
    sidecar = False
    for d in root.iter(f"{{{RDF}}}Description"):
        if any(k.startswith("{http://ns.adobe.com/tiff/1.0/}") or k.startswith("{http://ns.adobe.com/exif/1.0/}")
               for k in d.attrib):
            sidecar = True
        if any(k.startswith("{" + CRS) for k in d.attrib) or any(c.tag.startswith("{" + CRS) for c in d):
            merged.update(_desc(d))
    if not merged or sidecar or "RawFileName" in merged:
        return None
    return merged


# ------------------------------------------------------------------ Lightroom: lrtemplate (Lua data)
_TOK = re.compile(r"""\s+|--\[\[.*?\]\]|--[^\n]*|\[\[(?P<long>.*?)\]\]|"(?P<dq>(?:\\.|[^"\\])*)"|'(?P<sq>(?:\\.|[^'\\])*)'|"""
                  r"""(?P<num>-?(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?))|"""
                  r"""(?P<id>[A-Za-z_][A-Za-z0-9_]*)|(?P<p>[{}=,;\[\]])""", re.S)


def _lua_tokens(text):
    pos, n = 0, len(text)
    while pos < n:
        m = _TOK.match(text, pos)
        if not m:
            raise ValueError(f"lua: unexpected {text[pos:pos + 20]!r}")
        pos = m.end()
        if m.group("long") is not None:
            yield ("s", m.group("long"))
        elif m.group("dq") is not None or m.group("sq") is not None:
            raw = m.group("dq") if m.group("dq") is not None else m.group("sq")
            yield ("s", re.sub(r"\\(.)", lambda q: {"n": "\n", "t": "\t"}.get(q.group(1), q.group(1)), raw))
        elif m.group("num") is not None:
            t = m.group("num")
            yield ("n", float(int(t, 16)) if t.lower().startswith(("0x", "-0x")) else float(t))
        elif m.group("id") is not None:
            yield ("i", m.group("id"))
        elif m.group("p") is not None:
            yield ("p", m.group("p"))


def parse_lua(text: str):
    toks = list(_lua_tokens(text))
    i = 0

    def peek(k=0):
        return toks[i + k] if i + k < len(toks) else (None, None)

    def value():
        nonlocal i
        t, v = peek()
        if t == "p" and v == "{":
            return table()
        i += 1
        if t in ("s", "n"):
            return v
        if t == "i":
            return {"true": True, "false": False, "nil": None}.get(v, v)
        raise ValueError("lua: bad value")

    def table():
        nonlocal i
        i += 1                     # {
        d, arr = {}, []
        while True:
            t, v = peek()
            if t is None:
                raise ValueError("lua: unterminated table")
            if t == "p" and v == "}":
                i += 1
                break
            if t == "i" and peek(1) == ("p", "="):
                i += 2
                d[v] = value()
            elif t == "p" and v == "[":
                i += 1
                k = value()
                i += 2             # ] =
                d[str(k)] = value()
            else:
                arr.append(value())
            if peek() in (("p", ","), ("p", ";")):
                i += 1
        if arr and not d:
            return arr
        if arr:
            d["_"] = arr
        return d

    # s = { ... }
    while i < len(toks) and peek() != ("p", "{"):
        i += 1
    if i >= len(toks):
        raise ValueError("lua: no table")
    return table()


def lrtemplate_settings(text: str):
    t = parse_lua(text)
    if not isinstance(t, dict):
        return None, ""
    title = t.get("title") or t.get("internalName") or ""
    v = t.get("value") or {}
    s = v.get("settings") if isinstance(v, dict) else None
    if not isinstance(s, dict):
        return None, title
    if isinstance(title, str) and title.startswith("$$$/"):
        title = title.split("=", 1)[-1]
    return s, str(title)


# ------------------------------------------------------------------ Lightroom: settings → BagBridge
def _lr_curve(v):
    """XMP ["x, y", ...] or lrtemplate flat [x, y, x, y ...] (0..255) → points 0..1."""
    pts = []
    if isinstance(v, list) and v and isinstance(v[0], str):
        for s in v:
            xy = s.split(",")
            if len(xy) == 2:
                pts.append((num(xy[0]) / 255, num(xy[1]) / 255))
    elif isinstance(v, list):
        flat = [num(x) for x in v]
        pts = [(flat[k] / 255, flat[k + 1] / 255) for k in range(0, len(flat) - 1, 2)]
    return pts


def _parametric(d):
    """Lightroom parametric curve (shadows/darks/lights/highlights with splits) → f(x)."""
    a = [num(d.get(k)) / 100 for k in ("ParametricShadows", "ParametricDarks", "ParametricLights", "ParametricHighlights")]
    if not any(a):
        return None
    s1 = clamp(num(d.get("ParametricShadowSplit"), 25) / 100, 0.05, 0.9)
    s2 = clamp(num(d.get("ParametricMidtoneSplit"), 50) / 100, s1 + 0.02, 0.95)
    s3 = clamp(num(d.get("ParametricHighlightSplit"), 75) / 100, s2 + 0.02, 0.98)
    zones = [(0.0, s1 * 1.6), (s1 * 0.4, s2), (s2, s3 + (1 - s3) * 0.6), (s3 - (s3 - s2) * 0.4, 1.0)]

    def bump(x, lo, hi):
        if x <= lo or x >= hi:
            return 0.0
        t = (x - lo) / (hi - lo)
        return math.sin(math.pi * t) ** 2

    def f(x):
        y = x
        for k, (lo, hi) in enumerate(zones):
            y += a[k] * 0.22 * LR_CAL["param"][k] * (hi - lo) * bump(x, lo, hi)
        return clamp(y, 0, 1)
    return f


LOCAL_KEYS = {
    "LocalExposure2012": ("exposure", 4.0), "LocalContrast2012": ("contrast", 100.0),
    "LocalHighlights2012": ("hdrHighlights", 100.0), "LocalShadows2012": ("hdrShadows", 100.0),
    "LocalClarity2012": ("clarity", 100.0), "LocalSaturation": ("saturation", 100.0),
    "LocalTemperature": ("wbTemp", 100.0), "LocalTint": ("wbTint", 100.0),
    "LocalTexture": ("structure", 50.0), "LocalBrightness": ("brightness", 100.0),
}


def _local_layers(d, st):
    """Linear / radial local corrections → BagBridge layers (at most 8). Brush and AI masks are noted, not imported."""
    layers = []
    corrs = []
    for key in ("GradientBasedCorrections", "CircularGradientBasedCorrections", "MaskGroupBasedCorrections",
                "PaintBasedCorrections"):
        v = d.get(key)
        if isinstance(v, list):
            corrs += [c for c in v if isinstance(c, dict)]
    for c in corrs:
        if str(c.get("CorrectionActive", "true")).lower() == "false":
            continue
        sets = {}
        for k, (out, scale) in LOCAL_KEYS.items():
            x = num(c.get(k))
            if k == "LocalExposure2012" and not x:
                x = num(c.get("LocalExposure"))
            if x:
                sets[out] = r2(clamp(x * scale, -5, 5) if out == "exposure" else clamp(x * scale, -100, 100), 2)
        dz = num(c.get("LocalDehaze"))
        if dz:
            sets["contrast"] = r2(clamp(num(sets.get("contrast")) + dz * 35, -100, 100), 1)
            st.note("dehaze")
        masks = c.get("CorrectionMasks") or []
        if not isinstance(masks, list):
            masks = []
        grads, inverted, other = [], False, False
        for m in masks:
            if not isinstance(m, dict):
                continue
            what = str(m.get("What", ""))
            if str(m.get("MaskActive", "true")).lower() == "false":
                continue
            if what == "Mask/Gradient":
                zx, zy, fx, fy = (num(m.get(k)) for k in ("ZeroX", "ZeroY", "FullX", "FullY"))
                if math.hypot(zx - fx, zy - fy) > 1e-3:
                    grads.append({"type": "linear", "x0": r2(fx, 4), "y0": r2(fy, 4), "x1": r2(zx, 4), "y1": r2(zy, 4)})
            elif what == "Mask/CircularGradient":
                t, l, b, rr = (num(m.get(k)) for k in ("Top", "Left", "Bottom", "Right"))
                if abs(rr - l) > 1e-3 and abs(b - t) > 1e-3:
                    grads.append({"type": "radial", "cx": r2((l + rr) / 2, 4), "cy": r2((t + b) / 2, 4),
                                  "rx": r2(abs(rr - l) / 2, 4), "ry": r2(abs(b - t) / 2, 4),
                                  "angle": r2(math.radians(num(m.get("Angle"))), 4),
                                  "feather": r2(clamp(num(m.get("Feather"), 50) / 100, 0.01, 1), 3)})
                    if str(m.get("Flipped", "false")).lower() == "false" and "MaskGroupBasedCorrections" not in d:
                        inverted = True        # classic radial filter: the effect is outside the ellipse
            elif what:
                other = True
            if str(m.get("MaskInverted", "false")).lower() == "true":
                inverted = not inverted
        if other:
            st.note("localOther")
        if not grads or not sets:
            continue
        layer = {"name": str(c.get("CorrectionName") or f"Livello {len(layers) + 1}"), "kind": "adjust",
                 "visible": True, "opacity": r2(clamp(num(c.get("CorrectionAmount"), 1), 0, 1) * 100, 1),
                 "inverted": inverted, "fill": False, "raster": False, "maskFile": "", "gradients": grads,
                 "settings": sets}
        rm = c.get("CorrectionRangeMask")
        if isinstance(rm, dict) and int(num(rm.get("Type"))) == 2:
            layer["lumaRange"] = {"enabled": True, "min": r2(num(rm.get("LumMin")) * 100, 1),
                                  "max": r2(num(rm.get("LumMax"), 1) * 100, 1),
                                  "feather": r2(clamp(num(rm.get("LumFeather"), 0.5) * 36, 0, 50), 1)}
        layers.append(layer)
        if len(layers) >= 8:
            break
    return layers


def convert_lr(d: dict, name: str, group="") -> Style:
    st = Style(name, "lr", group)
    s = st.settings
    has = lambda k: k in d and str(d[k]).strip() != ""
    pv2012 = any(has(k) for k in ("Exposure2012", "Contrast2012", "Highlights2012", "Shadows2012", "Whites2012",
                                  "Blacks2012", "Clarity2012"))
    tone_bumps = []                    # (amount, window) added to the master curve (shadows / whites, see LR_CAL)
    if pv2012:
        for k, out, sc, lim in (("Exposure2012", "exposure", 1, 5), ("Highlights2012", "hdrHighlights", 1, 100),
                                ("Shadows2012", "hdrShadows", 1, 100), ("Whites2012", "hdrWhites", 1, 100),
                                ("Blacks2012", "hdrBlacks", LR_CAL["blacks"], 100), ("Clarity2012", "clarity", 1, 100)):
            if has(k):
                s[out] = r2(clamp(num(d[k]) * sc, -lim, lim))
        if has("Contrast2012"):
            c = num(d["Contrast2012"])
            s["contrast"] = r2(clamp(c * (LR_CAL["contrastPos"] if c > 0 else LR_CAL["contrastNeg"]), -100, 100))
        if num(d.get("Shadows2012")):
            tone_bumps.append((LR_CAL["shadowsCurve"] * num(d["Shadows2012"]) / 100, (0.0, 0.75)))
        if num(d.get("Whites2012")):
            # Camera Raw's whites saturate at extreme values: the extra lift is measured up to ±50 and capped there
            tone_bumps.append((LR_CAL["whitesCurve"] * clamp(num(d["Whites2012"]), -50, 50) / 100, (0.35, 1.0)))
    else:
        if has("Exposure"):
            s["exposure"] = r2(clamp(num(d["Exposure"]), -5, 5))
        if has("Contrast"):
            s["contrast"] = r2(clamp(num(d["Contrast"]) - 25, -100, 100), 1)
        if has("Brightness"):
            s["brightness"] = r2(clamp(num(d["Brightness"]) - 50, -100, 100), 1)
        if has("FillLight"):
            s["hdrShadows"] = r2(clamp(num(d["FillLight"]), 0, 100), 1)
        if has("HighlightRecovery"):
            s["hdrHighlights"] = r2(-clamp(num(d["HighlightRecovery"]), 0, 100), 1)
        if has("Shadows"):
            s["hdrBlacks"] = r2(clamp(-(num(d["Shadows"]) - 5) * 2, -100, 100), 1)
        if has("Clarity"):
            s["clarity"] = r2(clamp(num(d["Clarity"]), -100, 100), 1)
    if has("Texture"):
        s["structure"] = r2(clamp(num(d["Texture"]) * 0.6, -100, 100), 1)
    if has("Vibrance"):
        s["vibrance"] = r2(clamp(num(d["Vibrance"]) * LR_CAL["vibrance"], -100, 100), 1)
    if has("Saturation"):
        s["saturation"] = r2(clamp(num(d["Saturation"]) * LR_CAL["saturation"], -100, 100), 1)
    if num(d.get("Dehaze")):
        _dehaze(s, num(d["Dehaze"]))
        st.note("dehaze")
    # white balance
    wb = str(d.get("WhiteBalance", ""))
    T = num(d.get("Temperature"))
    if wb == "As Shot":
        s["wbMode"] = "asShot"
    elif wb == "Daylight":
        s["wbMode"] = "daylight"
    elif T > 1500:
        s["wbMode"] = "custom"
        s["wbKelvin"] = int(round(clamp(T, 2000, 50000)))
        s["wbTintC"] = r2(clamp(num(d.get("Tint")) * 0.75, -100, 100), 1)
    elif has("Temperature") and (T or num(d.get("Tint"))):
        st.note("wbRelative")
    # curves: parametric first, then the point curve
    pc = None
    for k in ("ToneCurvePV2012",):
        if isinstance(d.get(k), list) and len(_lr_curve(d[k])) >= 2:
            pc = monotone(_lr_curve(d[k]))
    if pc is None and isinstance(d.get("ToneCurve"), list) and str(d.get("ToneCurveName", "")) not in ("Medium Contrast", ""):
        pts = _lr_curve(d["ToneCurve"])
        if len(pts) >= 2:
            pc = monotone(pts)
    if pc is not None:
        k_c = LR_CAL["curve"]
        pc = (lambda f: (lambda x: x + k_c * (f(x) - x)))(pc)
    par = _parametric(d)
    master = _compose(pc, par) if pc and par else (pc or par)
    if tone_bumps:
        base = master or (lambda x: x)
        def bumped(x, base=base):
            y = x
            for a, (lo, hi) in tone_bumps:
                if lo < x < hi:
                    y += a * math.sin(math.pi * (x - lo) / (hi - lo)) ** 2
            return base(clamp(y, 0, 1))
        master = bumped
    any_curve = master is not None
    for k, out in (("ToneCurvePV2012Red", "rCurve"), ("ToneCurvePV2012Green", "gCurve"), ("ToneCurvePV2012Blue", "bCurve")):
        if isinstance(d.get(k), list) and len(_lr_curve(d[k])) >= 2:
            s[out] = points_curve(_lr_curve(d[k])) or [[0, 0], [1, 1]]
            any_curve = True
    if any_curve:
        s["rgbCurve"] = (curve_or_none(master) if master else None) or [[0, 0], [1, 1]]
        for out in ("rCurve", "gCurve", "bCurve"):
            s.setdefault(out, [[0, 0], [1, 1]])
    # HSL
    ce = {}
    for band, lr in zip(CE_BANDS, LR_BANDS):
        h, sa, l = (num(d.get(f"{k}Adjustment{lr}")) for k in ("Hue", "Saturation", "Luminance"))
        if h or sa or l:
            ce[band] = {"h": r2(clamp(h, -100, 100), 1), "s": r2(clamp(sa, -100, 100), 1), "l": r2(clamp(l, -100, 100), 1)}
    if ce:
        s["colorEditor"] = ce
    elif any(f"HueAdjustment{lr}" in d for lr in LR_BANDS):
        s["colorEditor"] = {}
    # black & white
    gray = str(d.get("ConvertToGrayscale", "")).lower() == "true" or "monochrome" in str(d.get("CameraProfile", "")).lower()
    if gray:
        g = {lr: num(d.get(f"GrayMixer{lr}")) for lr in LR_BANDS}
        bw = {"enabled": True,
              "red": r2((2 * g["Red"] + g["Orange"]) / 3, 1), "yellow": r2((2 * g["Yellow"] + g["Orange"]) / 3, 1),
              "green": r2(g["Green"], 1), "cyan": r2(g["Aqua"], 1),
              "blue": r2((2 * g["Blue"] + g["Purple"]) / 3, 1), "magenta": r2((2 * g["Magenta"] + g["Purple"]) / 3, 1)}
        if num(d.get("SplitToningShadowSaturation")):
            bw["shHue"], bw["shSat"] = r2(num(d.get("SplitToningShadowHue")), 1), r2(num(d["SplitToningShadowSaturation"]), 1)
        if num(d.get("SplitToningHighlightSaturation")):
            bw["hiHue"], bw["hiSat"] = r2(num(d.get("SplitToningHighlightHue")), 1), r2(num(d["SplitToningHighlightSaturation"]), 1)
        s["bw"] = bw
    else:
        if "ConvertToGrayscale" in d:
            s["bw"] = {"enabled": False}
        # split toning → additive split toning (as Lightroom); colour grading of midtones / global → wheels
        sh_s = num(d.get("SplitToningShadowSaturation", d.get("ColorGradeShadowSat")))
        hi_s = num(d.get("SplitToningHighlightSaturation", d.get("ColorGradeHighlightSat")))
        if sh_s or hi_s:
            s["splitToning"] = {"shHue": r2(num(d.get("SplitToningShadowHue", d.get("ColorGradeShadowHue"))) % 360, 1),
                                "shSat": r2(clamp(sh_s * LR_CAL["splitSh"], 0, 100), 1),
                                "hiHue": r2((num(d.get("SplitToningHighlightHue", d.get("ColorGradeHighlightHue"))) + LR_CAL["splitHiHue"]) % 360, 1),
                                "hiSat": r2(clamp(hi_s * LR_CAL["splitHi"], 0, 100), 1),
                                "balance": r2(clamp(num(d.get("SplitToningBalance")), -100, 100), 1)}
        elif "SplitToningShadowHue" in d:
            s["splitToning"] = {}
        glob = wheel_vec(num(d.get("ColorGradeGlobalHue")), num(d.get("ColorGradeGlobalSat")) * LR_CAL["gradeMid"])
        zones = {
            "shadows": (0, 0, num(d.get("ColorGradeShadowLum"))),
            "midtones": (num(d.get("ColorGradeMidtoneHue")), num(d.get("ColorGradeMidtoneSat")) * LR_CAL["gradeMid"] / 0.6,
                         num(d.get("ColorGradeMidtoneLum"))),
            "highlights": (0, 0, num(d.get("ColorGradeHighlightLum"))),
        }
        cb = {}
        gl = num(d.get("ColorGradeGlobalLum"))
        for z, (h, sat, lum) in zones.items():
            v = [a + b for a, b in zip(wheel_vec(h, sat * 0.6), glob)]
            mean = sum(v) / 3
            hh, ss = tint_to_wheel([x - mean for x in v])
            ll = clamp((lum + gl) * 0.5, -100, 100)
            if ss > 0.5 or abs(ll) > 0.5:
                cb[z] = {"h": r2(hh, 1), "s": r2(ss, 1), "l": r2(ll, 1)}
        if cb:
            s["colorBalance"] = cb
        elif "ColorGradeMidtoneHue" in d:
            s["colorBalance"] = {}
    # calibration is camera-profile specific
    if any(num(d.get(k)) for k in ("RedHue", "RedSaturation", "GreenHue", "GreenSaturation", "BlueHue", "BlueSaturation", "ShadowTint")):
        st.note("calibration")
    # grain, vignette
    if num(d.get("GrainAmount")):
        s["grain"] = {"impact": r2(clamp(num(d["GrainAmount"]), 0, 100), 1),
                      "granularity": r2(clamp(num(d.get("GrainSize"), 25) * 1.2, 0, 100), 1), "seed": 1}
    elif "GrainAmount" in d:
        s["grain"] = {"impact": 0}
    if num(d.get("PostCropVignetteAmount")):
        s["vignettePro"] = {"amount": r2(clamp(num(d["PostCropVignetteAmount"]) * LR_CAL["vigAmount"], -100, 100), 1),
                            "midpoint": r2(num(d.get("PostCropVignetteMidpoint"), 50) * LR_CAL["vigMid"], 1),
                            "roundness": r2(num(d.get("PostCropVignetteRoundness")), 1),
                            "feather": r2(num(d.get("PostCropVignetteFeather"), 50), 1),
                            "highlights": r2(num(d.get("PostCropVignetteHighlightContrast")), 1)}
    elif "PostCropVignetteAmount" in d:
        s["vignettePro"] = {"amount": 0}
    prof = str(d.get("CameraProfile", ""))
    if prof and not re.match(r"^(Adobe (Standard|Color)|Embedded|Camera Standard|)$", prof) and "monochrome" not in prof.lower():
        st.note("profile")
    if d.get("Look") or d.get("LookName"):
        st.note("look")
    layers = _local_layers(d, st)
    if layers:
        s["layers"] = layers
    if any(num(d.get(k)) for k in ("Sharpness", "LuminanceSmoothing", "ColorNoiseReduction")):
        st.note("detail")
    if any(num(d.get(k)) for k in ("PerspectiveVertical", "PerspectiveHorizontal", "PerspectiveRotate", "LensManualDistortionAmount")) \
            or str(d.get("LensProfileEnable", "0")) == "1":
        st.note("geometry")
    return st


def _xmp_name(d, fallback):
    n = d.get("Name")
    if isinstance(n, str) and n.strip():
        return n.strip()
    return fallback


# ------------------------------------------------------------------ sources
class Source:
    """A file or a member of an archive: name, relative folder, bytes, and a sibling reader (for ICC profiles)."""

    def __init__(self, rel: PurePosixPath, read, sibling):
        self.rel, self.read, self.sibling = rel, read, sibling


def iter_sources(root: Path, cancel=lambda: False, on_scan=None):
    """Yields Source objects for every style-like file under root (a file or a folder), archives opened."""
    root = Path(root)
    files = [root] if root.is_file() else []
    if root.is_dir():
        import os
        for dp, dns, fns in os.walk(root):
            if cancel():
                return
            dns[:] = [d for d in dns if not d.startswith(".") and d != "__MACOSX"]
            for f in fns:
                ext = Path(f).suffix.lower()
                if ext in STYLE_EXT or ext in ARCHIVE_EXT:
                    files.append(Path(dp) / f)
            if on_scan:
                on_scan(len(files))
    base = root if root.is_dir() else root.parent
    for f in sorted(files):
        if cancel():
            return
        try:
            rel = PurePosixPath(f.relative_to(base).as_posix())
        except ValueError:
            rel = PurePosixPath(f.name)
        ext = f.suffix.lower()
        try:
            if f.stat().st_size > (512 * 1024 * 1024 if ext in ARCHIVE_EXT else MAX_FILE):
                continue
        except OSError:
            continue
        if ext in ARCHIVE_EXT:
            yield from _zip_sources(f, rel)
        else:
            yield Source(rel, (lambda p=f: read_file(p)), (lambda n, p=f: _read_sibling(p.parent, n)))


READ_TIMEOUT = 45.0


def read_file(p: Path, timeout: float = READ_TIMEOUT) -> bytes:
    """Reads a file, giving up after `timeout` s: files on cloud drives (Google Drive, OneDrive…) may be downloaded on
    demand and a stalled download must not block the whole import (the waiting thread is left to finish on its own)."""
    import threading
    box: dict = {}

    def work():
        try:
            box["d"] = p.read_bytes()
        except Exception as e:  # noqa: BLE001
            box["e"] = e
    th = threading.Thread(target=work, name="bbc-style-read", daemon=True)
    th.start()
    th.join(timeout)
    if th.is_alive():
        raise TimeoutError("file not available (cloud drive not responding)")
    if "e" in box:
        raise box["e"]
    return box["d"]


def _read_sibling(folder: Path, name: str):
    p = folder / name
    try:
        if p.is_file() and p.stat().st_size <= MAX_FILE:
            return read_file(p)
    except (OSError, TimeoutError):
        pass
    return None


def _zip_sources(f: Path, rel: PurePosixPath):
    try:
        z = zipfile.ZipFile(io.BytesIO(read_file(f, READ_TIMEOUT * 4)))
    except (zipfile.BadZipFile, OSError, TimeoutError):
        return
    names = {n.lower(): n for n in z.namelist()}
    stem = rel.with_suffix("")
    for info in z.infolist():
        n = info.filename
        if info.is_dir() or "__MACOSX" in n or PurePosixPath(n).name.startswith("."):
            continue
        ext = PurePosixPath(n).suffix.lower()
        if ext not in STYLE_EXT or info.file_size > MAX_FILE:
            continue
        inner = PurePosixPath(n)
        parent = inner.parent.as_posix()

        def sib(name, parent=parent):
            for cand in (f"{parent}/{name}" if parent not in ("", ".") else name, name):
                real = names.get(cand.lower())
                if real:
                    return z.read(real)
            low = name.lower()
            for k, real in names.items():
                if k.endswith("/" + low):
                    return z.read(real)
            return None
        yield Source(stem / inner, (lambda n=n: z.read(n)), sib)


def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            t = data.decode(enc)
            if enc == "utf-16" and "<" not in t[:200] and "s" not in t[:200]:
                continue
            return t
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def convert_source(src: Source):
    """Source → (Style | None, reason). reason is '' when converted, else why it was skipped."""
    ext = src.rel.suffix.lower()
    stem = src.rel.stem
    data = src.read()
    if ext == ".cube":
        text = _decode(data)
        if "LUT_3D_SIZE" not in text.upper():
            return None, "lut1d"
        st = Style(stem, "lut")
        st.luts.append((stem, text))
        st.settings["lut"] = {"name": "", "intensity": 100}
        return st, ""
    if ext == ".dcp":
        from bbc.engines import dcp
        prof = dcp.parse(data)
        cube, info = dcp.bake(prof)
        st = Style(info["name"] or stem, "dcp")
        st.camera = info["camera"]
        st.luts.append((st.name, cube))
        st.settings["lut"] = {"name": "", "intensity": 100}
        st.note("dcp")
        return st, ""
    text = _decode(data)
    if ext == ".costyle":
        cache = {}

        def icc(name):
            if name in cache:
                return cache[name]
            raw = src.sibling(f"{src.rel.name}.{name}") or src.sibling(name)
            cache[name] = icc_to_cube(raw) if raw else None
            return cache[name]
        return convert_costyle(text, icc, stem), ""
    if ext == ".xmp":
        if "camera-raw-settings" not in text:
            return None, "notPreset"
        d = parse_xmp(text)
        if d is None:
            return None, "notPreset"
        if str(d.get("PresetType", "")).lower() == "look" or d.get("RGBTable") or any(k.startswith("Table_") for k in d):
            return None, "profile"
        group = d.get("Group") if isinstance(d.get("Group"), str) else ""
        return convert_lr(d, _xmp_name(d, stem), group or ""), ""
    if ext == ".lrtemplate":
        s, title = lrtemplate_settings(text)
        if s is None:
            return None, "notPreset"
        return convert_lr(s, title or stem), ""
    return None, "unknown"


def settings_hash(settings: dict) -> str:
    import json
    return hashlib.sha1(json.dumps(settings, sort_keys=True).encode()).hexdigest()[:12]
