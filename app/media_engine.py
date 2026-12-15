#!/usr/bin/env python3
"""
BagBridge — Motore Anteprime & Miniature Multi-Formato ad Alte Prestazioni.
Supporta:
  - Raster: JPG, PNG, WebP, TIFF (anche 16-bit), BMP, GIF, ICO, TGA, PSD/PSB, HEIC/HEIF, AVIF, SVG
  - RAW fotografici: CR2, CR3, NEF, NRW, ARW, SR2, DNG, ORF, RW2, RAF, PEF, SRW, 3FR, IIQ, MRW, X3F
    (estrazione ultraveloce preview JPEG incorporata + LibRaw/rawpy se presente + fallback OS nativo)
  - 3D / HDR: Radiance .HDR (tone-mapping integrato), .EXR
  - Video: MP4, MOV, M4V, MKV, WEBM, AVI, WMV (streaming HTTP Range + thumbnail nativa Windows/macOS/ffmpeg)
  - Audio: MP3, WAV, FLAC, M4A, AAC, OGG, AIFF
  - PDF: pypdfium2 + fallback Windows Shell / macOS QuickLook
  - Cache locale su disco veloce per percorsi di rete / NAS / SMB
"""

from __future__ import annotations

import hashlib
import io
import math
import os
import platform
import shutil
import struct
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

# Limita la concorrenza di decodifica miniature pesanti (evita saturazione CPU/GIL durante lo scroll veloce)
_THUMB_WORKERS = max(4, min(8, os.cpu_count() or 4))
_THUMB_SEM = threading.BoundedSemaphore(_THUMB_WORKERS)
_GPU_INFO_CACHE: dict[str, Any] | None = None


def get_gpu_info() -> dict[str, Any]:
    """Rileva la GPU del sistema per informare l'utente sull'accelerazione hardware attiva."""
    global _GPU_INFO_CACHE
    if _GPU_INFO_CACHE is not None:
        return _GPU_INFO_CACHE
    info: dict[str, Any] = {
        "name": "",
        "uiAccelerated": True,
        "thumbEngine": "CPU ottimizzato (libjpeg-turbo draft + cache GPU Windows Shell)" if platform.system() == "Windows" else "CPU ottimizzato + QuickLook",
    }
    try:
        sys_name = platform.system()
        if sys_name == "Windows":
            res = subprocess.run(
                ["powershell.exe", "-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name)"],
                capture_output=True, text=True, timeout=3,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                info["name"] = res.stdout.strip().splitlines()[0].strip()
        elif sys_name == "Darwin":
            res = subprocess.run(["system_profiler", "SPDisplaysDataType"], capture_output=True, text=True, timeout=3, check=False)
            for line in res.stdout.splitlines():
                if "Chipset Model:" in line:
                    info["name"] = line.split(":", 1)[1].strip()
                    break
    except Exception:
        pass
    _GPU_INFO_CACHE = info
    return info

# Registra automaticamente HEIC/HEIF/AVIF se pillow-heif è disponibile
try:
    import pillow_heif  # type: ignore

    pillow_heif.register_heif_opener()
except Exception:
    pass

IMAGE_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".gif",
    ".ico", ".tga", ".psd", ".psb", ".heic", ".heif", ".avif", ".svg",
    ".dds", ".ppm", ".pgm", ".pbm", ".jfif", ".jp2",
}

RAW_EXTS = {
    ".cr2", ".cr3", ".nef", ".nrw", ".arw", ".sr2", ".srf", ".dng",
    ".orf", ".rw2", ".raf", ".pef", ".srw", ".3fr", ".fff", ".iiq",
    ".mrw", ".x3f", ".erf", ".mef", ".mos", ".kdc", ".dcr", ".rwl",
}

HDR_EXTS = {".hdr", ".exr"}

VIDEO_EXTS = {
    ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".wmv",
    ".mpg", ".mpeg", ".ogv", ".mts", ".m2ts", ".flv", ".3gp",
}

AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".aiff", ".aif", ".wma", ".opus"}

PDF_EXTS = {".pdf"}

MODEL3D_EXTS = {".blend", ".obj", ".fbx", ".stl", ".glb", ".gltf", ".usdz", ".usd", ".c4d", ".max", ".3ds", ".dae", ".abc"}

# File/cartelle di servizio e sidecar nascosti nella vista principale (visibili in Finder/Esplora stile Capture One)
HIDDEN_SIDECAR_EXTS = {".xmp"}
HIDDEN_SIDECAR_DIRS = {"bagbridge"}
HIDDEN_FILENAMES = {
    ".ds_store", "thumbs.db", "desktop.ini", ".bagbridge_folder.json",
    ".bridgesort", ".bridgecache", ".bridgecachet",
}


