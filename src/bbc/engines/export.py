"""BagBridge 3 — export: the GPU renders the full-resolution image in horizontal bands (already in the output colour
space and transfer function), the bands are assembled here at 16 bit and written as real 16-bit TIFF/PNG or as
8-bit JPEG/WebP/TIFF/PNG, with an embedded ICC profile. (Written by Claude, phase 5.)"""

from __future__ import annotations

import base64

import logging
import os
import struct
import threading
import time
import uuid
import zlib
from pathlib import Path

from bbc.engines import icc

logger = logging.getLogger("bbc.export")

FORMATS = {"tiff16": ".tif", "tiff8": ".tif", "png16": ".png", "png8": ".png", "jpeg": ".jpg", "webp": ".webp"}
BAND_BYTES = 24 * 1024 * 1024          # raw bytes per uploaded band (base64 keeps it under the 64 MiB body limit)


def _np():
    import numpy as np
    return np


# ------------------------------------------------------------------ writers
def write_tiff(path: Path, arr, icc_bytes: bytes | None, dpi: int = 300) -> None:
    """Baseline uncompressed RGB TIFF, 8 or 16 bit, little-endian, one strip per 64 rows, ICC tag 34675."""
    np = _np()
    h, w, _ = arr.shape
    bits = 16 if arr.dtype == np.uint16 else 8
    data = arr.astype("<u2" if bits == 16 else "u1", copy=False)
    rows = 64
    strips = [data[y:y + rows].tobytes() for y in range(0, h, rows)]
    entries = []                      # (tag, type, count, value-or-bytes)

    def add(tag, typ, count, value):
        entries.append((tag, typ, count, value))
    n_tags = 14 if icc_bytes else 13
    ifd_size = 2 + n_tags * 12 + 4
    off = 8 + ifd_size
    extra = b""

    def put(b: bytes) -> int:
        nonlocal extra
        pos = off + len(extra)
        extra += b + (b"\0" if len(b) % 2 else b"")
        return pos
    bps_off = put(struct.pack("<3H", bits, bits, bits))
    res_off = put(struct.pack("<II", dpi, 1))
    sw_off = put(b"BagBridge 3\0")
    icc_off = put(icc_bytes) if icc_bytes else 0
    counts_off = put(struct.pack(f"<{len(strips)}I", *[len(s) for s in strips]))
    offsets_off = off + len(extra)
    extra += b"\0" * (4 * len(strips))
    data_start = off + len(extra)
    strip_offsets, p = [], data_start
    for s in strips:
        strip_offsets.append(p)
        p += len(s)
    extra = extra[: offsets_off - off] + struct.pack(f"<{len(strips)}I", *strip_offsets) + extra[offsets_off - off + 4 * len(strips):]
    add(256, 4, 1, w); add(257, 4, 1, h); add(258, 3, 3, bps_off); add(259, 3, 1, 1); add(262, 3, 1, 2)
    add(273, 4, len(strips), offsets_off if len(strips) > 1 else strip_offsets[0])
    add(277, 3, 1, 3); add(278, 4, 1, rows)
    add(279, 4, len(strips), counts_off if len(strips) > 1 else len(strips[0]))
    add(282, 5, 1, res_off); add(283, 5, 1, res_off); add(296, 3, 1, 2); add(305, 2, 12, sw_off)
    if icc_bytes:
        add(34675, 7, len(icc_bytes), icc_off)
    entries.sort()
    ifd = struct.pack("<H", len(entries))
    for tag, typ, count, value in entries:
        if typ == 3 and count == 1:
            ifd += struct.pack("<HHIHH", tag, typ, count, value, 0)
        else:
            ifd += struct.pack("<HHII", tag, typ, count, value)
    ifd += struct.pack("<I", 0)
    with open(path, "wb") as fh:
        fh.write(b"II*\0" + struct.pack("<I", 8) + ifd + extra)
        for s in strips:
            fh.write(s)


def _png_chunk(t: bytes, d: bytes) -> bytes:
    return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)


def write_png(path: Path, arr, icc_bytes: bytes | None, name: str = "BagBridge") -> None:
    np = _np()
    h, w, _ = arr.shape
    bits = 16 if arr.dtype == np.uint16 else 8
    data = arr.astype(">u2" if bits == 16 else "u1", copy=False)
    raw = b"".join(b"\0" + data[y].tobytes() for y in range(h))
    out = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, bits, 2, 0, 0, 0))
    if icc_bytes:
        out += _png_chunk(b"iCCP", name.encode("latin-1")[:79] + b"\0\0" + zlib.compress(icc_bytes))
    out += _png_chunk(b"IDAT", zlib.compress(raw, 6)) + _png_chunk(b"IEND", b"")
    Path(path).write_bytes(out)


