"""BagBridge 3 — DNG Camera Profiles (.dcp) as looks (phase 9; written by Claude).

A .dcp is a TIFF-like file (magic "IIRC" / "MMCR") with the DNG profile tags: colour / forward matrices, HueSatMap
(hue shift, saturation and value scale over HSV, per illuminant), LookTable, ProfileToneCurve, BaselineExposureOffset.

BagBridge keeps its own camera matrix (LibRaw / Adobe data, nearly the same as the profile's) and turns the rest of
the profile into a 3D LUT applied in the creative stage: from the encoded value of BagBridge's standard rendering, the
base tone curve and saturation of the engine are inverted exactly (they are per channel / per pixel), giving the
linear scene in Rec.2020; then the DNG pipeline runs as in the DNG SDK — ProPhoto linear, exposure offset, HueSatMap,
LookTable, ProfileToneCurve with the hue-preserving "RGB tone" method (or, without a tone curve, BagBridge's own base
curve again) — and back to encoded sRGB. On the camera the profile was made for the result is close to the profile's
look in Adobe software; on other cameras the camera-specific part of the HueSatMap gives small colour shifts.
"""

from __future__ import annotations

import math
import struct

import numpy as np

TAG = {50708: "UniqueCameraModel", 50721: "ColorMatrix1", 50722: "ColorMatrix2", 50778: "CalibrationIlluminant1",
       50779: "CalibrationIlluminant2", 50936: "ProfileName", 50937: "ProfileHueSatMapDims",
       50938: "ProfileHueSatMapData1", 50939: "ProfileHueSatMapData2", 50940: "ProfileToneCurve",
       50942: "ProfileCopyright", 50964: "ForwardMatrix1", 50965: "ForwardMatrix2", 50981: "ProfileLookTableDims",
       50982: "ProfileLookTableData", 51107: "ProfileHueSatMapEncoding", 51108: "ProfileLookTableEncoding",
       51109: "BaselineExposureOffset", 51110: "DefaultBlackRender"}
SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8}

# engine constants (engine.js BASE, tone stage with default settings)
BASE_CONTRAST = 0.24
BASE_SAT = 0.16
WHITE = 8.0
# BagBridge's scene scale (grey ≈ 0.18, raw × 1.5) vs the scene scale Adobe tone curves expect: the exposure at which
# the profiles' ProfileToneCurve gives BagBridge's standard mid grey (measured on VSCO D810 profiles: −1.08…−1.35 EV)
ADOBE_EV = -1.2
TEXT_TAGS = {"UniqueCameraModel", "ProfileName", "ProfileCopyright"}


def parse(data: bytes) -> dict:
    if len(data) < 8:
        raise ValueError("dcp: too short")
    bo = {b"II": "<", b"MM": ">"}.get(data[:2])
    if not bo or struct.unpack(bo + "H", data[2:4])[0] not in (0x4352, 42):
        raise ValueError("dcp: not a DNG camera profile")
    off = struct.unpack(bo + "I", data[4:8])[0]
    n = struct.unpack(bo + "H", data[off:off + 2])[0]
    out = {}
    for i in range(n):
        e = off + 2 + 12 * i
        tag, typ, cnt = struct.unpack(bo + "HHI", data[e:e + 8])
        if tag not in TAG or typ not in SIZE:
            continue
        size = SIZE[typ] * cnt
        p = e + 8 if size <= 4 else struct.unpack(bo + "I", data[e + 8:e + 12])[0]
        raw = data[p:p + size]
        if len(raw) < size:
            continue
        if typ == 2 or (TAG[tag] in TEXT_TAGS and typ in (1, 7)):
            v = raw.split(b"\0", 1)[0].decode("utf-8", "replace").strip()
        elif typ in (5, 10):
            f = "I" if typ == 5 else "i"
            q = struct.unpack(bo + f * (2 * cnt), raw)
            v = [q[k] / q[k + 1] if q[k + 1] else 0.0 for k in range(0, len(q), 2)]
        elif typ == 11:
            v = np.frombuffer(raw, dtype=bo + "f4").astype(np.float64)
        elif typ == 12:
            v = np.frombuffer(raw, dtype=bo + "f8")
        else:
            f = {1: "B", 3: "H", 4: "I", 8: "h", 9: "i", 6: "b", 7: "B"}[typ]
            v = list(struct.unpack(bo + f * cnt, raw))
        out[TAG[tag]] = v
    return out


# ------------------------------------------------------------------ colour spaces
def _xyz_matrix(prim, white):
    xy = np.array(prim, dtype=np.float64)
    X = xy[:, 0] / xy[:, 1]
    Z = (1 - xy[:, 0] - xy[:, 1]) / xy[:, 1]
    P = np.stack([X, np.ones(3), Z])
    W = np.array([white[0] / white[1], 1.0, (1 - white[0] - white[1]) / white[1]])
    return P * np.linalg.solve(P, W)