def classify_path(path: Path) -> str:
    if path.is_dir():
        return "folder"
    ext = path.suffix.lower()
    if ext in RAW_EXTS:
        return "raw"
    if ext in IMAGE_EXTS:
        return "image"
    if ext in HDR_EXTS:
        return "hdr"
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in PDF_EXTS:
        return "pdf"
    if ext in MODEL3D_EXTS:
        return "model3d"
    return "other"


def is_hidden_entry(name: str, show_hidden: bool = False) -> bool:
    low = name.lower()
    if low in HIDDEN_FILENAMES or name.startswith("._") or name.startswith(".bagbridge_"):
        return True
    if not show_hidden:
        if name.startswith("."):
            return True
        if low in HIDDEN_SIDECAR_DIRS:
            return True
        if low.endswith(".bagdev.json"):
            return True
        if Path(name).suffix.lower() in HIDDEN_SIDECAR_EXTS:
            return True
    return False


# ==============================================================================
# CONVERSIONE PIL IMMAGINI (INCLUSI TIFF 16-BIT, CMYK, RGBA)
# ==============================================================================

def _normalize_pil_to_rgb(im):
    from PIL import Image, ImageOps

    try:
        im = ImageOps.exif_transpose(im)
    except Exception:
        pass

    if im.mode in ("I;16", "I;16B", "I;16L", "I;16N", "I"):
        # Normalizza TIFF 16-bit / 32-bit in 8-bit senza perdere contrasto
        try:
            lo, hi = im.getextrema()
            span = max(1, (hi - lo))
            im = im.point(lambda p: int(max(0, min(255, ((p - lo) * 255) / span))), mode="L")
        except Exception:
            im = im.convert("L")
    elif im.mode == "F":
        try:
            lo, hi = im.getextrema()
            span = max(1e-6, hi - lo)
            im = im.point(lambda p: max(0.0, min(255.0, ((p - lo) / span) * 255.0))).convert("L")
        except Exception:
            im = im.convert("L")

    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        rgba = im.convert("RGBA")
        # Sfondo scuro neutro studio per trasparenze PNG/PSD/WebP
        bg = Image.new("RGBA", rgba.size, (26, 26, 30, 255))
        bg.alpha_composite(rgba)
        return bg.convert("RGB")

    icc_raw = getattr(im, "info", {}).get("icc_profile")
    rgb_im = im.convert("RGB") if im.mode != "RGB" else im
    if icc_raw:
        try:
            from PIL import ImageCms
            src_p = ImageCms.ImageCmsProfile(io.BytesIO(icc_raw))
            dst_p = ImageCms.createProfile("sRGB")
            rgb_im = ImageCms.profileToProfile(rgb_im, src_p, dst_p, outputMode="RGB")
        except Exception:
            pass
    return rgb_im


def _pil_to_jpeg_bytes(im, max_size: int, quality: int = 86) -> bytes:
    from PIL import Image

    # Accelerazione libjpeg-turbo: decodifica parziale DCT (5-10x più veloce su foto da 24-60 MP!)
    if getattr(im, "format", None) == "JPEG":
        try:
            im.draft("RGB", (max_size * 2, max_size * 2))
        except Exception:
            pass

    rgb = _normalize_pil_to_rgb(im)
    # Per le miniature in griglia (<=420px) BILINEAR è 3-4x più rapido di LANCZOS con nitidezza eccellente
    resample = Image.Resampling.BILINEAR if max_size <= 420 else Image.Resampling.LANCZOS
    rgb.thumbnail((max_size, max_size), resample)
    buf = io.BytesIO()
    rgb.save(buf, format="JPEG", quality=quality, optimize=(max_size > 420))
    return buf.getvalue()


# ==============================================================================
# ESTRATTORE ULTRAVELOCE PREVIEW JPEG INCORPORATA NEI RAW (CR2/CR3/NEF/ARW/DNG/RAF/ORF/RW2)
# ==============================================================================

