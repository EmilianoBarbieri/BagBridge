"""BagBridge 3 — linear DNG of merged pictures (phase 9, block 3; written by Claude).

HDR merges, focus stacks and panoramas are saved as standard DNG 1.4 files: LinearRaw (demosaiced), 3 samples,
32-bit floating point, uncompressed, with ColorMatrix1 (XYZ → camera, D65), AsShotNeutral and BaselineExposure, so
other raw converters can open them. The values are the linear camera RGB of the sources (white of the reference
exposure = 1.0; an HDR goes above 1).

LibRaw reads floating-point DNG only by squeezing it into 14-bit integers (and ignores the colour matrix of LinearRaw
files), so BagBridge reads its own DNG directly: a DNGPrivateData tag (50740) holds "BagBridge\\0" + JSON with the
develop metadata (camera matrices, white balance, size, exif of the sources).
"""

from __future__ import annotations

import json
import struct
from pathlib import Path

MAGIC = b"BagBridge\0"


def _np():
    import numpy
    return numpy


def write(path: Path, rgb, meta: dict, make: str = "BagBridge", model: str = "Merge", software: str = "BagBridge 3") -> None:
    """rgb: float H×W×3 linear camera RGB. meta: {xyzToCam, camToRec2020, asShot, daylight, ...} (develop meta)."""
    np = _np()
    data = np.ascontiguousarray(rgb, dtype="<f4")
    h, w, _ = data.shape
    xyz_to_cam = np.asarray(meta.get("xyzToCam") or np.eye(3), dtype=np.float64)
    as_shot = np.asarray(meta.get("asShot") or [1, 1, 1], dtype=np.float64)
    neutral = (1.0 / np.maximum(as_shot, 1e-6))
    neutral = neutral / neutral[1]
    private = MAGIC + json.dumps({**meta, "fullSize": [w, h]}, separators=(",", ":")).encode("utf-8")

    def srat(vals):
        return [(int(round(v * 1_000_000)), 1_000_000) for v in vals]

    entries = [
        (254, 4, [0]), (256, 4, [w]), (257, 4, [h]), (258, 3, [32, 32, 32]), (259, 3, [1]), (262, 3, [34892]),
        (271, 2, make), (272, 2, model), (273, 4, [0]), (274, 3, [1]), (277, 3, [3]), (278, 4, [h]),
        (279, 4, [data.nbytes]), (284, 3, [1]), (305, 2, software), (339, 3, [3, 3, 3]),
        (50706, 1, [1, 4, 0, 0]), (50707, 1, [1, 4, 0, 0]), (50708, 2, f"{make} {model}"),
        (50721, 10, srat(xyz_to_cam.ravel())), (50728, 5, [(int(round(v * 1_000_000)), 1_000_000) for v in neutral]),
        (50730, 10, srat([float(meta.get("baselineExposure", 0.0))])), (50740, 1, list(private)), (50778, 3, [21]),
    ]
    entries.sort(key=lambda e: e[0])

    def pack(typ, vals):
        if typ == 2:
            b = vals.encode("utf-8") + b"\0"
            return b, len(b)
        if typ == 1:
            return bytes(vals), len(vals)
        if typ == 3:
            return struct.pack("<%dH" % len(vals), *vals), len(vals)
        if typ == 4:
            return struct.pack("<%dI" % len(vals), *vals), len(vals)
        if typ == 5:
            return b"".join(struct.pack("<II", a, b) for a, b in vals), len(vals)
        if typ == 10:
            return b"".join(struct.pack("<ii", a, b) for a, b in vals), len(vals)
        raise ValueError(typ)

    blobs = [(tag, typ) + pack(typ, vals) for tag, typ, vals in entries]
    n = len(blobs)
    ifd_off = 8
    off = ifd_off + 2 + n * 12 + 4
    places = []
    for tag, typ, b, cnt in blobs:
        if len(b) <= 4:
            places.append(None)
        else:
            off += off & 1
            places.append(off)
            off += len(b)
    data_off = (off + 15) // 16 * 16
    out = bytearray(b"II*\0" + struct.pack("<I", ifd_off) + struct.pack("<H", n))
    for (tag, typ, b, cnt), pl in zip(blobs, places):
        if tag == 273:
            val = struct.pack("<I", data_off)
        elif pl is None:
            val = b.ljust(4, b"\0")
        else:
            val = struct.pack("<I", pl)
        out += struct.pack("<HHI", tag, typ, cnt) + val
    out += struct.pack("<I", 0)
    for (tag, typ, b, cnt), pl in zip(blobs, places):
        if pl is not None:
            out += b"\0" * (pl - len(out))
            out += b
    out += b"\0" * (data_off - len(out))
    tmp = Path(str(path) + ".part")
    with open(tmp, "wb") as fh:
        fh.write(out)
        fh.write(data.tobytes())
    tmp.replace(path)


