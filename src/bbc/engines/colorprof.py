"""BagBridge 3 — input colour management (phase 9, written by Claude).

Reads matrix/TRC ICC profiles (sRGB, Adobe RGB, ProPhoto, Display P3, camera and scanner matrix profiles: the kind
used by practically every photographic file) and converts image data to the engine's working space, linear Rec.2020
D65, in floating point: wide-gamut sources are no longer clipped to sRGB before development. EXIF "Adobe RGB"
without an embedded profile (ColorSpace 2, or uncalibrated + interop "R03", the usual camera JPEG setting) is
recognised. LUT-based profiles (CMYK, some printer / scanner profiles) are not parsed: the caller falls back to
Pillow's 8-bit conversion to sRGB.
"""

from __future__ import annotations

import struct

from bbc.engines import icc as iccmod

D50 = iccmod.D50
D65 = iccmod.D65


def _s15(b: bytes) -> float:
    return struct.unpack(">i", b)[0] / 65536.0


def _parse_trc(data: bytes, off: int, size: int):
    """'curv' or 'para' tag → callable on a numpy array 0..1 (encoded → linear)."""
    import numpy as np
    sig = data[off:off + 4]
    if sig == b"curv":
        n = struct.unpack(">I", data[off + 8:off + 12])[0]
        if n == 0:
            return lambda x: x
        if n == 1:
            g = struct.unpack(">H", data[off + 12:off + 14])[0] / 256.0
            return lambda x, g=g: np.power(np.clip(x, 0, 1), g)
        table = np.frombuffer(data[off + 12:off + 12 + 2 * n], dtype=">u2").astype(np.float64) / 65535.0
        grid = np.linspace(0.0, 1.0, n)
        return lambda x, t=table, g=grid: np.interp(np.clip(x, 0, 1), g, t)
    if sig == b"para":
        ftype = struct.unpack(">H", data[off + 8:off + 10])[0]
        cnt = {0: 1, 1: 3, 2: 4, 3: 5, 4: 7}.get(ftype)
        if cnt is None:
            return None
        p = [_s15(data[off + 12 + 4 * i:off + 16 + 4 * i]) for i in range(cnt)]
        g = p[0]
        a, b, c, d, e, f = (p + [0.0] * 7)[1:7] if cnt > 1 else (1.0, 0.0, 0.0, 0.0, 0.0, 0.0)

        def fn(x, ftype=ftype, g=g, a=a, b=b, c=c, d=d, e=e, f=f):
            x = np.clip(x, 0, 1)
            if ftype == 0:
                return np.power(x, g)
            if ftype == 1:
                return np.where(x >= -b / a, np.power(np.maximum(a * x + b, 0), g), 0.0)
            if ftype == 2:
                return np.where(x >= -b / a, np.power(np.maximum(a * x + b, 0), g) + c, c)
            if ftype == 3:
                return np.where(x >= d, np.power(np.maximum(a * x + b, 0), g), c * x)
            return np.where(x >= d, np.power(np.maximum(a * x + b, 0), g) + e, c * x + f)
        return fn
    return None


def parse_matrix_profile(data: bytes):
    """ICC bytes → (3×3 RGB→XYZ D50 matrix, [trc_r, trc_g, trc_b]) or None for non matrix/TRC profiles."""
    try:
        if len(data) < 132 or data[16:20] != b"RGB ":
            return None
        count = struct.unpack(">I", data[128:132])[0]
        tags = {}
        for i in range(min(count, 100)):
            sig, off, size = struct.unpack(">4sII", data[132 + 12 * i:144 + 12 * i])
            tags[sig] = (off, size)
        need = [b"rXYZ", b"gXYZ", b"bXYZ", b"rTRC", b"gTRC", b"bTRC"]
        if not all(k in tags for k in need):
            return None
        cols = []
        for k in need[:3]:
            off, _ = tags[k]
            cols.append([_s15(data[off + 8 + 4 * j:off + 12 + 4 * j]) for j in range(3)])
        m = [[cols[c][r] for c in range(3)] for r in range(3)]
        trcs = [_parse_trc(data, *tags[k]) for k in need[3:]]
        if any(t is None for t in trcs):
            return None
        return m, trcs
    except (struct.error, ValueError, IndexError):
        return None


def to_working(rgb, icc_bytes: bytes | None, exif_space: str = ""):
    """uint8/uint16 RGB array (H×W×3) + its profile → float32 linear Rec.2020 D65, not clipped to sRGB.
    Returns None when the profile cannot be handled here (the caller uses its sRGB fallback)."""
    import numpy as np
    if icc_bytes:
        prof = parse_matrix_profile(icc_bytes)
        if prof is None:
            return None
        m50, trcs = prof
    else:
        space = "adobe" if exif_space == "adobe" else "srgb"
        _n, prims, white, trc = iccmod.SPACES[space]
        m = iccmod.rgb_to_xyz(prims, white)
        m50 = iccmod._mul(iccmod.adapt(white, D50), m) if white != D50 else m
        if trc == "srgb":
            trcs = [lambda x: np.where(x <= 0.04045, x / 12.92, np.power((np.clip(x, 0, 1) + 0.055) / 1.055, 2.4))] * 3
        else:
            g = trc[1]
            trcs = [lambda x, g=g: np.power(np.clip(x, 0, 1), g)] * 3
    scale = 65535.0 if rgb.dtype == np.uint16 else 255.0
    a = rgb.astype(np.float32) / scale
    lin = np.empty_like(a)
    for c in range(3):
        lin[..., c] = trcs[c](a[..., c].astype(np.float64)).astype(np.float32)
    # RGB → XYZ (D50, ICC PCS) → D65 → linear Rec.2020
    to_rec = iccmod._mul(iccmod._inv(iccmod.rgb_to_xyz(iccmod.REC2020, D65)), iccmod._mul(iccmod.adapt(D50, D65), m50))
    out = lin.reshape(-1, 3) @ np.asarray(to_rec, dtype=np.float32).T
    return out.reshape(lin.shape)


def is_srgb_profile(icc_bytes: bytes | None) -> bool:
    """True for sRGB-like profiles (description says sRGB): nothing to gain over the plain sRGB path."""
    if not icc_bytes:
        return True
    try:
        from PIL import ImageCms
        import io
        desc = ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(icc_bytes))) or ""
        return "srgb" in desc.lower() or "iec61966" in desc.lower()
    except Exception:  # noqa: BLE001
        return False
