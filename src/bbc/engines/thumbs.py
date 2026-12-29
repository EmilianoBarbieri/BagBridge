"""BagBridge 3 — thumbnail and preview service.

Fixed sizes 256/512/1024 (one decode makes all three) plus a 2048 preview and a full-size preview, cached on disk
under the cache dir (keyed by path + mtime + size), with interactive requests served before background prefetch,
in-flight dedupe, failure memory and size-limited pruning. RAW files use their embedded JPEG (fast); rawpy is the
fallback when no embedded preview is big enough. Colour-managed to sRGB.
(Qwen's task looped without output; written in review, see _dev/REVIEW_LOG.md.)
"""

from __future__ import annotations

import collections
import hashlib
import io
import logging
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from bbc.engines import exif as exifmod
from bbc.engines.filetypes import classify

logger = logging.getLogger("bbc.thumbs")

THUMB_SIZES = (256, 512, 1024)
PREVIEW_SIZE = 2048
_QUALITY = {256: 82, 512: 84, 1024: 86, 2048: 88, "full": 92}
_FAIL_TTL = 600.0


def snap_size(size: int) -> int:
    if size <= 0:
        return 256
    for s in THUMB_SIZES:
        if s >= size:
            return s
    return 1024


# ------------------------------------------------------------------ decoding helpers
def _pil():
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = 400_000_000
    return Image


_TRANSPOSE = {2: ("FLIP_LEFT_RIGHT",), 3: ("ROTATE_180",), 4: ("FLIP_TOP_BOTTOM",), 5: ("TRANSPOSE",),
              6: ("ROTATE_270",), 7: ("TRANSVERSE",), 8: ("ROTATE_90",)}


def _apply_orientation(im, o: int):
    Image = _pil()
    for op in _TRANSPOSE.get(int(o or 1), ()):
        im = im.transpose(getattr(Image.Transpose, op))
    return im


_P3 = None


def _p3_profile() -> bytes:
    global _P3
    if _P3 is None:
        from bbc.engines import icc as iccmod
        _P3 = iccmod.profile("p3")
    return _P3


def _to_srgb_rgb(im, exif_space: str = ""):
    """Any Pillow image → 8-bit RGB ready for display (phase 9: colour managed).
    sRGB sources stay sRGB (untagged, as browsers assume). Wider sources — an embedded non-sRGB profile, or Adobe RGB
    declared only in EXIF — become Display P3 with the profile embedded: the browser maps it to the screen, so a
    wide-gamut monitor shows the extra colours and an sRGB monitor still gets a correct conversion."""
    Image = _pil()
    from bbc.engines import colorprof
    icc = im.info.get("icc_profile")
    if not icc and exif_space == "adobe":
        from bbc.engines import icc as iccmod
        icc = iccmod.profile("adobe")
    mode = im.mode
    if mode in ("I;16", "I;16B", "I;16L", "I"):
        im = im.point(lambda v: v / 256).convert("L")
    elif mode == "F":
        im = im.point(lambda v: max(0.0, min(1.0, v)) * 255).convert("L")
    if im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info):
        im = im.convert("RGBA")
        bg = Image.new("RGBA", im.size, (128, 128, 128, 255))
        im = Image.alpha_composite(bg, im)
    wide = bool(icc) and not colorprof.is_srgb_profile(icc)
    if icc and im.mode in ("RGB", "RGBA", "CMYK", "L"):
        try:
            from PIL import ImageCms
            src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            if wide and im.mode != "CMYK":
                dst = ImageCms.ImageCmsProfile(io.BytesIO(_p3_profile()))
                im = ImageCms.profileToProfile(im if im.mode != "RGBA" else im.convert("RGB"), src, dst, outputMode="RGB")
                im.info["icc_profile"] = _p3_profile()
            else:
                im = ImageCms.profileToProfile(im if im.mode != "RGBA" else im.convert("RGB"), src,
                                               ImageCms.createProfile("sRGB"), outputMode="RGB")
                im.info.pop("icc_profile", None)
        except Exception:  # noqa: BLE001 - a broken profile only costs colour accuracy
            im.info.pop("icc_profile", None)
    if im.mode != "RGB":
        keep = im.info.get("icc_profile")
        im = im.convert("RGB")
        if keep:
            im.info["icc_profile"] = keep
    return im


def _open_jpeg_bytes(data: bytes, target: int, fallback_orientation: int, exif_space: str = ""):
    Image = _pil()
    im = Image.open(io.BytesIO(data))
    if target:
        im.draft("RGB", (target, target))
    o = 1
    try:
        o = int(im.getexif().get(0x0112) or 1)
    except Exception:  # noqa: BLE001
        o = 1
    im.load()
    im = _apply_orientation(im, o if o != 1 else fallback_orientation)
    return _to_srgb_rgb(im, exif_space)