D65 = (0.3127, 0.3290)
D50 = (0.3457, 0.3585)
REC2020_XYZ = _xyz_matrix([(0.708, 0.292), (0.170, 0.797), (0.131, 0.046)], D65)
SRGB_XYZ = _xyz_matrix([(0.64, 0.33), (0.30, 0.60), (0.15, 0.06)], D65)
PROPHOTO_XYZ50 = _xyz_matrix([(0.734699, 0.265301), (0.159597, 0.840403), (0.036598, 0.000105)], D50)
_BRAD = np.array([[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]])


def _adapt(src, dst):
    s = _BRAD @ np.array([src[0] / src[1], 1, (1 - src[0] - src[1]) / src[1]])
    d = _BRAD @ np.array([dst[0] / dst[1], 1, (1 - dst[0] - dst[1]) / dst[1]])
    return np.linalg.inv(_BRAD) @ np.diag(d / s) @ _BRAD


REC_TO_PP = np.linalg.inv(PROPHOTO_XYZ50) @ _adapt(D65, D50) @ REC2020_XYZ
PP_TO_REC = np.linalg.inv(REC_TO_PP)
REC_TO_SRGB = np.linalg.inv(SRGB_XYZ) @ REC2020_XYZ
SRGB_TO_REC = np.linalg.inv(REC_TO_SRGB)


def _dec(e):
    a = np.abs(e)
    return np.sign(e) * np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def _enc(v):
    a = np.abs(v)
    return np.sign(v) * np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(a, 1 / 2.4) - 0.055)


# OKLab (same as the engine's toOklab / fromOklab, on Rec.2020 linear via sRGB-linear matrices of Björn Ottosson)
_M1 = np.array([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566],
                [0.0883024619, 0.2817188376, 0.6299787005]])
_M2 = np.array([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099],
                [0.0259040371, 0.7827717662, -0.8086757660]])


def _scale_chroma(rec, k):
    lin = rec @ REC_TO_SRGB.T
    lms = np.cbrt(lin @ _M1.T)
    lab = lms @ _M2.T
    lab[:, 1:] *= k
    lms = lab @ np.linalg.inv(_M2).T
    return (lms ** 3) @ np.linalg.inv(_M1).T @ SRGB_TO_REC.T


# engine base tone (per channel) and its inverse
def _tone(x):
    x = 0.18 * np.exp2(np.log2(np.maximum(x, 1e-8) / 0.18) * (1 + BASE_CONTRAST))
    return x * (1 + x / (WHITE * WHITE)) / (1 + x)


def _untone(y):
    y = np.maximum(y, 1e-7)
    a = 1 / (WHITE * WHITE)
    b = 1 - y
    x = (-b + np.sqrt(b * b + 4 * a * y)) / (2 * a)
    return 0.18 * np.exp2(np.log2(np.maximum(x, 1e-9) / 0.18) / (1 + BASE_CONTRAST))


# ------------------------------------------------------------------ DNG profile operations
def _rgb_to_hsv(c):
    mx, mn = c.max(1), c.min(1)
    d = mx - mn
    r, g, b = c[:, 0], c[:, 1], c[:, 2]
    h = np.zeros_like(mx)
    with np.errstate(invalid="ignore", divide="ignore"):
        hr = np.where(d > 0, (g - b) / d, 0)
        hg = np.where(d > 0, (b - r) / d + 2, 0)
        hb = np.where(d > 0, (r - g) / d + 4, 0)
        h = np.where(mx == r, hr, np.where(mx == g, hg, hb))
        s = np.where(mx > 0, d / mx, 0)
    h = np.where(h < 0, h + 6, h)
    return h, s, mx


def _hsv_to_rgb(h, s, v):
    h = np.mod(h, 6)
    i = np.floor(h).astype(int)
    f = h - i
    p, q, t = v * (1 - s), v * (1 - s * f), v * (1 - s * (1 - f))
    out = np.empty((len(h), 3))
    for k, (a, b, c) in enumerate([(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)]):
        m = i == k
        out[m] = np.stack([a[m], b[m], c[m]], 1)
    return out


def _apply_map(rgb, dims, data, encoding=0):
    """HueSatMap / LookTable lookup (trilinear, hue wraps), as dng_reference RefBaselineHueSatMap."""
    hd, sd, vd = (int(x) for x in dims)
    if hd < 1 or sd < 2:
        return rgb
    tab = np.asarray(data, dtype=np.float64).reshape(max(vd, 1), hd, sd, 3)
    h, s, v = _rgb_to_hsv(np.maximum(rgb, 0))
    vv = np.clip(v, 0, 1)
    if encoding == 1:
        vv = _enc(vv)
    hf = h * hd / 6.0
    h0 = np.floor(hf).astype(int)
    fh = hf - h0
    h0 %= hd
    h1 = (h0 + 1) % hd
    sf = np.clip(s, 0, 1) * (sd - 1)
    s0 = np.minimum(np.floor(sf).astype(int), sd - 2)
    fs = sf - s0
    if vd > 1:
        vf = vv * (vd - 1)
        v0 = np.minimum(np.floor(vf).astype(int), vd - 2)
        fv = vf - v0
        vs = [(v0, 1 - fv), (v0 + 1, fv)]
    else:
        vs = [(np.zeros_like(h0), np.ones_like(fh))]
    acc = np.zeros((len(h), 3))
    for vi, wv in vs:
        for hi, wh in ((h0, 1 - fh), (h1, fh)):
            for si, ws in ((s0, 1 - fs), (s0 + 1, fs)):
                acc += tab[vi, hi, si] * (wv * wh * ws)[:, None]
    h2 = h + acc[:, 0] * 6.0 / 360.0
    s2 = np.clip(s * acc[:, 1], 0, 1)
    v2 = v * acc[:, 2]
    return _hsv_to_rgb(h2, s2, v2)


