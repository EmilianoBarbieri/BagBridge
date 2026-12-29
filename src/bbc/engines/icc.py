"""BagBridge 3 — output colour spaces: ICC v2 matrix/TRC profiles generated from published primaries
(no third-party profile files are shipped), plus the Rec.2020→output matrix and transfer function used by the
GPU when rendering an export. (Written by Claude, phase 5.)"""

from __future__ import annotations

import struct
import time

D65 = (0.3127, 0.3290)
D50 = (0.3457, 0.3585)
REC2020 = ((0.708, 0.292), (0.170, 0.797), (0.131, 0.046))

# id: (display name, primaries, white, trc)   trc: "srgb" | ("gamma", g) | "linear"
SPACES = {
    "srgb": ("sRGB IEC61966-2.1 (BagBridge)", ((0.64, 0.33), (0.30, 0.60), (0.15, 0.06)), D65, "srgb"),
    "p3": ("Display P3 (BagBridge)", ((0.680, 0.320), (0.265, 0.690), (0.150, 0.060)), D65, "srgb"),
    "adobe": ("Adobe RGB (1998) compatible (BagBridge)", ((0.64, 0.33), (0.21, 0.71), (0.15, 0.06)), D65, ("gamma", 563 / 256)),
    "prophoto": ("ProPhoto RGB compatible (BagBridge)", ((0.7347, 0.2653), (0.1596, 0.8404), (0.0366, 0.0001)), D50, ("gamma", 1.8)),
    "rec2020": ("Rec.2020 linear (BagBridge)", REC2020, D65, "linear"),
}


def _xyz(xy, Y=1.0):
    x, y = xy
    return (x * Y / y, Y, (1 - x - y) * Y / y)


def _inv(m):
    a, b, c = m[0]
    d, e, f = m[1]
    g, h, i = m[2]
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    return [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
            [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
            [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]]


def _mul(a, b):
    return [[sum(a[r][k] * b[k][c] for k in range(3)) for c in range(3)] for r in range(3)]


def _vec(m, v):
    return [sum(m[r][k] * v[k] for k in range(3)) for r in range(3)]


def rgb_to_xyz(prims, white):
    cols = [_xyz(p) for p in prims]
    m = [[cols[c][r] for c in range(3)] for r in range(3)]
    s = _vec(_inv(m), _xyz(white))
    return [[m[r][c] * s[c] for c in range(3)] for r in range(3)]


_BRADFORD = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]]


def adapt(src_white, dst_white):
    a = _vec(_BRADFORD, _xyz(src_white))
    b = _vec(_BRADFORD, _xyz(dst_white))
    d = [[b[0] / a[0], 0, 0], [0, b[1] / a[1], 0], [0, 0, b[2] / a[2]]]
    return _mul(_inv(_BRADFORD), _mul(d, _BRADFORD))


def gpu_transform(space: str) -> dict:
    """Linear Rec.2020 (D65) → output RGB matrix (row-major) and transfer function for the export shader."""
    _name, prims, white, trc = SPACES[space]
    to_xyz = rgb_to_xyz(REC2020, D65)
    if white != D65:
        to_xyz = _mul(adapt(D65, white), to_xyz)
    m = _mul(_inv(rgb_to_xyz(prims, white)), to_xyz)
    kind, gamma = ("srgb", 0.0) if trc == "srgb" else ("linear", 1.0) if trc == "linear" else ("gamma", trc[1])
    return {"matrix": [[round(v, 8) for v in row] for row in m], "trc": kind, "gamma": gamma}


# ------------------------------------------------------------------ ICC writer
def _s15(v: float) -> bytes:
    return struct.pack(">i", int(round(v * 65536)))


def _tag_xyz(v) -> bytes:
    return b"XYZ \0\0\0\0" + b"".join(_s15(c) for c in v)


def _tag_desc(text: str) -> bytes:
    a = text.encode("ascii", "replace") + b"\0"
    return b"desc\0\0\0\0" + struct.pack(">I", len(a)) + a + struct.pack(">II", 0, 0) + struct.pack(">HB", 0, 0) + b"\0" * 67


def _tag_text(text: str) -> bytes:
    return b"text\0\0\0\0" + text.encode("ascii", "replace") + b"\0"


def _tag_curv(trc) -> bytes:
    if trc == "linear":
        return b"curv\0\0\0\0" + struct.pack(">I", 0)
    if trc == "srgb":
        pts = []
        for i in range(1024):
            v = i / 1023
            lin = v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
            pts.append(int(round(lin * 65535)))
        return b"curv\0\0\0\0" + struct.pack(">I", 1024) + struct.pack(">1024H", *pts)
    return b"curv\0\0\0\0" + struct.pack(">IH", 1, int(round(trc[1] * 256)))


def profile(space: str) -> bytes:
    name, prims, white, trc = SPACES[space]
    m = rgb_to_xyz(prims, white)
    if white != D50:
        m = _mul(adapt(white, D50), m)                      # ICC PCS is D50
    curv = _tag_curv(trc)
    tags = [(b"desc", _tag_desc(name)), (b"cprt", _tag_text("No copyright, use freely")),
            (b"wtpt", _tag_xyz(_xyz(D50))),
            (b"rXYZ", _tag_xyz([m[0][0], m[1][0], m[2][0]])), (b"gXYZ", _tag_xyz([m[0][1], m[1][1], m[2][1]])),
            (b"bXYZ", _tag_xyz([m[0][2], m[1][2], m[2][2]])),
            (b"rTRC", curv), (b"gTRC", curv), (b"bTRC", curv)]
    offset = 128 + 4 + 12 * len(tags)
    table, data, seen = b"", b"", {}
    for sig, body in tags:
        if body in seen:                                     # TRC shared by the three channels
            off, ln = seen[body]
        else:
            off, ln = offset + len(data), len(body)
            seen[body] = (off, ln)
            data += body + b"\0" * (-len(body) % 4)
        table += sig + struct.pack(">II", off, ln)
    size = offset + len(data)
    t = time.gmtime()
    header = (struct.pack(">I", size) + b"lcms" + bytes([2, 0x10, 0, 0]) + b"mntrRGB XYZ "
              + struct.pack(">6H", t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec)
              + b"acsp" + b"APPL" + b"\0" * 4 + b"\0" * 8 + b"\0" * 8 + struct.pack(">I", 0)
              + _s15(0.9642) + _s15(1.0) + _s15(0.8249) + b"BBC " + b"\0" * 44)
    assert len(header) == 128
    return header + struct.pack(">I", len(tags)) + table + data