def _ifd(buf: bytes) -> dict | None:
    """Tags of IFD0 of a little-endian TIFF → {tag: (type, count, value_or_offset_bytes)}."""
    if buf[:4] != b"II*\0":
        return None
    off = struct.unpack_from("<I", buf, 4)[0]
    if off + 2 > len(buf):
        return None
    n = struct.unpack_from("<H", buf, off)[0]
    tags = {}
    for i in range(n):
        tag, typ, cnt, val = struct.unpack_from("<HHI4s", buf, off + 2 + i * 12)
        tags[tag] = (typ, cnt, val)
    return tags


def read_meta(path: Path) -> dict | None:
    """Develop metadata of a BagBridge DNG, or None for any other file (reads only the header)."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(65536)
            tags = _ifd(head)
            if not tags or 50740 not in tags:
                return None
            typ, cnt, val = tags[50740]
            pos = struct.unpack("<I", val)[0]
            fh.seek(pos)
            blob = fh.read(cnt)
        if not blob.startswith(MAGIC):
            return None
        return json.loads(blob[len(MAGIC):].decode("utf-8"))
    except (OSError, ValueError, struct.error):
        return None


def read(path: Path):
    """→ (float32 H×W×3, meta) for a BagBridge DNG, or None."""
    np = _np()
    meta = read_meta(path)
    if meta is None:
        return None
    with open(path, "rb") as fh:
        head = fh.read(65536)
        tags = _ifd(head)
        w = struct.unpack("<I", tags[256][2])[0]
        h = struct.unpack("<I", tags[257][2])[0]
        start = struct.unpack("<I", tags[273][2])[0]
        fh.seek(start)
        data = np.frombuffer(fh.read(w * h * 12), dtype="<f4").reshape(h, w, 3)
    return data, meta


def is_bbdng(path: Path) -> bool:
    return path.suffix.lower() == ".dng" and read_meta(path) is not None


REC2020_TO_SRGB = ((1.660491, -0.587641, -0.072850), (-0.124550, 1.132900, -0.008349), (-0.018151, -0.100579, 1.118730))


def preview_image(path: Path, target: int):
    """sRGB 8-bit PIL image of a BagBridge DNG for thumbnails / previews (as-shot white balance, gentle tone curve)."""
    np = _np()
    from PIL import Image
    got = read(path)
    if got is None:
        return None
    data, meta = got
    h, w = data.shape[:2]
    step = max(1, int(max(w, h) // max(64, target * 2))) if target else 1
    a = np.asarray(data[::step, ::step], dtype=np.float32)
    wb = np.asarray(meta.get("asShot") or [1, 1, 1], dtype=np.float32)
    m = np.asarray(REC2020_TO_SRGB, dtype=np.float32) @ np.asarray(meta.get("camToRec2020") or np.eye(3), dtype=np.float32) @ np.diag(wb)
    rgb = np.maximum(a.reshape(-1, 3) @ m.T, 0.0)
    y = rgb @ np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float32)
    k = 0.18 / max(1e-6, float(np.median(y)) * 1.3)          # middle grey a bit below 18 %
    rgb = rgb * k
    rgb = rgb * (1 + rgb / 16.0) / (1 + rgb)                  # soft shoulder: HDR highlights are not clipped hard
    rgb = np.clip(rgb * 1.08, 0, 1)
    rgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(rgb, 1 / 2.4) - 0.055)
    im = Image.fromarray((rgb.reshape(a.shape) * 255 + 0.5).astype(np.uint8))
    if target and max(im.size) > target:
        im.thumbnail((target, target), Image.Resampling.LANCZOS)
    return im
