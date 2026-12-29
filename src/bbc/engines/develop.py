"""BagBridge 3 — develop source: lossless 16-bit linear decode in camera space (phase 5, written by Claude).

RAW files are decoded by LibRaw (rawpy) WITHOUT white balance, gamma, auto-brightness or colour matrix:
the result is linear camera RGB, 0..65535 = sensor saturation. White balance (multipliers) and the camera
matrix (camera → linear Rec.2020, computed from LibRaw's XYZ→camera matrix like dcraw does) are applied later
on the GPU, so temperature/tint and exposure work on the real sensor data, including highlight headroom.
Non-RAW images are linearised from sRGB and use an sRGB→Rec.2020 matrix.

A preview (long side ≤ 2560) is cached in memory and on disk; full-resolution data is decoded on demand,
kept in memory for the last image only, and served as horizontal bands or rectangles.
"""

from __future__ import annotations

import collections
import hashlib
import json
import logging
import os
import struct
import threading
from pathlib import Path

from bbc.engines.filetypes import classify

logger = logging.getLogger("bbc.develop")

PREVIEW_SIDE = 2560
REC2020_TO_XYZ = ((0.6369580, 0.1446169, 0.1688810), (0.2627002, 0.6779981, 0.0593017), (0.0, 0.0280727, 1.0609851))
SRGB_TO_XYZ = ((0.4123908, 0.3575843, 0.1804808), (0.2126390, 0.7151687, 0.0721923), (0.0193308, 0.1191948, 0.9505322))


def _np():
    import numpy as np
    return np


class Source:
    """Decoded image: `data` uint16 (h, w, 3) linear camera RGB; `meta` describes how to turn it into colour."""

    def __init__(self, data, meta: dict):
        self.data = data
        self.meta = meta

    @property
    def size(self) -> tuple[int, int]:
        return int(self.data.shape[1]), int(self.data.shape[0])


def _matrices(cam_xyz) -> dict:
    """camera→Rec.2020 from XYZ→camera (dcraw cam_xyz_coeff method: rows normalised so WB'd white → white)."""
    np = _np()
    cam_xyz = np.asarray(cam_xyz, dtype=np.float64)[:3, :3]
    cam_rec = cam_xyz @ np.asarray(REC2020_TO_XYZ)
    cam_rec = cam_rec / cam_rec.sum(axis=1, keepdims=True)
    rec_from_cam = np.linalg.inv(cam_rec)
    return {"camToRec2020": rec_from_cam.round(6).tolist(), "xyzToCam": cam_xyz.round(6).tolist()}


def _downscale(a, max_side: int):
    """Resize so that the long side is max_side, per channel in 32-bit float (Lanczos), keeping 16-bit precision."""
    np = _np()
    from PIL import Image
    h, w = a.shape[:2]
    if max(h, w) <= max_side:
        return a
    f = max_side / max(h, w)
    size = (max(1, round(w * f)), max(1, round(h * f)))
    chans = [np.asarray(Image.fromarray(a[:, :, c].astype(np.float32), "F").resize(size, Image.Resampling.LANCZOS, reducing_gap=2.0))
             for c in range(3)]
    return np.clip(np.dstack(chans) + 0.5, 0, 65535).astype(np.uint16)


def _decode_raw(path: Path, half: bool):
    import rawpy
    np = _np()
    with rawpy.imread(str(path)) as raw:
        cam_xyz = np.asarray(raw.rgb_xyz_matrix)[:3]
        wb = np.asarray(raw.camera_whitebalance, dtype=np.float64)[:3]
        day = np.asarray(raw.daylight_whitebalance, dtype=np.float64)[:3]
        known = bool(np.abs(cam_xyz).sum() > 0.1)
        full = (int(raw.sizes.width), int(raw.sizes.height))      # before postprocess (half_size changes sizes)
        if raw.sizes.flip in (5, 6):
            full = full[::-1]
        half = half and max(full) >= 2 * PREVIEW_SIDE                # half-size demosaic only when still ≥ preview
        data = raw.postprocess(
            output_color=rawpy.ColorSpace.raw if known else rawpy.ColorSpace.sRGB,
            gamma=(1, 1), no_auto_bright=True, output_bps=16, user_wb=[1.0, 1.0, 1.0, 1.0] if known else None,
            use_camera_wb=not known, half_size=half, highlight_mode=rawpy.HighlightMode.Clip,
        )
    if not (wb > 0).all():
        wb = day if (day > 0).all() else np.ones(3)
    if not (day > 0).all():
        day = wb
    meta = {"kind": "raw", "fullSize": list(full), "asShot": (wb / wb[1]).round(5).tolist(),
            "daylight": (day / day[1]).round(5).tolist()}
    if known:
        meta.update(_matrices(cam_xyz))
    else:                                      # unknown camera: LibRaw already produced linear sRGB, as-shot WB
        meta.update(kind="rgb", asShot=[1.0, 1.0, 1.0], daylight=[1.0, 1.0, 1.0], **_rgb_meta())
    return data, meta