def _extract_largest_embedded_jpeg(path: Path, max_scan_bytes: int = 24 * 1024 * 1024) -> bytes | None:
    """
    Estrae la preview JPEG incorporata di risoluzione maggiore dentro un file RAW
    (stessa tecnica di Adobe Bridge / Photo Mechanic: ~5ms invece di 1.5s!).
    """
    try:
        size = path.stat().st_size
        with path.open("rb") as fh:
            data = fh.read(min(size, max_scan_bytes))
    except OSError:
        return None

    best: bytes | None = None
    pos = 0
    n = len(data)
    found_count = 0

    while pos < n and found_count < 12:
        start = data.find(b"\xff\xd8\xff", pos)
        if start < 0:
            break
        # Verifica che il quarto byte sia un marker JPEG plausibile (E0..EF, DB, C0, C4)
        if start + 3 >= n:
            break
        m4 = data[start + 3]
        if m4 not in (0xE0, 0xE1, 0xE2, 0xDB, 0xC0, 0xC2, 0xC4, 0xFE):
            pos = start + 3
            continue

        # Cerca fine immagine EOI (\xff\xd9) — per preview embedded è tipicamente tra 10 KB e 8 MB
        search_end = min(n, start + 10 * 1024 * 1024)
        eoi = data.find(b"\xff\xd9", start + 256, search_end)
        if eoi < 0:
            pos = start + 3
            continue

        cand = data[start : eoi + 2]
        if len(cand) >= 4096:
            # Convalida rapidamente con Pillow se disponibile, altrimenti accetta il candidato più grande valido
            try:
                from PIL import Image

                with Image.open(io.BytesIO(cand)) as test_im:
                    w, h = test_im.size
                    if w >= 120 and h >= 120:
                        found_count += 1
                        if best is None or len(cand) > len(best):
                            best = cand
            except ImportError:
                found_count += 1
                if best is None or len(cand) > len(best):
                    best = cand
            except Exception:
                pass
        pos = eoi + 2

    return best


def _render_raw_image(path: Path, max_size: int) -> bytes | None:
    try:
        from PIL import Image
    except ImportError:
        Image = None  # type: ignore

    # 1. Prova rawpy.extract_thumb() se installato (preciso e velocissimo)
    if Image is not None:
        try:
            import rawpy  # type: ignore

            with rawpy.imread(str(path)) as raw:
                try:
                    thumb = raw.extract_thumb()
                    if thumb.format == rawpy.ThumbFormat.JPEG:
                        with Image.open(io.BytesIO(thumb.data)) as im:
                            return _pil_to_jpeg_bytes(im, max_size)
                    elif thumb.format == rawpy.ThumbFormat.BITMAP:
                        im = Image.fromarray(thumb.data)
                        return _pil_to_jpeg_bytes(im, max_size)
                except Exception:
                    pass
                rgb_arr = raw.postprocess(half_size=(max_size <= 640), use_camera_wb=True, no_auto_bright=False)
                im = Image.fromarray(rgb_arr)
                return _pil_to_jpeg_bytes(im, max_size)
        except ImportError:
            pass
        except Exception:
            pass

    # 2. Su macOS senza Pillow: ImageIO via sips decodifica nativamente CR2/CR3/NEF/ARW/DNG/RAF/ORF
    if platform.system() == "Darwin" and Image is None:
        sips_jpg = _macos_sips_jpeg(path, max_size, quality=86 if max_size >= 1000 else 80)
        if sips_jpg:
            return sips_jpg

    # 3. Estrattore puro Python embedded JPEG (funziona su CR2/CR3/NEF/ARW/DNG/RAF/ORF/RW2)
    embedded = _extract_largest_embedded_jpeg(path)
    if embedded:
        if Image is not None:
            try:
                with Image.open(io.BytesIO(embedded)) as im:
                    return _pil_to_jpeg_bytes(im, max_size)
            except Exception:
                pass
        else:
            return embedded

    # 4. Fallback nativo OS (macOS QuickLook / Windows Shell)
    return _os_native_thumbnail(path, max_size)


# ==============================================================================
# DECODER RADIANCE .HDR (RGBE) + TONE MAPPING REINHARD
# ==============================================================================

