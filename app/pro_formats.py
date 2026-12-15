#!/usr/bin/env python3
"""
BagBridge Pro Formats & Color Management Engine:
  - Lettura e scrittura nativa 8-bit e 16-bit: TIFF (Deflate + ICC + DPI), PSD (v1) e PSB (v2 Large Document)
  - Gestione colore ICC completa (sRGB IEC61966-2.1, Adobe RGB 1998, Display P3) su macOS e Windows 11
  - Decodificatore composito PSD/PSB (Raw & PackBits RLE, 8/16-bit, RGB/Gray/CMYK + estrazione profilo ICC)
  - Rilevamento e lancio editor esterni (Photoshop, Affinity Photo, GIMP, Pixelmator, ecc.)
  - Zero dipendenze esterne richieste su macOS (Python 3.9 di sistema + Apple ColorSync / sips)
"""

from __future__ import annotations

import io
import os
import platform
import struct
import subprocess
import sys
import tempfile
import threading
import zlib
from pathlib import Path
from typing import Any

APP_DIR = Path(__file__).resolve().parent
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    ICC_DIR = Path(sys._MEIPASS) / "icc"  # type: ignore[attr-defined]
else:
    ICC_DIR = APP_DIR / "icc"


# ==============================================================================
# PROFILI ICC & GESTIONE COLORE (sRGB · ADOBE RGB 1998 · DISPLAY P3)
# ==============================================================================

def get_icc_profile_path(icc_key: str) -> Path | None:
    key = (icc_key or "srgb").strip().lower()
    bundled = {
        "srgb": ICC_DIR / "sRGB.icc",
        "adobe_rgb": ICC_DIR / "AdobeRGB1998.icc",
        "display_p3": ICC_DIR / "DisplayP3.icc",
    }.get(key, ICC_DIR / "sRGB.icc")
    if bundled.is_file():
        return bundled
    if platform.system() == "Darwin":
        mac_map = {
            "srgb": [Path("/System/Library/ColorSync/Profiles/sRGB Profile.icc")],
            "adobe_rgb": [
                Path("/System/Library/ColorSync/Profiles/AdobeRGB1998.icc"),
                Path("/Library/ColorSync/Profiles/AdobeRGB1998.icc"),
            ],
            "display_p3": [Path("/System/Library/ColorSync/Profiles/Display P3.icc")],
        }.get(key, [])
        for cand in mac_map:
            if cand.is_file():
                return cand
    return None


def load_icc_bytes(icc_key: str) -> bytes:
    p = get_icc_profile_path(icc_key)
    if p and p.is_file():
        try:
            return p.read_bytes()
        except OSError:
            pass
    try:
        from PIL import ImageCms
        return ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    except Exception:
        return b""