def write_pillow(path: Path, arr8, fmt: str, quality: int, icc_bytes: bytes | None) -> None:
    from PIL import Image
    im = Image.fromarray(arr8, "RGB")
    kw = {"quality": int(quality)}
    if icc_bytes:
        kw["icc_profile"] = icc_bytes
    if fmt == "jpeg":
        im.save(path, "JPEG", subsampling=0 if quality >= 90 else 2, optimize=True, **kw)
    else:
        im.save(path, "WEBP", method=5, **kw)


def resize16(arr, long_side: int):
    np = _np()
    from PIL import Image
    h, w = arr.shape[:2]
    if not long_side or max(h, w) <= long_side:
        return arr
    f = long_side / max(h, w)
    size = (max(1, round(w * f)), max(1, round(h * f)))
    chans = [np.asarray(Image.fromarray(arr[:, :, c].astype(np.float32), "F").resize(size, Image.Resampling.LANCZOS))
             for c in range(3)]
    return np.clip(np.dstack(chans) + 0.5, 0, 65535).astype(np.uint16)


# ------------------------------------------------------------------ jobs
class ExportJob:
    def __init__(self, width: int, height: int, opts: dict, dest: Path):
        np = _np()
        self.id = uuid.uuid4().hex[:12]
        self.w, self.h = width, height
        self.opts = opts
        self.dest = dest
        self.buf = np.zeros((height, width, 3), dtype=np.uint16)
        self.rows_done = 0
        self.created = time.time()
        self.band = max(16, min(1024, BAND_BYTES // max(1, width * 6)))

    def put_band(self, y0: int, b64: str) -> None:
        np = _np()
        raw = base64.b64decode(b64)
        rows = len(raw) // (self.w * 6)
        if rows <= 0 or y0 < 0 or y0 + rows > self.h or rows * self.w * 6 != len(raw):
            raise ValueError("bad band")
        self.buf[y0:y0 + rows] = np.frombuffer(raw, dtype="<u2").reshape(rows, self.w, 3)
        self.rows_done += rows

    def finish(self) -> Path:
        np = _np()
        o = self.opts
        arr = resize16(self.buf, int(o.get("longSide") or 0))
        prof = icc.profile(o["colorSpace"]) if o.get("embedIcc", True) else None
        fmt = o["format"]
        self.dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.dest.with_name(self.dest.name + ".tmp-bbc")
        try:
            if fmt in ("tiff16", "png16"):
                (write_tiff if fmt == "tiff16" else write_png)(tmp, arr, prof)
            else:
                # 16 → 8 bit with a little noise so gradients do not band
                rng = np.random.default_rng(1)
                a8 = np.clip(arr.astype(np.float32) / 257.0 + rng.uniform(-0.5, 0.5, arr.shape).astype(np.float32) + 0.5, 0, 255).astype(np.uint8)
                if fmt == "tiff8":
                    write_tiff(tmp, a8, prof)
                elif fmt == "png8":
                    write_png(tmp, a8, prof)
                else:
                    write_pillow(tmp, a8, fmt, int(o.get("quality") or 92), prof)
            os.replace(tmp, self.dest)
        finally:
            if tmp.exists():
                tmp.unlink()
        self.buf = None
        return self.dest


class ExportJobs:
    def __init__(self):
        self._jobs: dict[str, ExportJob] = {}
        self._lock = threading.Lock()

    def add(self, job: ExportJob) -> ExportJob:
        with self._lock:
            for k in [k for k, j in self._jobs.items() if time.time() - j.created > 1800]:
                del self._jobs[k]                     # abandoned exports free their memory
            self._jobs[job.id] = job
        return job

    def get(self, jid: str) -> ExportJob | None:
        with self._lock:
            return self._jobs.get(jid)

    def drop(self, jid: str) -> None:
        with self._lock:
            self._jobs.pop(jid, None)


def unique_dest(folder: Path, stem: str, ext: str) -> Path:
    p = folder / f"{stem}{ext}"
    i = 2
    while p.exists():
        p = folder / f"{stem} ({i}){ext}"
        i += 1
    return p