def _render_radiance_hdr(path: Path, max_size: int) -> bytes | None:
    try:
        from PIL import Image

        with path.open("rb") as fh:
            raw = fh.read()
        # Trova fine header (riga vuota)
        idx = raw.find(b"\n\n")
        if idx < 0:
            idx = raw.find(b"\r\n\r\n")
            if idx < 0:
                return None
            pos = idx + 4
        else:
            pos = idx + 2

        nl = raw.find(b"\n", pos)
        if nl < 0:
            return None
        res_line = raw[pos:nl].decode("ascii", errors="ignore").strip()
        parts = res_line.split()
        if len(parts) != 4:
            return None
        height = int(parts[1])
        width = int(parts[3])
        if width <= 0 or height <= 0 or width > 16384 or height > 16384:
            return None

        pos = nl + 1
        out_rgb = bytearray(width * height * 3)
        scanline = bytearray(width * 4)

        for y in range(height):
            if pos + 4 > len(raw):
                break
            b0, b1, b2, b3 = raw[pos], raw[pos + 1], raw[pos + 2], raw[pos + 3]
            if b0 == 2 and b1 == 2 and ((b2 << 8) | b3) == width:
                pos += 4
                for ch in range(4):
                    x = 0
                    while x < width and pos < len(raw):
                        code = raw[pos]
                        pos += 1
                        if code > 128:
                            run = code - 128
                            val = raw[pos]
                            pos += 1
                            end_x = min(width, x + run)
                            for k in range(x, end_x):
                                scanline[k * 4 + ch] = val
                            x = end_x
                        else:
                            run = code
                            end_x = min(width, x + run)
                            for k in range(x, end_x):
                                scanline[k * 4 + ch] = raw[pos]
                                pos += 1
                            x = end_x
            else:
                nbytes = width * 4
                scanline[:] = raw[pos : pos + nbytes]
                pos += nbytes

            row_off = y * width * 3
            for x in range(width):
                e = scanline[x * 4 + 3]
                if e == 0:
                    continue
                scale = math.ldexp(1.0, e - 136)
                r = scanline[x * 4] * scale
                g = scanline[x * 4 + 1] * scale
                b = scanline[x * 4 + 2] * scale
                # Reinhard tone mapping + gamma 2.2
                out_rgb[row_off + x * 3] = int(min(255, max(0, ((r / (1.0 + r)) ** (1.0 / 2.2)) * 255)))
                out_rgb[row_off + x * 3 + 1] = int(min(255, max(0, ((g / (1.0 + g)) ** (1.0 / 2.2)) * 255)))
                out_rgb[row_off + x * 3 + 2] = int(min(255, max(0, ((b / (1.0 + b)) ** (1.0 / 2.2)) * 255)))

        im = Image.frombytes("RGB", (width, height), bytes(out_rgb))
        return _pil_to_jpeg_bytes(im, max_size)
    except Exception:
        return None


# ==============================================================================
# PDF & VIDEO & FALLBACK NATIVO OS (WINDOWS IShellItemImageFactory / macOS qlmanage)
# ==============================================================================

def _render_pdf(path: Path, max_size: int) -> bytes | None:
    try:
        import pypdfium2 as pdfium  # type: ignore

        doc = pdfium.PdfDocument(str(path))
        try:
            if len(doc) == 0:
                return None
            page = doc[0]
            w, h = page.get_size()
            scale = max_size / max(1.0, max(w, h))
            scale = max(0.3, min(3.0, scale))
            bitmap = page.render(scale=scale)
            pil_img = bitmap.to_pil()
            return _pil_to_jpeg_bytes(pil_img, max_size)
        finally:
            doc.close()
    except ImportError:
        pass
    except Exception:
        pass

    return _os_native_thumbnail(path, max_size)


def _render_video_ffmpeg(path: Path, max_size: int) -> bytes | None:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None
    try:
        from PIL import Image

        cmd = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            "00:00:01",
            "-i",
            str(path),
            "-frames:v",
            "1",
            "-vf",
            f"scale={max_size}:{max_size}:force_original_aspect_ratio=decrease",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-",
        ]
        res = subprocess.run(
            cmd,
            capture_output=True,
            timeout=10,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            check=False,
        )
        if res.returncode == 0 and res.stdout:
            with Image.open(io.BytesIO(res.stdout)) as im:
                return _pil_to_jpeg_bytes(im, max_size)
    except Exception:
        pass
    return None