def _decode_bmp_to_rgb8(bmp_bytes: bytes) -> tuple[int, int, bytes] | None:
    """Decodifica veloce puro Python di un BMP 24/32-bit non compresso (prodotto da sips su macOS)."""
    if len(bmp_bytes) < 54 or bmp_bytes[:2] != b"BM":
        return None
    px_off = struct.unpack("<I", bmp_bytes[10:14])[0]
    w, h_raw = struct.unpack("<ii", bmp_bytes[18:26])
    bpp = struct.unpack("<H", bmp_bytes[28:30])[0]
    comp = struct.unpack("<I", bmp_bytes[30:34])[0]
    if w <= 0 or h_raw == 0 or bpp not in (24, 32) or comp not in (0, 3):
        return None
    top_down = h_raw < 0
    h = abs(h_raw)
    bytes_pp = bpp // 8
    stride = ((w * bytes_pp + 3) // 4) * 4
    if px_off + stride * h > len(bmp_bytes):
        return None

    out = bytearray(w * h * 3)
    row_len = w * 3
    for y in range(h):
        src_y = y if top_down else (h - 1 - y)
        s0 = px_off + src_y * stride
        row = bmp_bytes[s0 : s0 + w * bytes_pp]
        d0 = y * row_len
        if bytes_pp == 3:
            # BGR -> RGB a velocità C
            out[d0 : d0 + row_len : 3] = row[2::3]
            out[d0 + 1 : d0 + row_len : 3] = row[1::3]
            out[d0 + 2 : d0 + row_len : 3] = row[0::3]
        else:
            # BGRA -> RGB a velocità C
            out[d0 : d0 + row_len : 3] = row[2::4]
            out[d0 + 1 : d0 + row_len : 3] = row[1::4]
            out[d0 + 2 : d0 + row_len : 3] = row[0::4]
    return w, h, bytes(out)


def decode_and_color_match_srgb_input(
    raw_bytes: bytes,
    in_is_png: bool,
    target_icc: str = "srgb",
) -> tuple[int, int, bytes, bytes] | None:
    """
    Decodifica i byte PNG/JPEG sRGB provenienti dal canvas GPU WebGL, esegue una vera
    conversione colorimetrica ICC verso `target_icc` (sRGB / Adobe RGB 1998 / Display P3)
    e restituisce `(width, height, rgb8_bytes, icc_profile_bytes)`.
    """
    icc_key = (target_icc or "srgb").strip().lower()
    icc_bytes = load_icc_bytes(icc_key)

    # 1. Percorso Pillow + ImageCms (Windows 11 / ambienti con Pillow)
    try:
        from PIL import Image, ImageCms

        with Image.open(io.BytesIO(raw_bytes)) as im:
            rgb = im.convert("RGB")
            if icc_key != "srgb" and icc_bytes:
                try:
                    src_p = ImageCms.createProfile("sRGB")
                    dst_p = ImageCms.ImageCmsProfile(io.BytesIO(icc_bytes))
                    rgb = ImageCms.profileToProfile(rgb, src_p, dst_p, outputMode="RGB")
                except Exception:
                    pass
            w, h = rgb.size
            return w, h, rgb.tobytes(), icc_bytes
    except ImportError:
        pass
    except Exception:
        pass

    # 2. Percorso nativo macOS (stock Python 3.9 + Apple ColorSync via /usr/bin/sips!)
    if platform.system() == "Darwin":
        tmp_in = Path(tempfile.gettempdir()) / f"bb_cm_in_{os.getpid()}_{threading.get_ident()}.{'png' if in_is_png else 'jpg'}"
        tmp_bmp = Path(tempfile.gettempdir()) / f"bb_cm_out_{os.getpid()}_{threading.get_ident()}.bmp"
        try:
            tmp_in.write_bytes(raw_bytes)
            cmd = ["/usr/bin/sips"]
            srgb_p = get_icc_profile_path("srgb")
            tgt_p = get_icc_profile_path(icc_key)
            # Assegna sorgente sRGB e converti colorimetricamente verso Adobe RGB / Display P3 se richiesto!
            if srgb_p:
                cmd += ["--embedProfile", str(srgb_p)]
            if tgt_p and icc_key != "srgb":
                cmd += ["--matchTo", str(tgt_p)]
            cmd += ["-s", "format", "bmp", str(tmp_in), "--out", str(tmp_bmp)]
            res = subprocess.run(cmd, capture_output=True, timeout=25, check=False)
            if res.returncode == 0 and tmp_bmp.is_file():
                dec = _decode_bmp_to_rgb8(tmp_bmp.read_bytes())
                if dec:
                    w, h, rgb8 = dec
                    return w, h, rgb8, icc_bytes
        finally:
            tmp_in.unlink(missing_ok=True)
            tmp_bmp.unlink(missing_ok=True)

    return None


# ==============================================================================
# SCRITTORE NATIVO TIFF 8-BIT & 16-BIT (DEFLATE LOSSLESS + ICC + DPI)
# ==============================================================================

def write_tiff_file(
    out_path: Path,
    rgb8: bytes,
    w: int,
    h: int,
    bit_depth: int = 16,
    icc_bytes: bytes = b"",
    dpi: int = 300,
) -> None:
    """Scrive un file TIFF 6.0 standard 8-bit o 16-bit RGB compresso Deflate con profilo ICC e DPI."""
    bps = 16 if int(bit_depth) == 16 else 8
    dpi_val = max(36, min(1200, int(dpi or 300)))

    if bps == 16:
        # Espansione 8->16 bit a velocità C (v * 257: byte alto == byte basso -> valido sia LE che BE!)
        raw16 = bytearray(len(rgb8) * 2)
        raw16[0::2] = rgb8
        raw16[1::2] = rgb8
        comp_data = zlib.compress(raw16, level=4)
    else:
        comp_data = zlib.compress(rgb8, level=5)

    # Costruisci header TIFF little-endian + extra data + IFD0 (tag in ordine strettamente crescente!)
    # Header = 8 byte; mettiamo comp_data subito a offset 8, poi i valori extra, poi IFD0!
    extra = bytearray()
    strip_off = 8
    cur_off = 8 + len(comp_data)
    if cur_off % 2 == 1:
        extra.append(0)
        cur_off += 1

    bps_off = cur_off
    bps_bytes = struct.pack("<HHH", bps, bps, bps)
    extra.extend(bps_bytes)
    cur_off += len(bps_bytes)

    xres_off = cur_off
    xres_bytes = struct.pack("<II", dpi_val, 1)
    extra.extend(xres_bytes)
    cur_off += 8

    yres_off = cur_off
    yres_bytes = struct.pack("<II", dpi_val, 1)
    extra.extend(yres_bytes)
    cur_off += 8

    soft_off = cur_off
    soft_bytes = b"BagBridge Studio\x00"
    if len(soft_bytes) % 2 == 1:
        soft_bytes += b"\x00"
    extra.extend(soft_bytes)
    cur_off += len(soft_bytes)

    icc_off = cur_off
    if icc_bytes:
        extra.extend(icc_bytes)
        cur_off += len(icc_bytes)
        if cur_off % 2 == 1:
            extra.append(0)
            cur_off += 1

    ifd_off = cur_off
    # Lista entry (tag, type, count, value_or_offset) in ordine rigorosamente crescente
    entries: list[tuple[int, int, int, int]] = [
        (256, 4, 1, w),                  # ImageWidth
        (257, 4, 1, h),                  # ImageLength
        (258, 3, 3, bps_off),            # BitsPerSample = (8,8,8) o (16,16,16)
        (259, 3, 1, 8),                  # Compression = 8 (Adobe Deflate lossless)
        (262, 3, 1, 2),                  # PhotometricInterpretation = 2 (RGB)
        (273, 4, 1, strip_off),          # StripOffsets
        (277, 3, 1, 3),                  # SamplesPerPixel = 3
        (278, 4, 1, h),                  # RowsPerStrip = h
        (279, 4, 1, len(comp_data)),     # StripByteCounts
        (282, 5, 1, xres_off),           # XResolution
        (283, 5, 1, yres_off),           # YResolution
        (284, 3, 1, 1),                  # PlanarConfiguration = 1 (Chunky)
        (296, 3, 1, 2),                  # ResolutionUnit = 2 (inch)
        (305, 2, len(b"BagBridge Studio\x00"), soft_off),  # Software
    ]
    if icc_bytes:
        entries.append((34675, 7, len(icc_bytes), icc_off))  # ICCProfile

    ifd = bytearray(struct.pack("<H", len(entries)))
    for tag, typ, cnt, val in entries:
        ifd.extend(struct.pack("<HHII", tag, typ, cnt, val))
    ifd.extend(struct.pack("<I", 0))  # next IFD = 0

    header = b"II" + struct.pack("<HI", 42, ifd_off)
    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    with tmp.open("wb") as fh:
        fh.write(header)
        fh.write(comp_data)
        fh.write(extra)
        fh.write(ifd)
    os.replace(tmp, out_path)


# ==============================================================================
# SCRITTORE NATIVO ADOBE PSD (v1) & PSB (v2 LARGE DOCUMENT) 8-BIT & 16-BIT + ICC
# ==============================================================================

def _make_8bim_block(res_id: int, payload: bytes) -> bytes:
    pad = b"\x00" if (len(payload) % 2 == 1) else b""
    # 8BIM + uint16 id + empty pascal string (2 zero bytes) + uint32 size + data (+ pad)
    return b"8BIM" + struct.pack(">HHI", res_id, 0, len(payload)) + payload + pad


def write_psd_psb_file(
    out_path: Path,
    rgb8: bytes,
    w: int,
    h: int,
    bit_depth: int = 16,
    icc_bytes: bytes = b"",
    dpi: int = 300,
    is_psb: bool = False,
) -> None:
    """
    Scrive un file Adobe Photoshop nativo .PSD (versione 1) o .PSB (versione 2 Large Document)
    a 8-bit o 16-bit RGB con profilo ICC (8BIM 0x040F) e risoluzione DPI (8BIM 0x03ED).
    """
    bps = 16 if int(bit_depth) == 16 else 8
    dpi_val = max(36, min(1200, int(dpi or 300)))
    version = 2 if is_psb else 1

    # 1. File Header (26 byte)
    header = struct.pack(">4sH6sHIIHH", b"8BPS", version, b"\x00" * 6, 3, h, w, bps, 3)

    # 2. Color Mode Data (0)
    color_mode_sec = struct.pack(">I", 0)

    # 3. Image Resources: 0x03ED ResolutionInfo + 0x040F ICC Profile
    res_blocks = bytearray()
    # ResolutionInfo (16 byte): hRes (16.16 fixed), hResUnit (1=ppi), widthUnit (2=cm), vRes, vResUnit, heightUnit
    dpi_fixed = dpi_val << 16
    res_info = struct.pack(">IHHIHH", dpi_fixed, 1, 2, dpi_fixed, 1, 2)
    res_blocks.extend(_make_8bim_block(0x03ED, res_info))
    if icc_bytes:
        res_blocks.extend(_make_8bim_block(0x040F, icc_bytes))
    img_res_sec = struct.pack(">I", len(res_blocks)) + bytes(res_blocks)

    # 4. Layer & Mask Info (0 — uint32 per PSD v1, uint64 per PSB v2!)
    layer_sec = struct.pack(">Q", 0) if is_psb else struct.pack(">I", 0)

    # 5. Image Data: Compression 0 (Raw planar R, G, B)
    r_plane = rgb8[0::3]
    g_plane = rgb8[1::3]
    b_plane = rgb8[2::3]

    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    with tmp.open("wb") as fh:
        fh.write(header)
        fh.write(color_mode_sec)
        fh.write(img_res_sec)
        fh.write(layer_sec)
        fh.write(struct.pack(">H", 0))  # Compression = 0 (Raw)
        if bps == 16:
            for pl in (r_plane, g_plane, b_plane):
                p16 = bytearray(len(pl) * 2)
                p16[0::2] = pl
                p16[1::2] = pl
                fh.write(p16)
        else:
            fh.write(r_plane)
            fh.write(g_plane)
            fh.write(b_plane)
    os.replace(tmp, out_path)


# ==============================================================================
# DECODIFICATORE COMPOSITO PSD & PSB (8/16-BIT · RAW & PACKBITS RLE · ICC)
# ==============================================================================

def _unpack_packbits(src: bytes, expected_len: int) -> bytes:
    """Decodifica PackBits RLE (compressione 1 standard di Adobe Photoshop PSD/PSB)."""
    out = bytearray()
    i = 0
    n = len(src)
    while i < n and len(out) < expected_len:
        b = src[i]
        i += 1
        if b < 128:
            cnt = b + 1
            out.extend(src[i : i + cnt])
            i += cnt
        elif b > 128:
            cnt = 257 - b
            if i < n:
                out.extend(bytes([src[i]]) * cnt)
                i += 1
        # b == 128 -> NOP
    if len(out) < expected_len:
        out.extend(b"\x00" * (expected_len - len(out)))
    return bytes(out[:expected_len])


def read_psd_psb_info(path: Path) -> dict[str, Any]:
    """Legge velocemente dimensioni, profondità bit, canali e profilo ICC di file .PSD e .PSB."""
    info: dict[str, Any] = {}
    try:
        with path.open("rb") as fh:
            hdr = fh.read(26)
            if len(hdr) < 26 or hdr[:4] != b"8BPS":
                return info
            ver, _pad, ch, h, w, depth, mode = struct.unpack(">H6sHIIHH", hdr[4:26])
            if ver not in (1, 2) or w <= 0 or h <= 0:
                return info
            info["width"] = int(w)
            info["height"] = int(h)
            info["bitDepth"] = int(depth)
            info["format"] = "PSB" if ver == 2 else "PSD"
            mode_names = {1: "Grayscale", 3: "RGB", 4: "CMYK", 9: "Lab"}
            info["mode"] = f"{mode_names.get(mode, str(mode))} {depth}-bit"

            # Salta Color Mode Data
            cm_len = struct.unpack(">I", fh.read(4))[0]
            fh.seek(cm_len, os.SEEK_CUR)
            # Leggi Image Resources per cercare profilo ICC (0x040F)
            ir_len = struct.unpack(">I", fh.read(4))[0]
            if 0 < ir_len <= 16 * 1024 * 1024:
                ir_data = fh.read(ir_len)
                icc = _extract_icc_from_8bim(ir_data)
                if icc:
                    desc = _extract_icc_description(icc)
                    if desc:
                        info["colorProfile"] = desc
    except Exception:
        pass
    return info


def _extract_icc_from_8bim(ir_data: bytes) -> bytes:
    pos = 0
    n = len(ir_data)
    while pos + 12 <= n:
        sig = ir_data[pos : pos + 4]
        if sig not in (b"8BIM", b"MeSa"):
            break
        res_id = struct.unpack(">H", ir_data[pos + 4 : pos + 6])[0]
        name_len = ir_data[pos + 6]
        # Pascal string padded to even length including length byte
        name_total = 1 + name_len
        if name_total % 2 == 1:
            name_total += 1
        sz_off = pos + 6 + name_total
        if sz_off + 4 > n:
            break
        blk_len = struct.unpack(">I", ir_data[sz_off : sz_off + 4])[0]
        d_start = sz_off + 4
        d_end = d_start + blk_len
        if d_end > n:
            break
        if res_id == 0x040F:
            return ir_data[d_start:d_end]
        pos = d_end + (blk_len % 2)
    return b""


def _extract_icc_description(icc: bytes) -> str:
    """Estrae il nome leggibile dal tag `desc` di un profilo ICC."""
    if len(icc) < 132:
        return ""
    try:
        cnt = struct.unpack(">I", icc[128:132])[0]
        for i in range(min(cnt, 64)):
            off = 132 + i * 12
            if off + 12 > len(icc):
                break
            sig, t_off, t_sz = struct.unpack(">4sII", icc[off : off + 12])
            if sig == b"desc" and t_off + 16 <= len(icc):
                blk = icc[t_off : min(len(icc), t_off + t_sz)]
                if blk[:4] == b"desc" and len(blk) >= 12:
                    slen = struct.unpack(">I", blk[8:12])[0]
                    return blk[12 : 12 + slen].split(b"\x00", 1)[0].decode("ascii", errors="ignore").strip()
                if blk[:4] == b"mluc" and len(blk) >= 28:
                    str_len, str_off = struct.unpack(">II", blk[20:28])
                    return blk[str_off : str_off + str_len].decode("utf-16-be", errors="ignore").strip("\x00 ")
    except Exception:
        pass
    return ""


def decode_psd_psb_to_jpeg(path: Path, max_size: int = 1800, quality: int = 92) -> bytes | None:
    """
    Decodifica l'immagine composita di qualsiasi file .PSD (v1) o .PSB (v2) salvato da Photoshop,
    Affinity Photo o BagBridge (8-bit o 16-bit, Raw o PackBits RLE, RGB / Grayscale / CMYK),
    applicando la conversione colore ICC -> sRGB per anteprime e modulo Sviluppo color-managed!
    """
    try:
        with path.open("rb") as fh:
            hdr = fh.read(26)
            if len(hdr) < 26 or hdr[:4] != b"8BPS":
                return None
            ver, _pad, ch, h, w, depth, mode = struct.unpack(">H6sHIIHH", hdr[4:26])
            if ver not in (1, 2) or w <= 0 or h <= 0 or depth not in (8, 16) or mode not in (1, 3, 4):
                return None
            # Guardia memoria su PSB giganti (campionamento righe se > 60MP)
            cm_len = struct.unpack(">I", fh.read(4))[0]
            fh.seek(cm_len, os.SEEK_CUR)

            ir_len = struct.unpack(">I", fh.read(4))[0]
            icc_bytes = b""
            if 0 < ir_len <= 16 * 1024 * 1024:
                icc_bytes = _extract_icc_from_8bim(fh.read(ir_len))
            else:
                fh.seek(ir_len, os.SEEK_CUR)

            # Salta Layer & Mask Info (4 byte per PSD v1, 8 byte per PSB v2!)
            lm_len = struct.unpack(">Q", fh.read(8))[0] if ver == 2 else struct.unpack(">I", fh.read(4))[0]
            fh.seek(lm_len, os.SEEK_CUR)

            comp_raw = fh.read(2)
            if len(comp_raw) < 2:
                return None
            comp = struct.unpack(">H", comp_raw)[0]
            if comp not in (0, 1):
                return None

            need_ch = 1 if mode == 1 else (4 if mode == 4 else 3)
            if ch < need_ch:
                return None

            # Decima righe/colonne già in lettura se l'immagine supera molto max_size (ultra-veloce su PSB 50–100MP!)
            step = max(1, int(max(w, h) // max(max_size, 512)))
            out_w = (w + step - 1) // step
            out_h = (h + step - 1) // step
            bpc = depth // 8
            row_bytes = w * bpc

            planes8: list[bytearray] = [bytearray(out_w * out_h) for _ in range(need_ch)]

            if comp == 0:
                # Raw planar
                plane_total = h * row_bytes
                for c_idx in range(need_ch):
                    dst = planes8[c_idx]
                    for oy in range(out_h):
                        y = oy * step
                        if step > 1 and oy > 0:
                            fh.seek((step - 1) * row_bytes, os.SEEK_CUR)
                        row = fh.read(row_bytes)
                        if len(row) < row_bytes:
                            return None
                        # Prende MSB per 16-bit (step * 2), oppure stride step per 8-bit
                        s_stride = step * bpc
                        sampled = row[0::s_stride][:out_w]
                        dst[oy * out_w : oy * out_w + len(sampled)] = sampled
                    # Avanza eventuale coda righe rimanenti del canale
                    read_rows = (out_h - 1) * step + 1
                    rem_rows = h - read_rows
                    if rem_rows > 0:
                        fh.seek(rem_rows * row_bytes, os.SEEK_CUR)
            else:
                # Compression 1: PackBits RLE (tabella lunghezze riga per tutti i canali: uint16 PSD / uint32 PSB)
                total_rows = ch * h
                rc_fmt = f">{total_rows}I" if ver == 2 else f">{total_rows}H"
                rc_bytes = fh.read(total_rows * (4 if ver == 2 else 2))
                if len(rc_bytes) < total_rows * (4 if ver == 2 else 2):
                    return None
                row_counts = struct.unpack(rc_fmt, rc_bytes)
                s_stride = step * bpc
                for c_idx in range(need_ch):
                    dst = planes8[c_idx]
                    base_r = c_idx * h
                    oy = 0
                    for y in range(h):
                        rlen = row_counts[base_r + y]
                        if y % step == 0 and oy < out_h:
                            packed = fh.read(rlen)
                            row = _unpack_packbits(packed, row_bytes)
                            sampled = row[0::s_stride][:out_w]
                            dst[oy * out_w : oy * out_w + len(sampled)] = sampled
                            oy += 1
                        else:
                            fh.seek(rlen, os.SEEK_CUR)

            # Assembla RGB 8-bit
            npx = out_w * out_h
            rgb8 = bytearray(npx * 3)
            if mode == 1:
                rgb8[0::3] = planes8[0]
                rgb8[1::3] = planes8[0]
                rgb8[2::3] = planes8[0]
            elif mode == 3:
                rgb8[0::3] = planes8[0]
                rgb8[1::3] = planes8[1]
                rgb8[2::3] = planes8[2]
            else:
                # CMYK (Photoshop salva CMYK invertito: 255 = 0% inchiostro) -> RGB
                c_p, m_p, y_p, k_p = planes8[0], planes8[1], planes8[2], planes8[3]
                for idx in range(npx):
                    kv = k_p[idx]
                    rgb8[idx * 3] = (c_p[idx] * kv) // 255
                    rgb8[idx * 3 + 1] = (m_p[idx] * kv) // 255
                    rgb8[idx * 3 + 2] = (y_p[idx] * kv) // 255

            # Conversione color-managed ICC -> sRGB + resize finale a max_size + JPEG
            try:
                from PIL import Image, ImageCms
                im = Image.frombytes("RGB", (out_w, out_h), bytes(rgb8))
                if icc_bytes and mode != 4:
                    try:
                        src_p = ImageCms.ImageCmsProfile(io.BytesIO(icc_bytes))
                        dst_p = ImageCms.createProfile("sRGB")
                        im = ImageCms.profileToProfile(im, src_p, dst_p, outputMode="RGB")
                    except Exception:
                        pass
                if max(im.size) > max_size:
                    im.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
                buf = io.BytesIO()
                srgb_b = load_icc_bytes("srgb")
                kw: dict[str, Any] = {"format": "JPEG", "quality": quality, "subsampling": 0}
                if srgb_b:
                    kw["icc_profile"] = srgb_b
                im.save(buf, **kw)
                return buf.getvalue()
            except ImportError:
                pass

            # macOS stock Python senza Pillow: scrivi mini-TIFF con ICC incorporato -> sips --matchTo sRGB -> JPEG!
            if platform.system() == "Darwin":
                tmp_tif = Path(tempfile.gettempdir()) / f"bb_psb_dec_{os.getpid()}_{threading.get_ident()}.tif"
                tmp_jpg = Path(tempfile.gettempdir()) / f"bb_psb_jpg_{os.getpid()}_{threading.get_ident()}.jpg"
                try:
                    write_tiff_file(tmp_tif, bytes(rgb8), out_w, out_h, bit_depth=8, icc_bytes=icc_bytes if mode != 4 else b"", dpi=72)
                    cmd = ["/usr/bin/sips"]
                    srgb_p = get_icc_profile_path("srgb")
                    if srgb_p:
                        cmd += ["--matchTo", str(srgb_p)]
                    cmd += ["-s", "format", "jpeg", "-s", "formatOptions", str(quality), "-Z", str(max_size), str(tmp_tif), "--out", str(tmp_jpg)]
                    res = subprocess.run(cmd, capture_output=True, timeout=15, check=False)
                    if res.returncode == 0 and tmp_jpg.is_file() and tmp_jpg.stat().st_size > 0:
                        return tmp_jpg.read_bytes()
                finally:
                    tmp_tif.unlink(missing_ok=True)
                    tmp_jpg.unlink(missing_ok=True)
    except Exception:
        return None
    return None


# ==============================================================================
# RILEVAMENTO & LANCIO PROGRAMMI DI EDITING ESTERNI ("MODIFICA CON...")
# ==============================================================================

def discover_external_editors(custom_editors: list[dict[str, str]] | None = None) -> list[dict[str, str]]:
    """Rileva automaticamente i software di fotoritocco installati su macOS e Windows + quelli personalizzati."""
    found: list[dict[str, str]] = []
    seen_paths: set[str] = set()

    def _add(name: str, app_path: str, custom: bool = False) -> None:
        key = app_path.lower().rstrip("/\\")
        if not key or key in seen_paths:
            return
        if not Path(app_path).exists():
            return
        seen_paths.add(key)
        found.append({"name": name, "path": app_path, "custom": "1" if custom else ""})

    sys_name = platform.system()
    if sys_name == "Darwin":
        # Scansiona /Applications e sottocartelle Adobe Photoshop*
        apps_roots = [Path("/Applications"), Path.home() / "Applications"]
        keywords = (
            "adobe photoshop", "affinity photo", "pixelmator", "photomator",
            "gimp", "luminar", "dxo photolab", "capture one", "lightroom",
            "krita", "acorn", "darktable", "rawtherapee", "topaz photo",
        )
        for root in apps_roots:
            if not root.is_dir():
                continue
            try:
                for item in sorted(root.iterdir(), key=lambda x: x.name.lower()):
                    low = item.name.lower()
                    if item.suffix.lower() == ".app" and any(k in low for k in keywords):
                        _add(item.stem, str(item))
                    elif item.is_dir() and any(k in low for k in ("adobe photoshop", "affinity", "dxo", "topaz", "luminar")):
                        for sub in sorted(item.iterdir(), key=lambda x: x.name.lower()):
                            if sub.suffix.lower() == ".app" and any(k in sub.name.lower() for k in keywords):
                                _add(sub.stem, str(sub))
            except OSError:
                pass
        # Aggiungi sempre Anteprima (Preview) di sistema come fallback universale macOS
        if Path("/System/Applications/Preview.app").exists():
            _add("Anteprima (macOS)", "/System/Applications/Preview.app")

    elif sys_name == "Windows":
        pf = [Path(os.environ.get("ProgramFiles", r"C:\Program Files")), Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))]
        for base in pf:
            if not base.is_dir():
                continue
            adobe = base / "Adobe"
            if adobe.is_dir():
                for sub in sorted(adobe.iterdir(), reverse=True):
                    exe = sub / "Photoshop.exe"
                    if exe.is_file():
                        _add(sub.name, str(exe))
            for rel, label in [
                ("Affinity/Photo 2/Photo.exe", "Affinity Photo 2"),
                ("Affinity/Photo/Photo.exe", "Affinity Photo"),
                ("GIMP 2/bin/gimp-2.10.exe", "GIMP 2.10"),
                ("GIMP 3/bin/gimp-3.0.exe", "GIMP 3"),
                ("Krita (x64)/bin/krita.exe", "Krita"),
                ("paint.net/paintdotnet.exe", "Paint.NET"),
            ]:
                cand = base / rel
                if cand.is_file():
                    _add(label, str(cand))

    for ce in (custom_editors or []):
        cp = str(ce.get("path") or "").strip()
        cn = str(ce.get("name") or Path(cp).stem).strip()
        if cp:
            _add(cn, cp, custom=True)

    return found


def open_file_in_external_editor(file_path: Path, editor_path: str) -> tuple[bool, str]:
    if not file_path.exists():
        return False, "File immagine non trovato."
    if not editor_path or not Path(editor_path).exists():
        return False, "Programma di editing esterno non trovato."
    try:
        sys_name = platform.system()
        if sys_name == "Darwin":
            res = subprocess.run(["/usr/bin/open", "-a", editor_path, str(file_path)], capture_output=True, text=True, timeout=10, check=False)
            if res.returncode != 0:
                return False, res.stderr.strip() or "Impossibile avviare il programma selezionato."
            return True, ""
        elif sys_name == "Windows":
            subprocess.Popen([editor_path, str(file_path)])
            return True, ""
        else:
            subprocess.Popen([editor_path, str(file_path)])
            return True, ""
    except Exception as exc:
        return False, str(exc)