def _rgb_meta() -> dict:
    np = _np()
    srgb_to_rec = np.linalg.inv(np.asarray(REC2020_TO_XYZ)) @ np.asarray(SRGB_TO_XYZ)
    xyz_to_srgb = np.linalg.inv(np.asarray(SRGB_TO_XYZ))
    return {"camToRec2020": srgb_to_rec.round(6).tolist(), "xyzToCam": xyz_to_srgb.round(6).tolist()}


def _decode_image(path: Path):
    """Non-RAW (phase 9: colour managed). The file's ICC profile (matrix/TRC) or its EXIF colour space (Adobe RGB
    without profile) is converted to linear Rec.2020 in floating point, so wide-gamut images are not clipped to sRGB;
    16-bit greyscale keeps its precision. Other profiles (CMYK, LUT) fall back to Pillow's conversion to sRGB."""
    np = _np()
    from PIL import Image, ImageOps
    from bbc.engines import colorprof, exif as exifmod
    try:
        im = Image.open(path)
        if getattr(im, "n_frames", 1) > 1:
            im.seek(0)
        icc = im.info.get("icc_profile")
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info):
            bg = Image.new("RGBA", im.size, (128, 128, 128, 255))
            im = Image.alpha_composite(bg, im.convert("RGBA")).convert("RGB")
        arr = None
        if im.mode in ("I;16", "I;16B", "I;16L", "I"):
            g = np.asarray(im, dtype=np.uint32 if im.mode == "I" else np.uint16)
            g = np.clip(g, 0, 65535).astype(np.uint16)
            arr = np.repeat(g[..., None], 3, axis=2)
        elif im.mode in ("RGB", "L"):
            arr = np.asarray(im.convert("RGB"), dtype=np.uint8)
        space = exifmod.read_exif(path).get("colorSpace", "")
        lin = colorprof.to_working(arr, icc, space) if arr is not None else None
    except Exception as e:  # noqa: BLE001 - anything odd: the proven sRGB path below
        logger.info("colour-managed decode failed on %s: %s", path.name, e)
        lin = None
    if lin is not None:
        data = np.clip(lin * 65535.0 + 0.5, 0, 65535).astype(np.uint16)
        meta = {"kind": "rgb", "fullSize": [int(data.shape[1]), int(data.shape[0])], "asShot": [1.0, 1.0, 1.0],
                "daylight": [1.0, 1.0, 1.0], **_rec_meta()}
        return data, meta
    from bbc.engines.thumbs import decode
    im = decode(path, 0)
    if im is None:
        raise ValueError("cannot decode image")
    a = np.asarray(im, dtype=np.float32) / 255.0
    lin = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    data = np.clip(lin * 65535.0 + 0.5, 0, 65535).astype(np.uint16)
    meta = {"kind": "rgb", "fullSize": [int(data.shape[1]), int(data.shape[0])], "asShot": [1.0, 1.0, 1.0],
            "daylight": [1.0, 1.0, 1.0], **_rgb_meta()}
    return data, meta


def _rec_meta() -> dict:
    """Data already in linear Rec.2020: identity camera matrix."""
    np = _np()
    xyz_to_rec = np.linalg.inv(np.asarray(REC2020_TO_XYZ))
    return {"camToRec2020": np.eye(3).round(6).tolist(), "xyzToCam": xyz_to_rec.round(6).tolist()}


def _decode_bbdng(path: Path):
    """BagBridge DNG (merges, phase 9): float linear camera RGB. Values above 1 (HDR) are scaled into 16 bit by 2^k
    and meta.exposureBias = k tells the engine to multiply back, so the rest of the pipeline is unchanged."""
    np = _np()
    from bbc.engines import bbdng
    got = bbdng.read(path)
    if got is None:
        return None
    data, meta = got
    hi = float(np.percentile(data[::7, ::7].max(axis=2), 99.99)) if data.size else 1.0
    k = max(0, int(np.ceil(np.log2(max(hi, 1e-6)))))
    out = np.empty(data.shape, dtype=np.uint16)
    scale = 65535.0 / (2 ** k)
    for y0 in range(0, data.shape[0], 512):                  # in strips: no float copy of the whole picture
        out[y0:y0 + 512] = np.clip(data[y0:y0 + 512] * scale + 0.5, 0, 65535).astype(np.uint16)
    keep = {key: meta[key] for key in ("camToRec2020", "xyzToCam", "asShot", "daylight") if key in meta}
    m = {"kind": "raw", "fullSize": [int(out.shape[1]), int(out.shape[0])], "asShot": [1.0, 1.0, 1.0],
         "daylight": [1.0, 1.0, 1.0], **keep, "exposureBias": k, "merge": meta.get("merge", "")}
    return out, m