def _decode_raw(path: Path, target: int):
    if path.suffix.lower() == ".dng":
        from bbc.engines import bbdng           # merged pictures saved by BagBridge (phase 9): read directly
        if bbdng.read_meta(path) is not None:
            return bbdng.preview_image(path, target)
    want = target // 2 if target else 0
    data = exifmod.read_embedded_jpeg(path, min_long_side=want)
    ex = exifmod.read_exif(path)
    orient, space = ex["orientation"], ex.get("colorSpace", "")
    if data:
        return _open_jpeg_bytes(data, target, orient, space)
    try:
        import rawpy
        Image = _pil()
        with rawpy.imread(str(path)) as raw:
            rgb = raw.postprocess(half_size=True, use_camera_wb=True, no_auto_bright=False, output_bps=8)
        return Image.fromarray(rgb)
    except ImportError:
        pass
    except Exception as e:  # noqa: BLE001
        logger.debug("rawpy failed on %s: %s", path, e)
    data = exifmod.read_embedded_jpeg(path, 0)
    return _open_jpeg_bytes(data, target, orient, space) if data else None


def _decode_image(path: Path, target: int):
    Image = _pil()
    if path.suffix.lower() in (".heic", ".heif", ".avif"):
        try:
            import pillow_heif
            pillow_heif.register_heif_opener()
        except ImportError:
            pass
    from PIL import ImageOps
    im = Image.open(path)
    if getattr(im, "n_frames", 1) > 1:
        im.seek(0)
    if target and im.format == "JPEG":
        im.draft("RGB", (target, target))
    icc = im.info.get("icc_profile")
    im = ImageOps.exif_transpose(im)
    if icc and "icc_profile" not in im.info:
        im.info["icc_profile"] = icc
    return _to_srgb_rgb(im, exifmod.read_exif(path).get("colorSpace", "") if not icc else "")