def _windows_shell_bitmap(path: Path, max_size: int, flags: int, preserve_alpha: bool = False) -> bytes | None:
    """
    Usa Windows Shell IShellItemImageFactory nativo (COM via ctypes, zero dipendenze esterne!).
    flags:
      - 0x08 | 0x01 (SIIGBF_THUMBNAILONLY | BIGGERSIZEOK) -> miniatura contenuto (video/PDF/RAW)
      - 0x04 | 0x01 (SIIGBF_ICONONLY | BIGGERSIZEOK)      -> icona originale di sistema Windows 11 (trasparente!)
    """
    if platform.system() != "Windows":
        return None
    try:
        import ctypes
        from ctypes import POINTER, Structure, byref, c_int, c_uint, c_void_p, c_wchar_p, sizeof
        from PIL import Image

        class GUID(Structure):
            _fields_ = [
                ("Data1", ctypes.c_ulong),
                ("Data2", ctypes.c_ushort),
                ("Data3", ctypes.c_ushort),
                ("Data4", ctypes.c_ubyte * 8),
            ]

        class BITMAP(Structure):
            _fields_ = [
                ("bmType", ctypes.c_long),
                ("bmWidth", ctypes.c_long),
                ("bmHeight", ctypes.c_long),
                ("bmWidthBytes", ctypes.c_long),
                ("bmPlanes", ctypes.c_ushort),
                ("bmBitsPixel", ctypes.c_ushort),
                ("bmBits", c_void_p),
            ]

        class BITMAPINFOHEADER(Structure):
            _fields_ = [
                ("biSize", ctypes.c_uint32),
                ("biWidth", ctypes.c_int32),
                ("biHeight", ctypes.c_int32),
                ("biPlanes", ctypes.c_uint16),
                ("biBitCount", ctypes.c_uint16),
                ("biCompression", ctypes.c_uint32),
                ("biSizeImage", ctypes.c_uint32),
                ("biXPelsPerMeter", ctypes.c_int32),
                ("biYPelsPerMeter", ctypes.c_int32),
                ("biClrUsed", ctypes.c_uint32),
                ("biClrImportant", ctypes.c_uint32),
            ]

        ole32 = ctypes.windll.ole32
        shell32 = ctypes.windll.shell32
        gdi32 = ctypes.windll.gdi32
        user32 = ctypes.windll.user32

        ole32.CoInitializeEx(None, 0x2)

        iid = GUID(
            0xBCC18B79,
            0xBA16,
            0x442F,
            (ctypes.c_ubyte * 8)(0x80, 0xC4, 0x8A, 0x59, 0xC3, 0x0C, 0x46, 0x3B),
        )

        shell32.SHCreateItemFromParsingName.argtypes = [c_wchar_p, c_void_p, POINTER(GUID), POINTER(c_void_p)]
        shell32.SHCreateItemFromParsingName.restype = ctypes.c_long

        factory_ptr = c_void_p()
        hr = shell32.SHCreateItemFromParsingName(str(path), None, byref(iid), byref(factory_ptr))
        if hr != 0 or not factory_ptr.value:
            return None

        hbitmap = c_void_p()
        try:
            vtable = ctypes.cast(factory_ptr, POINTER(POINTER(c_void_p))).contents
            GetImageType = ctypes.WINFUNCTYPE(ctypes.c_long, c_void_p, ctypes.c_uint64, c_int, POINTER(c_void_p))
            get_image = GetImageType(vtable[3])

            sz_dim = max(32, min(512, int(max_size)))
            size_packed = (sz_dim & 0xFFFFFFFF) | ((sz_dim & 0xFFFFFFFF) << 32)
            hr = get_image(factory_ptr, size_packed, flags, byref(hbitmap))
            if hr != 0 or not hbitmap.value:
                return None

            bm = BITMAP()
            gdi32.GetObjectW.argtypes = [c_void_p, c_int, c_void_p]
            if not gdi32.GetObjectW(hbitmap, sizeof(bm), byref(bm)):
                return None

            w, h = int(bm.bmWidth), int(bm.bmHeight)
            if w <= 0 or h <= 0:
                return None

            bmi = BITMAPINFOHEADER()
            bmi.biSize = sizeof(BITMAPINFOHEADER)
            bmi.biWidth = w
            bmi.biHeight = -h
            bmi.biPlanes = 1
            bmi.biBitCount = 32
            bmi.biCompression = 0

            buf = ctypes.create_string_buffer(w * h * 4)
            hdc = user32.GetDC(None)
            try:
                gdi32.GetDIBits.argtypes = [c_void_p, c_void_p, c_uint, c_uint, c_void_p, c_void_p, c_uint]
                lines = gdi32.GetDIBits(hdc, hbitmap, 0, h, buf, byref(bmi), 0)
            finally:
                user32.ReleaseDC(None, hdc)

            if lines <= 0:
                return None

            im = Image.frombuffer("RGBA", (w, h), buf.raw, "raw", "BGRA", 0, 1).copy()
            if preserve_alpha:
                # Alcune icone legacy Windows hanno alpha tutto 0: in tal caso ripristina alpha 255
                alpha = im.getchannel("A")
                if alpha.getextrema() == (0, 0):
                    im.putalpha(255)
                im.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
                out = io.BytesIO()
                im.save(out, format="PNG")
                return out.getvalue()
            return _pil_to_jpeg_bytes(im, max_size)
        finally:
            if hbitmap.value:
                gdi32.DeleteObject(hbitmap)
            try:
                vtable = ctypes.cast(factory_ptr, POINTER(POINTER(c_void_p))).contents
                ReleaseType = ctypes.WINFUNCTYPE(ctypes.c_ulong, c_void_p)
                ReleaseType(vtable[2])(factory_ptr)
            except Exception:
                pass
    except Exception:
        return None