def decode(path: Path, full: bool) -> Source:
    kind = classify(path.name)
    if kind == "raw" and path.suffix.lower() == ".dng":
        got = _decode_bbdng(path)
        if got is not None:
            data, meta = got
            if not full:
                data = _downscale(data, PREVIEW_SIDE)
            return Source(_np().ascontiguousarray(data), meta)
    if kind == "raw":
        data, meta = _decode_raw(path, half=not full)
    elif kind == "image":
        data, meta = _decode_image(path)
    else:
        raise ValueError("not an image")
    if not full:
        data = _downscale(data, PREVIEW_SIDE)
    data = _np().ascontiguousarray(data)
    return Source(data, meta)


# ------------------------------------------------------------------ cache
class SourceCache:
    def __init__(self, cache_dir: Path):
        self.dir = Path(cache_dir) / "develop3"
        self.dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._keylocks: dict[str, threading.Lock] = collections.defaultdict(threading.Lock)
        self._previews: collections.OrderedDict = collections.OrderedDict()   # key -> Source (max 6)
        self._full: tuple[str, Source] | None = None

    @staticmethod
    def key(path: Path) -> str:
        st = path.stat()
        raw = f"{os.path.normcase(str(path))}|{st.st_mtime_ns}|{st.st_size}|v2"   # v2: colour-managed non-RAW (phase 9)
        return hashlib.sha1(raw.encode("utf-8", "surrogatepass")).hexdigest()

    def preview(self, path: Path) -> Source:
        k = self.key(path)
        with self._keylocks[k]:
            with self._lock:
                if k in self._previews:
                    self._previews.move_to_end(k)
                    return self._previews[k]
            src = self._load_disk(k) or self._store_disk(k, decode(path, full=False))
            with self._lock:
                self._previews[k] = src
                while len(self._previews) > 6:
                    self._previews.popitem(last=False)
            return src

    def full(self, path: Path) -> Source:
        k = self.key(path)
        with self._keylocks["full"]:
            if self._full and self._full[0] == k:
                return self._full[1]
            self._full = None                      # free the previous one before decoding (45 MP ≈ 270 MB)
            src = decode(path, full=True)
            self._full = (k, src)
            return src

    def invalidate(self, path: Path) -> None:
        """Drop the cached develop source of one file (memory and disk) so that it is decoded again (phase 9)."""
        try:
            k = self.key(path)
        except OSError:
            return
        with self._lock:
            self._previews.pop(k, None)
            if self._full and self._full[0] == k:
                self._full = None
        self._file(k).unlink(missing_ok=True)

    def _file(self, k: str) -> Path:
        return self.dir / k[:2] / f"{k}.bdp"

    def _load_disk(self, k: str) -> Source | None:
        f = self._file(k)
        try:
            with open(f, "rb") as fh:
                n = struct.unpack("<I", fh.read(4))[0]
                meta = json.loads(fh.read(n).decode("utf-8"))
                w, h = meta["_w"], meta["_h"]
                np = _np()
                data = np.frombuffer(fh.read(), dtype="<u2").reshape(h, w, 3)
            return Source(data, {k2: v for k2, v in meta.items() if not k2.startswith("_")})
        except (OSError, ValueError, KeyError):
            return None

    def _store_disk(self, k: str, src: Source) -> Source:
        f = self._file(k)
        try:
            f.parent.mkdir(parents=True, exist_ok=True)
            w, h = src.size
            head = json.dumps({**src.meta, "_w": w, "_h": h}).encode("utf-8")
            tmp = f.with_suffix(".tmp")
            with open(tmp, "wb") as fh:
                fh.write(struct.pack("<I", len(head)) + head)
                fh.write(src.data.astype("<u2", copy=False).tobytes())
            os.replace(tmp, f)
        except OSError as e:
            logger.warning("cannot cache develop preview: %s", e)
        return src


def region_bytes(src: Source, x0: int, y0: int, x1: int, y1: int) -> tuple[bytes, list[int]]:
    """Little-endian uint16 RGB bytes of a clamped rectangle → (bytes, [x0, y0, x1, y1])."""
    w, h = src.size
    x0, x1 = max(0, min(w, x0)), max(0, min(w, x1))
    y0, y1 = max(0, min(h, y0)), max(0, min(h, y1))
    if x1 <= x0 or y1 <= y0:
        raise ValueError("empty region")
    part = src.data[y0:y1, x0:x1]
    return _np().ascontiguousarray(part).astype("<u2", copy=False).tobytes(), [x0, y0, x1, y1]


def describe(src: Source) -> dict:
    w, h = src.size
    return {**src.meta, "width": w, "height": h}