def _decode_quicklook(path: Path, target: int):
    if sys.platform != "darwin":
        return None
    Image = _pil()
    tmp = tempfile.mkdtemp(prefix="bbc-ql-")
    try:
        subprocess.run(["qlmanage", "-t", "-s", str(target or 1024), "-o", tmp, str(path)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20, check=False)
        out = Path(tmp) / (path.name + ".png")
        if not out.is_file():
            return None
        with Image.open(out) as im:
            im.load()
            return _to_srgb_rgb(im)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _decode_pxbag(path: Path, target: int):
    """PixelBAG project: the composite thumbnail stored in the archive (≤ 1024 px, document profile embedded)."""
    import zipfile
    Image = _pil()
    try:
        with zipfile.ZipFile(path) as z:
            data = z.read("thumbnail.png")
    except (KeyError, OSError, zipfile.BadZipFile):
        return None
    im = Image.open(io.BytesIO(data))
    im.load()
    return _to_srgb_rgb(im)


def decode(path: Path, target: int):
    """Decode `path` at about `target` px on the long side (0 = full size). None when not possible."""
    if path.suffix.lower() == ".pxbag":
        return _decode_pxbag(path, target)
    kind = classify(path.name)
    if kind == "raw":
        return _decode_raw(path, target)
    if kind == "image":
        try:
            return _decode_image(path, target)
        except Exception:  # noqa: BLE001 - e.g. 16-bit or CMYK PSD that Pillow cannot read: the system previewer can
            if path.suffix.lower() in (".psd", ".psb"):
                return _decode_quicklook(path, target)
            raise
    if kind in ("video", "pdf", "other"):
        return _decode_quicklook(path, target)
    return None


def _encode(im, q: int) -> bytes:
    buf = io.BytesIO()
    icc = im.info.get("icc_profile")          # Display P3 for wide-gamut sources (phase 9), none for sRGB
    if icc:
        im.save(buf, "JPEG", quality=q, optimize=False, progressive=False, icc_profile=icc)
    else:
        im.save(buf, "JPEG", quality=q, optimize=False, progressive=False)
    return buf.getvalue()


def _fit(im, size: int):
    if max(im.size) > size:
        im = im.copy()
        im.thumbnail((size, size), _pil().Resampling.LANCZOS, reducing_gap=3.0)
    return im


# ------------------------------------------------------------------ service
class ThumbService:
    def __init__(self, cache_dir: Path, limit_mb: int = 2048):
        self.root = Path(cache_dir) / "thumbs3"
        self.root.mkdir(parents=True, exist_ok=True)
        self.limit = max(64, int(limit_mb)) * 1024 * 1024
        n = max(2, min(4, (os.cpu_count() or 4) // 2))
        self._sem = threading.BoundedSemaphore(n)
        self._lock = threading.Lock()
        self._inflight: dict[str, threading.Event] = {}
        self._failed: dict[str, float] = {}
        self._interactive = 0
        self._written_since_prune = 0
        self._pruning = False
        self._queue: collections.deque = collections.deque()
        self._gen = 0
        self._prefetch_size = 256
        self._qcond = threading.Condition()
        self._regen_file = self.root / "regen.json"
        try:
            self._regen: dict[str, float] = json.loads(self._regen_file.read_text("utf-8"))
        except (OSError, ValueError):
            self._regen = {}
        threading.Thread(target=self._prefetch_worker, name="bbc-thumb-prefetch", daemon=True).start()

    # ---------------- cache paths
    def _key(self, path: Path) -> str | None:
        try:
            st = path.stat()
        except OSError:
            return None
        raw = f"{os.path.normcase(str(path))}|{st.st_mtime_ns}|{st.st_size}|cm2"   # cm2: colour-managed previews (phase 9)
        return hashlib.sha1(raw.encode("utf-8", "surrogatepass")).hexdigest()

    def _file(self, key: str, size) -> Path:
        return self.root / key[:2] / f"{key}_{size}.jpg"

    def _read_cached(self, f: Path) -> bytes | None:
        try:
            st = f.stat()
            if st.st_size < 100:
                return None
            data = f.read_bytes()
            if time.time() - st.st_mtime > 86400:
                os.utime(f, None)
            return data
        except OSError:
            return None

    def _write(self, f: Path, data: bytes) -> None:
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f.name + f".{threading.get_ident()}.tmp")
        tmp.write_bytes(data)
        os.replace(tmp, f)
        with self._lock:
            self._written_since_prune += 1
            due = self._written_since_prune >= 400 and not self._pruning
        if due:
            self.start_maintenance()

    # ---------------- rendering with dedupe
    def _render(self, path: Path, key: str, group: str, wanted, interactive: bool) -> bytes | None:
        f = self._file(key, wanted)
        data = self._read_cached(f)
        if data:
            return data
        fk = f"{key}:{group}"
        with self._lock:
            t = self._failed.get(fk)
            if t and time.time() - t < _FAIL_TTL:
                return None
            ev = self._inflight.get(fk)
            owner = ev is None
            if owner:
                ev = self._inflight[fk] = threading.Event()
        if not owner:
            ev.wait(60)
            return self._read_cached(f)
        try:
            if interactive:
                with self._lock:
                    self._interactive += 1
            try:
                with self._sem:
                    self._produce(path, key, group)
            finally:
                if interactive:
                    with self._lock:
                        self._interactive -= 1
            data = self._read_cached(f)
            if data is None and group != "full":
                raise RuntimeError("nothing produced")
            return data
        except Exception as e:  # noqa: BLE001 - one bad file never breaks the browser
            with self._lock:
                self._failed[fk] = time.time()
            logger.warning("no thumbnail for %s (%s)", path, e)
            return None
        finally:
            with self._lock:
                self._inflight.pop(fk, None)
            ev.set()

    def _produce(self, path: Path, key: str, group: str) -> None:
        if group == "t":
            im = decode(path, 1024)
            if im is None:
                raise RuntimeError("cannot decode")
            for s in (1024, 512, 256):
                im = _fit(im, s)
                self._write(self._file(key, s), _encode(im, _QUALITY[s]))
        elif group == "2048":
            im = decode(path, PREVIEW_SIZE)
            if im is None:
                raise RuntimeError("cannot decode")
            self._write(self._file(key, 2048), _encode(_fit(im, PREVIEW_SIZE), _QUALITY[2048]))
        else:
            kind = classify(path.name)
            if kind == "raw":
                data = exifmod.read_embedded_jpeg(path, 0)
                if data:
                    orient = exifmod.read_exif(path)["orientation"]
                    im = _pil().open(io.BytesIO(data))
                    own = int(im.getexif().get(0x0112) or 1)
                    icc = im.info.get("icc_profile")
                    adobe = exifmod.read_exif(path).get("colorSpace") == "adobe"
                    if (own if own != 1 else orient) == 1 and not icc and not adobe:
                        self._write(self._file(key, "full"), data)          # passthrough, no re-encode
                        return
            im = decode(path, 0)
            if im is None:
                raise RuntimeError("cannot decode")
            self._write(self._file(key, "full"), _encode(im, _QUALITY["full"]))

    # ---------------- public API
    def get_thumb(self, path: Path, size: int) -> bytes | None:
        size = snap_size(size)
        key = self._key(path)
        if key is None or path.is_dir():
            return None
        return self._render(path, key, "t", size, True)

    def get_preview(self, path: Path, full: bool = False) -> bytes | None:
        key = self._key(path)
        if key is None or path.is_dir():
            return None
        if full and path.suffix.lower() in (".jpg", ".jpeg"):
            try:
                ex = exifmod.read_exif(path)
                # the original JPEG is already the best preview — unless it is Adobe RGB declared only in EXIF
                # (no embedded profile: the browser would show it as sRGB, too dull)
                if ex["orientation"] == 1 and ex.get("colorSpace") != "adobe":
                    return path.read_bytes()
            except OSError:
                return None
        return self._render(path, key, "full" if full else "2048", "full" if full else 2048, True)

    def prefetch(self, paths: list[Path], size: int) -> int:
        with self._qcond:
            self._gen += 1
            self._prefetch_size = snap_size(size)
            self._queue = collections.deque(paths[:2000])
            self._qcond.notify()
            return len(self._queue)

    def _prefetch_worker(self) -> None:
        while True:
            with self._qcond:
                while not self._queue:
                    self._qcond.wait()
                path = self._queue.popleft()
                gen, size = self._gen, self._prefetch_size
            while True:                                     # interactive requests first
                with self._lock:
                    busy = self._interactive > 0
                if not busy:
                    break
                time.sleep(0.05)
            if gen != self._gen:
                continue
            try:
                key = self._key(path)
                if key and not path.is_dir() and not self._file(key, size).is_file():
                    if classify(path.name) in ("raw", "image"):
                        self._render(path, key, "t", size, False)
            except Exception:  # noqa: BLE001
                logger.debug("prefetch failed for %s", path)

    def stats(self) -> dict:
        files = total = 0
        for dirpath, _d, names in os.walk(self.root):
            for n in names:
                try:
                    total += os.path.getsize(os.path.join(dirpath, n))
                    files += 1
                except OSError:
                    pass
        return {"files": files, "bytes": total, "limitMB": self.limit // (1024 * 1024)}

    def regen_time(self, path) -> float:
        """When the previews of this file were last regenerated (0 = never): part of the client cache buster, so that
        the browser never shows a picture cached before the regeneration."""
        return self._regen.get(os.path.normcase(str(path)), 0.0)

    def mark_regenerated(self, paths) -> float:
        now = time.time()
        with self._lock:
            for p in paths:
                self._regen[os.path.normcase(str(p))] = now
            if len(self._regen) > 20000:          # keep the newest
                self._regen = dict(sorted(self._regen.items(), key=lambda kv: kv[1])[-20000:])
            data = json.dumps(self._regen)
        try:
            tmp = self._regen_file.with_suffix(".tmp")
            tmp.write_text(data, "utf-8")
            os.replace(tmp, self._regen_file)
        except OSError as e:
            logger.warning("cannot save regen.json: %s", e)
        return now

    def invalidate(self, path: Path) -> int:
        """Forget every cached size of one file and its remembered failures (Regenerate previews, phase 9)."""
        key = self._key(path)
        if not key:
            return 0
        n = 0
        with self._lock:
            for f in (self.root / key[:2]).glob(f"{key}_*.jpg"):
                try:
                    f.unlink()
                    n += 1
                except OSError:
                    pass
            for fk in [k for k in self._failed if k.startswith(key + ":")]:
                self._failed.pop(fk, None)
        return n

    def clear(self) -> None:
        with self._lock:
            for child in list(self.root.iterdir()) if self.root.exists() else []:
                shutil.rmtree(child, ignore_errors=True) if child.is_dir() else child.unlink(missing_ok=True)
            self._failed.clear()

    def set_limit(self, limit_mb: int) -> None:
        self.limit = max(64, int(limit_mb)) * 1024 * 1024

    def start_maintenance(self) -> None:
        with self._lock:
            if self._pruning:
                return
            self._pruning = True
            self._written_since_prune = 0
        threading.Thread(target=self._prune, name="bbc-thumb-prune", daemon=True).start()

    def _prune(self) -> None:
        try:
            entries = []
            total = 0
            for dirpath, _d, names in os.walk(self.root):
                for n in names:
                    p = os.path.join(dirpath, n)
                    try:
                        st = os.stat(p)
                    except OSError:
                        continue
                    if n.endswith(".tmp") and time.time() - st.st_mtime > 3600:
                        os.unlink(p)
                        continue
                    entries.append((st.st_mtime, st.st_size, p))
                    total += st.st_size
            if total <= self.limit:
                return
            goal = self.limit * 0.8
            for _mt, size, p in sorted(entries):
                try:
                    os.unlink(p)
                    total -= size
                except OSError:
                    continue
                if total <= goal:
                    break
            logger.info("thumbnail cache pruned to %.0f MB", total / 1048576)
        finally:
            with self._lock:
                self._pruning = False