def _rgb_tone(rgb, curve):
    """ProfileToneCurve with the hue-preserving RGB method (dng_reference RefBaselineRGBTone)."""
    c = np.clip(rgb, 0, 1)
    order = np.argsort(c, axis=1)
    lo, md, hi = (np.take_along_axis(c, order[:, k:k + 1], 1)[:, 0] for k in range(3))
    f = lambda x: np.interp(x, curve[:, 0], curve[:, 1])
    lo2, hi2 = f(lo), f(hi)
    with np.errstate(invalid="ignore", divide="ignore"):
        md2 = np.where(hi > lo, lo2 + (hi2 - lo2) * (md - lo) / (hi - lo), f(md))
    out = np.empty_like(c)
    np.put_along_axis(out, order[:, 0:1], lo2[:, None], 1)
    np.put_along_axis(out, order[:, 1:2], md2[:, None], 1)
    np.put_along_axis(out, order[:, 2:3], hi2[:, None], 1)
    return out


def _pick_hsm(p):
    """Of two HueSatMaps, the one calibrated nearest daylight (D65 = 21, D55 = 20, D50 = 23, daylight = 1)."""
    d1, d2 = p.get("ProfileHueSatMapData1"), p.get("ProfileHueSatMapData2")
    if d2 is None:
        return d1
    if d1 is None:
        return d2
    day = {21: 0, 20: 1, 23: 2, 1: 3, 4: 4, 22: 5, 19: 6}
    i1 = p.get("CalibrationIlluminant1", [0])[0]
    i2 = p.get("CalibrationIlluminant2", [0])[0]
    return d2 if day.get(i2, 9) <= day.get(i1, 9) else d1


def bake(p: dict, n: int = 33) -> tuple[str, dict]:
    """Profile → (.cube text, info). info: name, camera, hasTone, hasLook, hasHSM."""
    g = np.linspace(0.0, 1.0, n)
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")             # .cube order: red fastest
    e = np.stack([r, gg, b], -1).reshape(-1, 3)
    # BagBridge standard rendering → linear scene (Rec.2020)
    y = _dec(e) @ SRGB_TO_REC.T
    x = _untone(y)
    x = _scale_chroma(np.maximum(x, 0), 1 / (1 + BASE_SAT))
    k = 2.0 ** ADOBE_EV
    off = p.get("BaselineExposureOffset")
    if off:
        k *= 2.0 ** float(off[0])
    pp = np.maximum(x @ REC_TO_PP.T, 0) * k
    hsm = _pick_hsm(p)
    if hsm is not None and p.get("ProfileHueSatMapDims"):
        pp = _apply_map(pp, p["ProfileHueSatMapDims"], hsm, int((p.get("ProfileHueSatMapEncoding") or [0])[0]))
    if p.get("ProfileLookTableData") is not None and p.get("ProfileLookTableDims"):
        pp = _apply_map(pp, p["ProfileLookTableDims"], p["ProfileLookTableData"], int((p.get("ProfileLookTableEncoding") or [0])[0]))
    tc = p.get("ProfileToneCurve")
    if tc is not None and len(tc) >= 4:
        curve = np.asarray(tc, dtype=np.float64).reshape(-1, 2)
        y2 = _rgb_tone(pp, curve) @ PP_TO_REC.T
    else:
        rec = np.maximum(pp @ PP_TO_REC.T, 0) / k
        y2 = _tone(_scale_chroma(rec, 1 + BASE_SAT))
    out = np.clip(_enc(np.maximum(y2 @ REC_TO_SRGB.T, 0)), 0, 1)
    lines = [f'TITLE "{(p.get("ProfileName") or "DCP")[:60]}"', f"LUT_3D_SIZE {n}"]
    lines += [f"{a:.5f} {c:.5f} {d:.5f}" for a, c, d in out]
    info = {"name": p.get("ProfileName") or "", "camera": p.get("UniqueCameraModel") or "",
            "hasTone": tc is not None, "hasLook": p.get("ProfileLookTableData") is not None, "hasHSM": hsm is not None}
    return "\n".join(lines) + "\n", info


def identity_error(n: int = 9) -> float:
    """Round trip of the inversion with an empty profile (must be ~0): max |Δ| over a grid, in 0..1 units."""
    txt, _ = bake({}, n)
    vals = np.array([list(map(float, l.split())) for l in txt.splitlines()[2:]])
    g = np.linspace(0.0, 1.0, n)
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")
    e = np.stack([r, gg, b], -1).reshape(-1, 3)
    return float(np.abs(vals - e).max())