def _windows_shell_thumbnail(path: Path, max_size: int) -> bytes | None:
    return _windows_shell_bitmap(path, max_size, flags=0x08 | 0x01, preserve_alpha=False)


def _windows_shell_cached_thumbnail(path: Path, max_size: int) -> bytes | None:
    """Legge la miniatura già pre-elaborata nella cache GPU/Shell di Windows 11 (~1-2ms, zero decodifica!)."""
    if platform.system() != "Windows" or max_size > 420:
        return None
    # SIIGBF_INCACHEONLY (0x10) | SIIGBF_THUMBNAILONLY (0x08) | SIIGBF_BIGGERSIZEOK (0x01)
    return _windows_shell_bitmap(path, max_size, flags=0x10 | 0x08 | 0x01, preserve_alpha=False)


def _macos_system_icon_png(path: Path, max_size: int) -> bytes | None:
    """Restituisce l'icona originale di macOS (NSWorkspace iconForFile:) alla piena risoluzione richiesta (es. 256x256)."""
    if platform.system() != "Darwin":
        return None
    tmp_png = Path(tempfile.gettempdir()) / f"bagbridge_icon_{os.getpid()}_{threading.get_ident()}_{hash(str(path)) & 0xFFFFFF}.png"
    jxa = (
        "ObjC.import('Cocoa');"
        "var env = $.NSProcessInfo.processInfo.environment;"
        "var fp = ObjC.unwrap(env.objectForKey($('BB_ICON_SRC')));"
        "var out = ObjC.unwrap(env.objectForKey($('BB_ICON_OUT')));"
        "var sz = parseInt(ObjC.unwrap(env.objectForKey($('BB_ICON_SZ'))) || '256', 10);"
        "var img = $.NSWorkspace.sharedWorkspace.iconForFile($(fp));"
        "var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel("
        "null, sz, sz, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);"
        "rep.setSize($.NSMakeSize(sz, sz));"
        "$.NSGraphicsContext.saveGraphicsState;"
        "var ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);"
        "$.NSGraphicsContext.setCurrentContext(ctx);"
        "ctx.setImageInterpolation($.NSImageInterpolationHigh);"
        "img.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, sz, sz), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);"
        "ctx.flushGraphics;"
        "$.NSGraphicsContext.restoreGraphicsState;"
        "var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));"
        "png.writeToFileAtomically($(out), true);"
    )
    env = os.environ.copy()
    env["BB_ICON_SRC"] = str(path)
    env["BB_ICON_OUT"] = str(tmp_png)
    env["BB_ICON_SZ"] = str(max(64, min(256, int(max_size))))
    try:
        res = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", jxa], env=env, capture_output=True, timeout=6, check=False)
        if res.returncode == 0 and tmp_png.is_file():
            return tmp_png.read_bytes()
    except Exception:
        return None
    finally:
        try:
            tmp_png.unlink(missing_ok=True)
        except OSError:
            pass
    return None


def _macos_sips_jpeg(path: Path, max_size: int, quality: int = 84) -> bytes | None:
    """Converte e ridimensiona immagini/RAW/HEIC/PSD in JPEG usando Apple ImageIO (/usr/bin/sips), zero dipendenze."""
    if platform.system() != "Darwin":
        return None
    tmp_jpg = Path(tempfile.gettempdir()) / f"bagbridge_sips_{os.getpid()}_{threading.get_ident()}_{hash(str(path)) & 0xFFFFFF}.jpg"
    try:
        cmd = ["/usr/bin/sips"]
        srgb_icc = Path("/System/Library/ColorSync/Profiles/sRGB Profile.icc")
        if srgb_icc.is_file():
            cmd += ["--matchTo", str(srgb_icc)]
        cmd += [
            "-s", "format", "jpeg",
            "-s", "formatOptions", str(max(40, min(95, int(quality)))),
            "-Z", str(max(64, int(max_size))),
            str(path),
            "--out", str(tmp_jpg),
        ]
        res = subprocess.run(
            cmd,
            capture_output=True,
            timeout=12,
            check=False,
        )
        if res.returncode == 0 and tmp_jpg.is_file() and tmp_jpg.stat().st_size > 0:
            return tmp_jpg.read_bytes()
    except Exception:
        return None
    finally:
        try:
            tmp_jpg.unlink(missing_ok=True)
        except OSError:
            pass
    return None


_SYSICON_MEM_CACHE: dict[str, bytes] = {}


def get_system_icon_png(path: Path, size: int = 128) -> bytes | None:
    """
    Restituisce l'icona originale del sistema operativo (Windows 11 Shell / macOS Finder) in PNG trasparente.
    Usa cache in memoria per estensione sui file generici (istantaneo per centinaia di file)
    e per percorso sulle cartelle / .exe / .ico (così le cartelle colorate mostrano subito la loro icona).
    """
    sz = 64 if size <= 64 else (128 if size <= 160 else 256)
    is_dir = path.is_dir()
    ext = path.suffix.lower()
    if is_dir or ext in (".exe", ".ico", ".lnk", ".app", ".url"):
        try:
            st = path.stat()
            # Per le cartelle include anche mtime di desktop.ini così si aggiorna subito al cambio colore!
            di = path / "desktop.ini"
            di_mt = di.stat().st_mtime_ns if (is_dir and di.is_file()) else 0
            cache_key = f"p:{str(path).lower()}:{sz}:{st.st_mtime_ns}:{di_mt}"
        except OSError:
            cache_key = f"p:{str(path).lower()}:{sz}"
    else:
        cache_key = f"ext:{ext or '_noext'}:{sz}"

    cached = _SYSICON_MEM_CACHE.get(cache_key)
    if cached:
        return cached

    sys_name = platform.system()
    png_bytes: bytes | None = None
    if sys_name == "Windows":
        png_bytes = _windows_shell_bitmap(path, sz, flags=0x04 | 0x01, preserve_alpha=True)
    elif sys_name == "Darwin":
        png_bytes = _macos_system_icon_png(path, sz)

    if png_bytes:
        if len(_SYSICON_MEM_CACHE) > 400:
            _SYSICON_MEM_CACHE.clear()
        _SYSICON_MEM_CACHE[cache_key] = png_bytes
    return png_bytes


def _macos_quicklook_thumbnail(path: Path, max_size: int) -> bytes | None:
    if platform.system() != "Darwin":
        return None
    tmp_dir = Path(tempfile.mkdtemp(prefix="bagbridge_ql_"))
    try:
        res = subprocess.run(
            ["/usr/bin/qlmanage", "-t", "-s", str(max_size), "-o", str(tmp_dir), str(path)],
            capture_output=True,
            timeout=10,
            check=False,
        )
        if res.returncode != 0:
            return None
        pngs = list(tmp_dir.glob("*.png"))
        if not pngs:
            return None
        try:
            from PIL import Image

            with Image.open(pngs[0]) as im:
                return _pil_to_jpeg_bytes(im, max_size)
        except ImportError:
            return _macos_sips_jpeg(pngs[0], max_size, quality=84)
    except Exception:
        return None
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _os_native_thumbnail(path: Path, max_size: int) -> bytes | None:
    sys_name = platform.system()
    if sys_name == "Windows":
        return _windows_shell_thumbnail(path, max_size)
    if sys_name == "Darwin":
        return _macos_quicklook_thumbnail(path, max_size)
    return None


# ==============================================================================
# ENTRYPOINT CON CACHE LOCALE VELOCE (PER DISCHI LOCALI E PERCORSI DI RETE/NAS)
# ==============================================================================

def _cache_file_for(path: Path, max_size: int, cache_dir: Path) -> Path | None:
    try:
        st = path.stat()
    except OSError:
        return None
    key_raw = f"{str(path)}|{st.st_size}|{st.st_mtime_ns}|{max_size}".encode("utf-8", errors="ignore")
    h = hashlib.sha1(key_raw).hexdigest()
    sub = cache_dir / h[:2]
    sub.mkdir(parents=True, exist_ok=True)
    return sub / f"{h}.jpg"


def get_thumbnail_jpeg(path: Path, max_size: int, cache_dir: Path) -> bytes | None:
    """Restituisce i byte JPEG della miniatura/anteprima (da cache locale se valida, altrimenti genera)."""
    if not path.is_file():
        return None

    cache_file = _cache_file_for(path, max_size, cache_dir)
    if cache_file and cache_file.is_file():
        try:
            return cache_file.read_bytes()
        except OSError:
            pass

    kind = classify_path(path)
    ext = path.suffix.lower()
    jpeg_bytes: bytes | None = None

    with _THUMB_SEM:
        # Ricontrolla cache locale nel caso un altro thread l'abbia appena generata
        if cache_file and cache_file.is_file():
            try:
                return cache_file.read_bytes()
            except OSError:
                pass

        # Fast-path Windows 11: per miniature in griglia di video/PDF/file grandi controlla prima la cache Shell istantanea (~1ms)!
        if platform.system() == "Windows" and max_size <= 420 and kind in ("video", "pdf", "raw", "model3d"):
            jpeg_bytes = _windows_shell_cached_thumbnail(path, max_size)

        if not jpeg_bytes:
            if kind == "image":
                if ext == ".svg":
                    return None  # Il browser carica SVG nativamente via /api/media
                # PSB (Large Document Format): decodificatore nativo composito color-managed (8/16-bit + ICC)
                if ext == ".psb":
                    try:
                        from pro_formats import decode_psd_psb_to_jpeg
                        jpeg_bytes = decode_psd_psb_to_jpeg(path, max_size=max_size, quality=88 if max_size >= 1000 else 80)
                    except Exception:
                        jpeg_bytes = None
                if not jpeg_bytes:
                    try:
                        from PIL import Image

                        with Image.open(path) as im:
                            jpeg_bytes = _pil_to_jpeg_bytes(im, max_size, quality=88 if max_size >= 1000 else 80)
                    except Exception:
                        if platform.system() == "Darwin":
                            jpeg_bytes = _macos_sips_jpeg(path, max_size, quality=88 if max_size >= 1000 else 80)
                        if not jpeg_bytes and ext in (".psd", ".psb"):
                            try:
                                from pro_formats import decode_psd_psb_to_jpeg
                                jpeg_bytes = decode_psd_psb_to_jpeg(path, max_size=max_size, quality=88 if max_size >= 1000 else 80)
                            except Exception:
                                jpeg_bytes = None
                        if not jpeg_bytes:
                            jpeg_bytes = _os_native_thumbnail(path, max_size)

            elif kind == "raw":
                jpeg_bytes = _render_raw_image(path, max_size)

            elif kind == "hdr":
                if ext == ".hdr":
                    jpeg_bytes = _render_radiance_hdr(path, max_size)
                if not jpeg_bytes:
                    jpeg_bytes = _os_native_thumbnail(path, max_size)

            elif kind == "pdf":
                jpeg_bytes = _render_pdf(path, max_size)

            elif kind == "video":
                jpeg_bytes = _os_native_thumbnail(path, max_size)
                if not jpeg_bytes:
                    jpeg_bytes = _render_video_ffmpeg(path, max_size)

            else:
                # Per 3D o altri documenti (Word/Excel/AI/EPS/USDZ) prova il provider nativo OS
                jpeg_bytes = _os_native_thumbnail(path, max_size)

        if jpeg_bytes and cache_file:
            try:
                tmp = cache_file.with_suffix(".tmp")
                tmp.write_bytes(jpeg_bytes)
                os.replace(tmp, cache_file)
            except OSError:
                pass

    return jpeg_bytes


def get_folder_preview_mosaic(folder: Path, cache_dir: Path, max_size: int = 320) -> bytes | None:
    """Genera una miniatura 2x2 (o singola) delle prime immagini presenti in una cartella."""
    try:
        candidates: list[Path] = []
        with os.scandir(folder) as it:
            for entry in it:
                if len(candidates) >= 4:
                    break
                if entry.is_file() and not is_hidden_entry(entry.name):
                    p = Path(entry.path)
                    if classify_path(p) in ("image", "raw", "video", "pdf", "hdr"):
                        candidates.append(p)
        if not candidates:
            return None

        try:
            from PIL import Image
        except ImportError:
            # Zero-dipendenze su macOS stock Python: mostra l'anteprima del primo media della cartella
            for c in candidates:
                raw = get_thumbnail_jpeg(c, max_size, cache_dir)
                if raw:
                    return raw
            return None

        thumbs: list[Image.Image] = []
        cell = max_size // 2
        for c in candidates:
            raw = get_thumbnail_jpeg(c, cell if len(candidates) > 1 else max_size, cache_dir)
            if raw:
                try:
                    im = Image.open(io.BytesIO(raw)).convert("RGB")
                    thumbs.append(im)
                except Exception:
                    pass
        if not thumbs:
            return None

        if len(thumbs) == 1:
            return _pil_to_jpeg_bytes(thumbs[0], max_size, quality=80)

        canvas = Image.new("RGB", (max_size, max_size), (24, 24, 28))
        positions = [(0, 0), (cell, 0), (0, cell), (cell, cell)]
        for im, (px, py) in zip(thumbs[:4], positions):
            # Center crop quadrato
            w, h = im.size
            side = min(w, h)
            left = (w - side) // 2
            top = (h - side) // 2
            cropped = im.crop((left, top, left + side, top + side)).resize((cell - 2, cell - 2), Image.Resampling.LANCZOS)
            canvas.paste(cropped, (px + 1, py + 1))

        buf = io.BytesIO()
        canvas.save(buf, format="JPEG", quality=82)
        return buf.getvalue()
    except Exception:
        return None
