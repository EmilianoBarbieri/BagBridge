#!/usr/bin/env python3
"""
BagBridge — Motore Metadati XMP Standard Adobe + Catalogazione Cartelle.

Strategia cross-computer (visibile su Windows, macOS, NAS, Adobe Bridge, Lightroom, Photoshop):
  - JPG / JPEG: embedding XMP LOSSLESS diretto nel segmento APP1 (zero ricompressione pixel!)
                + rating MicrosoftPhoto compatibile anche con Esplora File di Windows.
  - PNG:        embedding XMP LOSSLESS diretto nel chunk iTXt (XML:com.adobe.xmp).
  - WebP:       embedding XMP LOSSLESS diretto nel chunk RIFF 'XMP '.
  - RAW, TIFF, PSD, PDF, Video, Audio, 3D e altri file:
                lettura di eventuali pacchetti XMP/EXIF incorporati + scrittura sidecar Adobe
                standard '<nomefile>.xmp' accanto al file (stesso standard di Adobe Bridge/Lightroom,
                portabile tra tutti i computer e sicuro per file RAW o video da molti GB).
  - Cartelle:   salvataggio portabile in '.bagbridge_folder.json' dentro la cartella
                (con attributo nascosto su Windows) + sync automatico Finder Tags su macOS.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import platform
import plistlib
import re
import struct
import subprocess
import threading
import zlib
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as xml_escape

XMP_HEADER_JPEG = b"http://ns.adobe.com/xap/1.0/\x00"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_XMP_KEYWORD = b"XML:com.adobe.xmp\x00\x00\x00\x00\x00"

FOLDER_META_FILENAME = ".bagbridge_folder.json"

# Etichette colore standard compatibili con Adobe Bridge & macOS Finder
LABEL_DEFS: list[dict[str, str]] = [
    {"id": "Red", "name": "Rosso", "color": "#EF4444", "macTag": "Red\n6", "shortcut": "6"},
    {"id": "Orange", "name": "Arancione", "color": "#F97316", "macTag": "Orange\n7", "shortcut": ""},
    {"id": "Yellow", "name": "Giallo", "color": "#EAB308", "macTag": "Yellow\n5", "shortcut": "7"},
    {"id": "Green", "name": "Verde", "color": "#22C55E", "macTag": "Green\n2", "shortcut": "8"},
    {"id": "Blue", "name": "Blu", "color": "#3B82F6", "macTag": "Blue\n4", "shortcut": "9"},
    {"id": "Purple", "name": "Viola", "color": "#A855F7", "macTag": "Purple\n3", "shortcut": ""},
    {"id": "Gray", "name": "Grigio", "color": "#94A3B8", "macTag": "Gray\n1", "shortcut": ""},
]

LABEL_ALIASES: dict[str, str] = {
    "red": "Red",
    "rosso": "Red",
    "select": "Red",
    "orange": "Orange",
    "arancione": "Orange",
    "yellow": "Yellow",
    "giallo": "Yellow",
    "second": "Yellow",
    "green": "Green",
    "verde": "Green",
    "approved": "Green",
    "blue": "Blue",
    "blu": "Blue",
    "review": "Blue",
    "purple": "Purple",
    "viola": "Purple",
    "to do": "Purple",
    "gray": "Gray",
    "grey": "Gray",
    "grigio": "Gray",
}

EMBED_XMP_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def normalize_label(raw: str | None) -> str:
    if not raw:
        return ""
    s = str(raw).strip()
    if not s:
        return ""
    return LABEL_ALIASES.get(s.lower(), s)


def _rating_to_ms_percent(rating: int) -> int:
    mapping = {1: 1, 2: 25, 3: 50, 4: 75, 5: 99}
    return mapping.get(int(rating), 0)


# ==============================================================================
# COSTRUZIONE & PARSING XMP STANDARD ADOBE
# ==============================================================================

def build_xmp_packet(meta: dict[str, Any]) -> bytes:
    rating = int(meta.get("rating", 0) or 0)
    rating = max(-1, min(5, rating))
    label = normalize_label(meta.get("label", ""))
    tags = [str(t).strip() for t in (meta.get("tags") or []) if str(t).strip()]
    notes = str(meta.get("notes") or "").strip()
    now_iso = dt.datetime.now().isoformat(timespec="seconds")

    attrs = [
        'rdf:about=""',
        'xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
        'xmlns:dc="http://purl.org/dc/elements/1.1/"',
        'xmlns:MicrosoftPhoto="http://ns.microsoft.com/photo/1.0/"',
        'xmlns:bagbridge="http://bagbridge.local/ns/1.0/"',
        f'xmp:Rating="{rating}"',
        f'xmp:MetadataDate="{xml_escape(now_iso)}"',
    ]
    if rating > 0:
        attrs.append(f'MicrosoftPhoto:Rating="{_rating_to_ms_percent(rating)}"')
    if label:
        attrs.append(f'xmp:Label="{xml_escape(label)}"')

    children: list[str] = []
    if tags:
        li_items = "".join(f"<rdf:li>{xml_escape(t)}</rdf:li>" for t in tags)
        children.append(f"   <dc:subject><rdf:Bag>{li_items}</rdf:Bag></dc:subject>")
    if notes:
        children.append(
            f'   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">{xml_escape(notes)}</rdf:li></rdf:Alt></dc:description>'
        )

    inner = "\n".join(children)
    if inner:
        desc_block = f"  <rdf:Description {' '.join(attrs)}>\n{inner}\n  </rdf:Description>"
    else:
        desc_block = f"  <rdf:Description {' '.join(attrs)}/>"

    xml_text = (
        '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n'
        '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="BagBridge 1.0">\n'
        ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n'
        f"{desc_block}\n"
        " </rdf:RDF>\n"
        "</x:xmpmeta>\n"
        '<?xpacket end="w"?>'
    )
    return xml_text.encode("utf-8")


def parse_xmp_bytes(raw: bytes) -> dict[str, Any]:
    """Estrae rating, label, tags e note da qualsiasi pacchetto XML/XMP Adobe."""
    res: dict[str, Any] = {"rating": 0, "label": "", "tags": [], "notes": ""}
    if not raw:
        return res
    try:
        text = raw.decode("utf-8", errors="ignore")
    except Exception:
        return res

    # Rating: attributo xmp:Rating="..." oppure elemento <xmp:Rating>...</xmp:Rating>
    m_rat = re.search(r'(?:xmp|xap):Rating\s*=\s*["\'](-?\d+)["\']', text)
    if not m_rat:
        m_rat = re.search(r'<(?:xmp|xap):Rating>\s*(-?\d+)\s*</(?:xmp|xap):Rating>', text)
    if m_rat:
        try:
            res["rating"] = max(-1, min(5, int(m_rat.group(1))))
        except ValueError:
            pass

    # Label colore: xmp:Label="..." oppure <xmp:Label>...</xmp:Label>
    m_lbl = re.search(r'(?:xmp|xap):Label\s*=\s*["\']([^"\']*)["\']', text)
    if not m_lbl:
        m_lbl = re.search(r'<(?:xmp|xap):Label>([^<]*)</(?:xmp|xap):Label>', text)
    if m_lbl:
        res["label"] = normalize_label(_xml_unescape(m_lbl.group(1)))

    # Parole chiave dc:subject
    m_subj = re.search(r"<dc:subject[^>]*>(.*?)</dc:subject>", text, flags=re.DOTALL)
    if m_subj:
        items = re.findall(r"<rdf:li[^>]*>(.*?)</rdf:li>", m_subj.group(1), flags=re.DOTALL)
        seen: set[str] = set()
        clean_tags: list[str] = []
        for it in items:
            val = _xml_unescape(it).strip()
            if val and val.lower() not in seen:
                seen.add(val.lower())
                clean_tags.append(val)
        res["tags"] = clean_tags

    # Note / descrizione dc:description
    m_desc = re.search(r"<dc:description[^>]*>(.*?)</dc:description>", text, flags=re.DOTALL)
    if m_desc:
        m_li = re.search(r"<rdf:li[^>]*>(.*?)</rdf:li>", m_desc.group(1), flags=re.DOTALL)
        if m_li:
            res["notes"] = _xml_unescape(m_li.group(1)).strip()

    return res


def _xml_unescape(s: str) -> str:
    return (
        s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&apos;", "'")
        .replace("&amp;", "&")
    )


def _extract_xmp_from_binary_scan(path: Path, max_bytes: int = 64 * 1024) -> bytes | None:
    """Ricerca ultra-rapida del pacchetto <x:xmpmeta> nei primi 64 KB (e coda solo per WebP/PNG/PDF)."""
    try:
        size = path.stat().st_size
        if size <= 0:
            return None
        ext = path.suffix.lower()
        with path.open("rb") as fh:
            head = fh.read(min(size, max_bytes))
            chunk = head
            idx = chunk.find(b"<x:xmpmeta")
            if idx < 0 and size > max_bytes and ext in {".webp", ".png", ".pdf"}:
                # WebP/PNG/PDF possono posizionare XMP in coda
                tail_len = min(size, 128 * 1024)
                fh.seek(max(0, size - tail_len))
                tail = fh.read(tail_len)
                idx = tail.find(b"<x:xmpmeta")
                if idx >= 0:
                    chunk = tail
            if idx < 0:
                return None
            end = chunk.find(b"</x:xmpmeta>", idx)
            if end < 0:
                # Se il pacchetto XMP era tagliato a cavallo dei 64 KB, leggi un po' di più
                if chunk is head and size > max_bytes:
                    fh.seek(0)
                    chunk = fh.read(min(size, 256 * 1024))
                    idx = chunk.find(b"<x:xmpmeta")
                    end = chunk.find(b"</x:xmpmeta>", idx) if idx >= 0 else -1
                if end < 0:
                    return None
            return chunk[idx : end + len(b"</x:xmpmeta>")]
    except OSError:
        return None


# ==============================================================================
# EMBEDDING LOSSLESS DIRETTO PER JPEG / PNG / WEBP
# ==============================================================================

def _atomic_write_bytes(path: Path, data: bytes) -> None:
    tmp = path.parent / f".bagbridge_tmp_{os.getpid()}_{path.name}"
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _embed_xmp_jpeg(path: Path, xmp_bytes: bytes) -> None:
    data = path.read_bytes()
    if not data.startswith(b"\xff\xd8"):
        raise ValueError("File JPEG non valido")

    payload = XMP_HEADER_JPEG + xmp_bytes
    if len(payload) + 2 > 65535:
        raise ValueError("Pacchetto XMP troppo grande per segmento APP1 JPEG")
    new_seg = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload

    out = bytearray(b"\xff\xd8")
    pos = 2
    inserted = False
    n = len(data)

    while pos < n:
        if data[pos] != 0xFF:
            out.extend(data[pos:])
            break
        marker = data[pos + 1] if pos + 1 < n else 0
        # SOS (Start of Scan) o EOI -> copia tutto il resto così com'è (zero ricompressione!)
        if marker in (0xDA, 0xD9):
            if not inserted:
                out.extend(new_seg)
                inserted = True
            out.extend(data[pos:])
            break
        # Marker standalone senza lunghezza
        if marker in (0x00, 0x01) or (0xD0 <= marker <= 0xD8):
            out.extend(data[pos : pos + 2])
            pos += 2
            continue
        if pos + 4 > n:
            out.extend(data[pos:])
            break
        seg_len = struct.unpack(">H", data[pos + 2 : pos + 4])[0]
        seg_end = pos + 2 + seg_len
        seg_body = data[pos + 4 : seg_end]

        if marker == 0xE1 and seg_body.startswith(XMP_HEADER_JPEG):
            # Sostituisci il vecchio segmento XMP sul posto
            if not inserted:
                out.extend(new_seg)
                inserted = True
        else:
            out.extend(data[pos:seg_end])
            # Inserisci subito dopo APP0 (JFIF) o APP1 (EXIF)
            if not inserted and marker in (0xE0, 0xE1):
                out.extend(new_seg)
                inserted = True
        pos = seg_end

    if not inserted:
        out.extend(new_seg)

    _atomic_write_bytes(path, bytes(out))


def _make_png_chunk(chunk_type: bytes, chunk_data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
    return struct.pack(">I", len(chunk_data)) + chunk_type + chunk_data + struct.pack(">I", crc)


def _embed_xmp_png(path: Path, xmp_bytes: bytes) -> None:
    data = path.read_bytes()
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("File PNG non valido")

    new_chunk = _make_png_chunk(b"iTXt", PNG_XMP_KEYWORD + xmp_bytes)
    out = bytearray(PNG_SIGNATURE)
    pos = len(PNG_SIGNATURE)
    n = len(data)
    inserted = False

    while pos + 8 <= n:
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        cend = pos + 12 + length
        if cend > n:
            out.extend(data[pos:])
            break
        cdata = data[pos + 8 : pos + 8 + length]

        if ctype == b"iTXt" and cdata.startswith(b"XML:com.adobe.xmp\x00"):
            # Salta vecchio XMP (verrà sostituito)
            pos = cend
            continue

        if ctype == b"IEND" and not inserted:
            out.extend(new_chunk)
            inserted = True

        out.extend(data[pos:cend])
        if ctype == b"IHDR" and not inserted:
            out.extend(new_chunk)
            inserted = True
        pos = cend

    if not inserted:
        out.extend(new_chunk)

    _atomic_write_bytes(path, bytes(out))


def _embed_xmp_webp(path: Path, xmp_bytes: bytes) -> None:
    data = path.read_bytes()
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise ValueError("File WebP non valido")

    chunks: list[tuple[bytes, bytes]] = []
    pos = 12
    n = len(data)
    while pos + 8 <= n:
        fourcc = data[pos : pos + 4]
        clen = struct.unpack("<I", data[pos + 4 : pos + 8])[0]
        cstart = pos + 8
        cend = cstart + clen
        if cend > n:
            break
        cdata = data[cstart:cend]
        if fourcc != b"XMP ":
            chunks.append((fourcc, cdata))
        pos = cend + (clen % 2)

    has_vp8x = any(fc == b"VP8X" for fc, _ in chunks)
    if has_vp8x:
        new_chunks = []
        for fc, cd in chunks:
            if fc == b"VP8X" and len(cd) >= 10:
                ba = bytearray(cd)
                ba[0] |= 0x04  # Flag XMP bit
                new_chunks.append((fc, bytes(ba)))
            else:
                new_chunks.append((fc, cd))
        chunks = new_chunks
    else:
        # Leggi dimensioni con Pillow per costruire header VP8X valido
        try:
            from PIL import Image

            with Image.open(path) as im:
                w, h = im.size
                has_alpha = im.mode in ("RGBA", "LA") or "transparency" in im.info
        except Exception as exc:
            raise ValueError(f"Impossibile leggere dimensioni WebP per VP8X: {exc}") from exc

        flags = 0x04 | (0x10 if has_alpha else 0x00)
        w1 = max(0, w - 1)
        h1 = max(0, h - 1)
        vp8x = bytes([flags, 0, 0, 0]) + struct.pack("<I", w1)[:3] + struct.pack("<I", h1)[:3]
        chunks.insert(0, (b"VP8X", vp8x))

    chunks.append((b"XMP ", xmp_bytes))

    body = bytearray(b"WEBP")
    for fc, cd in chunks:
        body.extend(fc)
        body.extend(struct.pack("<I", len(cd)))
        body.extend(cd)
        if len(cd) % 2 == 1:
            body.append(0)

    final = b"RIFF" + struct.pack("<I", len(body)) + bytes(body)
    _atomic_write_bytes(path, final)


# ==============================================================================
# SIDECAR XMP (STANDARD ADOBE BRIDGE) + CARTELLA + MACOS FINDER TAGS
# ==============================================================================

def sidecar_xmp_path(file_path: Path) -> Path:
    # Standard Adobe Bridge: per foto.CR2 -> foto.xmp (se esiste già foto.CR2.xmp lo legge comunque)
    return file_path.with_suffix(".xmp")


def _find_existing_sidecar(file_path: Path) -> Path | None:
    p1 = file_path.with_suffix(".xmp")
    if p1.is_file() and p1 != file_path:
        return p1
    p2 = Path(str(file_path) + ".xmp")
    if p2.is_file():
        return p2
    return None


def _sync_macos_finder_label(target: Path, label: str) -> None:
    """Su macOS sincronizza automaticamente il pallino colore anche nel Finder nativo."""
    if platform.system() != "Darwin":
        return
    try:
        attr = "com.apple.metadata:_kMDItemUserTags"
        if not label:
            subprocess.run(["xattr", "-d", attr, str(target)], capture_output=True, check=False)
            return
        tag_str = next((d["macTag"] for d in LABEL_DEFS if d["id"] == label), f"{label}\n0")
        bplist = plistlib.dumps([tag_str], fmt=plistlib.FMT_BINARY)
        subprocess.run(["xattr", "-wx", attr, bplist.hex(), str(target)], capture_output=True, check=False)
    except Exception:
        pass


def _hide_file_windows(path: Path) -> None:
    if platform.system() != "Windows":
        return
    try:
        import ctypes

        FILE_ATTRIBUTE_HIDDEN = 0x02
        ctypes.windll.kernel32.SetFileAttributesW(str(path), FILE_ATTRIBUTE_HIDDEN)
    except Exception:
        pass


# ==============================================================================
# SINCRONIZZAZIONE BIDIREZIONALE CON ESPLORA RISORSE WINDOWS (ICONE CARTELLE COLORATE)
# ==============================================================================

def get_windows_icons_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "BagBridge" / "icons"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def ensure_windows_label_icons(icons_dir: Path | None = None) -> Path:
    """
    Genera 7 icone cartella Windows 11 colorate (folder_<id>.ico) e 7 pallini menu (dot_<id>.ico)
    ad alta risoluzione (16..256px RGBA) per Esplora Risorse e il menu contestuale.
    """
    out_dir = icons_dir or get_windows_icons_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]

    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return out_dir

    for ld in LABEL_DEFS:
        lid = ld["id"].lower()
        r, g, b = _hex_to_rgb(ld["color"])
        dark_r, dark_g, dark_b = max(0, int(r * 0.72)), max(0, int(g * 0.72)), max(0, int(b * 0.72))
        light_r, light_g, light_b = min(255, int(r + (255 - r) * 0.18)), min(255, int(g + (255 - g) * 0.18)), min(255, int(b + (255 - b) * 0.18))

        # 1. Icona cartella Windows 11 colorata stile Fluent
        folder_ico = out_dir / f"folder_{lid}.ico"
        if not folder_ico.is_file():
            S = 256
            im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
            d = ImageDraw.Draw(im)
            # Lingua superiore scura
            d.rounded_rectangle((14, 34, 118, 92), radius=18, fill=(dark_r, dark_g, dark_b, 255))
            d.rounded_rectangle((14, 54, 242, 124), radius=20, fill=(dark_r, dark_g, dark_b, 255))
            # Foglio bianco interno stile Win11
            d.rounded_rectangle((28, 66, 228, 118), radius=10, fill=(248, 250, 252, 235))
            # Corpo principale della cartella
            d.rounded_rectangle((14, 82, 242, 222), radius=22, fill=(r, g, b, 255))
            # Riflesso superiore morbido
            d.rounded_rectangle((14, 82, 242, 110), radius=16, fill=(light_r, light_g, light_b, 140))
            # Linea inferiore di profondità
            d.rounded_rectangle((18, 206, 238, 222), radius=10, fill=(dark_r, dark_g, dark_b, 180))
            im.save(folder_ico, format="ICO", sizes=sizes)

        # 2. Pallino colore nitido per il menu tasto destro di Esplora Risorse
        dot_ico = out_dir / f"dot_{lid}.ico"
        if not dot_ico.is_file():
            S = 128
            im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
            d = ImageDraw.Draw(im)
            d.ellipse((14, 14, 114, 114), fill=(255, 255, 255, 220))
            d.ellipse((22, 22, 106, 106), fill=(r, g, b, 255))
            im.save(dot_ico, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64)])

    return out_dir


def _notify_windows_shell(target: Path) -> None:
    if platform.system() != "Windows":
        return
    try:
        import ctypes
        from ctypes import c_long, c_uint, c_void_p, c_wchar_p

        shell32 = ctypes.windll.shell32
        shell32.SHChangeNotify.argtypes = [c_long, c_uint, c_wchar_p, c_void_p]
        # SHCNE_UPDATEITEM (0x2000) | SHCNE_ATTRIBUTES (0x0800), SHCNF_PATHW (0x0005) | SHCNF_FLUSH (0x1000)
        shell32.SHChangeNotify(0x2000 | 0x0800, 0x0005 | 0x1000, str(target), None)
        shell32.SHChangeNotify(0x1000, 0x0005, str(target.parent), None)  # SHCNE_UPDATEDIR
    except Exception:
        pass


def _windows_apply_folder_custom_settings(folder: Path, ico_path: str | None, info_tip: str | None) -> bool:
    """
    Usa l'API ufficiale Win32 SHGetSetFolderCustomSettings (shell32.dll) con FCS_FORCEWRITE:
    aggiorna desktop.ini nel formato nativo Windows E forza Esplora Risorse a ridisegnare subito l'icona!
    """
    if platform.system() != "Windows":
        return False
    try:
        import ctypes
        from ctypes import POINTER, Structure, byref, c_int, c_long, c_uint32, c_void_p, c_wchar_p, sizeof

        class SHFOLDERCUSTOMSETTINGS(Structure):
            _fields_ = [
                ("dwSize", c_uint32),
                ("dwMask", c_uint32),
                ("pvid", c_void_p),
                ("pszWebViewTemplate", c_wchar_p),
                ("cchWebViewTemplate", c_uint32),
                ("pszWebViewTemplateVersion", c_wchar_p),
                ("pszInfoTip", c_wchar_p),
                ("cchInfoTip", c_uint32),
                ("pclsid", c_void_p),
                ("dwFlags", c_uint32),
                ("pszIconFile", c_wchar_p),
                ("cchIconFile", c_uint32),
                ("iIconIndex", c_int),
                ("pszLogo", c_wchar_p),
                ("cchLogo", c_uint32),
            ]

        FCSM_INFOTIP = 0x00000004
        FCSM_ICONFILE = 0x00000010
        FCS_FORCEWRITE = 0x00000002

        fcs = SHFOLDERCUSTOMSETTINGS()
        fcs.dwSize = sizeof(SHFOLDERCUSTOMSETTINGS)
        fcs.dwMask = FCSM_ICONFILE | FCSM_INFOTIP
        fcs.pszIconFile = ico_path if ico_path else ""
        fcs.cchIconFile = 0
        fcs.iIconIndex = 0
        fcs.pszInfoTip = info_tip if info_tip else ""
        fcs.cchInfoTip = 0

        shell32 = ctypes.windll.shell32
        shell32.SHGetSetFolderCustomSettings.argtypes = [POINTER(SHFOLDERCUSTOMSETTINGS), c_wchar_p, c_uint32]
        shell32.SHGetSetFolderCustomSettings.restype = c_long
        hr = shell32.SHGetSetFolderCustomSettings(byref(fcs), str(folder), FCS_FORCEWRITE)
        return hr == 0
    except Exception:
        return False


def _sync_windows_explorer_folder_label(folder: Path, label: str) -> None:
    """Sincronizza l'etichetta colore della cartella con Esplora Risorse Windows tramite SHGetSetFolderCustomSettings + desktop.ini."""
    if platform.system() != "Windows" or not folder.is_dir():
        return
    try:
        import ctypes

        k32 = ctypes.windll.kernel32
        FILE_ATTRIBUTE_READONLY = 0x01
        FILE_ATTRIBUTE_HIDDEN = 0x02
        FILE_ATTRIBUTE_SYSTEM = 0x04
        FILE_ATTRIBUTE_NORMAL = 0x80

        ini_path = folder / "desktop.ini"
        if not label:
            _windows_apply_folder_custom_settings(folder, None, None)
            if ini_path.is_file():
                try:
                    txt = ini_path.read_text(encoding="utf-16", errors="ignore")
                    if "ShellClassInfo" not in txt:
                        txt = ini_path.read_text(encoding="utf-8", errors="ignore")
                except OSError:
                    txt = ""
                if "BagBridge" in txt or "folder_" in txt or not txt.strip():
                    k32.SetFileAttributesW(str(ini_path), FILE_ATTRIBUTE_NORMAL)
                    ini_path.unlink(missing_ok=True)
                    cur_attr = k32.GetFileAttributesW(str(folder))
                    if cur_attr != 0xFFFFFFFF:
                        k32.SetFileAttributesW(str(folder), cur_attr & ~FILE_ATTRIBUTE_READONLY)
            _notify_windows_shell(folder)
            return

        icons_dir = ensure_windows_label_icons()
        ico_file = icons_dir / f"folder_{label.lower()}.ico"
        if not ico_file.is_file():
            return

        lbl_name = next((d["name"] for d in LABEL_DEFS if d["id"] == label), label)
        # 1. Usa l'API ufficiale Windows Shell così l'icona in Esplora Risorse si aggiorna LIVE!
        api_ok = _windows_apply_folder_custom_settings(folder, str(ico_file), f"Etichetta BagBridge: {lbl_name}")

        # 2. Assicura il marcatore ;BagBridgeLabel=... nel desktop.ini (e fallback se l'API fallisce)
        ini_content = (
            "[.ShellClassInfo]\r\n"
            f"IconResource={str(ico_file)},0\r\n"
            f"InfoTip=Etichetta BagBridge: {lbl_name}\r\n"
            f";BagBridgeLabel={label}\r\n"
        )
        if not api_ok or not ini_path.is_file():
            if ini_path.is_file():
                k32.SetFileAttributesW(str(ini_path), FILE_ATTRIBUTE_NORMAL)
            ini_path.write_bytes(b"\xff\xfe" + ini_content.encode("utf-16-le"))
            k32.SetFileAttributesW(str(ini_path), FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
            cur_attr = k32.GetFileAttributesW(str(folder))
            if cur_attr != 0xFFFFFFFF:
                k32.SetFileAttributesW(str(folder), cur_attr | FILE_ATTRIBUTE_READONLY)
        else:
            try:
                raw_b = ini_path.read_bytes()
                is_utf16 = raw_b.startswith((b"\xff\xfe", b"\xfe\xff"))
                txt = raw_b.decode("utf-16" if is_utf16 else "utf-8", errors="ignore")
                txt = re.sub(r"(?m)^;BagBridgeLabel=.*\r?\n?", "", txt).rstrip() + f"\r\n;BagBridgeLabel={label}\r\n"
                k32.SetFileAttributesW(str(ini_path), FILE_ATTRIBUTE_NORMAL)
                ini_path.write_bytes((b"\xff\xfe" + txt.encode("utf-16-le")) if is_utf16 else txt.encode("utf-8"))
                k32.SetFileAttributesW(str(ini_path), FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
            except OSError:
                pass
        _notify_windows_shell(folder)
    except Exception:
        pass


def _read_windows_explorer_folder_label(folder: Path) -> str:
    ini_path = folder / "desktop.ini"
    if not ini_path.is_file():
        return ""
    try:
        raw_b = ini_path.read_bytes()
        txt = raw_b.decode("utf-16" if raw_b.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8", errors="ignore")
        m = re.search(r";\s*BagBridgeLabel\s*=\s*([A-Za-z]+)", txt)
        if m:
            return normalize_label(m.group(1))
        m2 = re.search(r"folder_(red|orange|yellow|green|blue|purple|gray)\.ico", txt, flags=re.IGNORECASE)
        if m2:
            return normalize_label(m2.group(1))
    except OSError:
        pass
    return ""


# ==============================================================================
# CACHE IN MEMORIA METADATI (ELIMINA I/O RIPETUTO SU CARTELLE GRANDI / NAS)
# ==============================================================================

_META_CACHE: dict[str, tuple[tuple[Any, ...], dict[str, Any]]] = {}
_META_CACHE_LOCK = threading.Lock()
_META_CACHE_MAX = 8000

SKIP_BINARY_XMP_SCAN_EXTS = {
    ".mp4", ".mov", ".m4v", ".mkv", ".avi", ".wmv", ".webm", ".mts", ".m2ts",
    ".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".aiff", ".opus",
    ".zip", ".7z", ".rar", ".tar", ".gz", ".iso", ".dmg", ".pkg",
    ".exe", ".dll", ".msi", ".bat", ".cmd", ".ps1", ".lnk", ".url",
    ".blend", ".fbx", ".obj", ".stl", ".glb", ".gltf", ".c4d", ".max", ".abc",
    ".txt", ".md", ".json", ".csv", ".log", ".py", ".js", ".css", ".html",
    ".gdoc", ".gsheet", ".gslides",
}


def invalidate_metadata_cache(path: Path | None = None) -> None:
    with _META_CACHE_LOCK:
        if path is None:
            _META_CACHE.clear()
        else:
            _META_CACHE.pop(str(path).lower(), None)


def _metadata_fingerprint(path: Path, is_dir: bool, stat_obj: os.stat_result | None = None) -> tuple[Any, ...]:
    if is_dir:
        mf = path / FOLDER_META_FILENAME
        di = path / "desktop.ini"
        try:
            mf_mt = mf.stat().st_mtime_ns if mf.is_file() else 0
        except OSError:
            mf_mt = 0
        try:
            di_mt = di.stat().st_mtime_ns if di.is_file() else 0
        except OSError:
            di_mt = 0
        return ("d", mf_mt, di_mt)

    st = stat_obj
    if st is None:
        try:
            st = path.stat()
        except OSError:
            return ("f", 0, 0, 0)
    sc_mt = 0
    sc = _find_existing_sidecar(path)
    if sc is not None:
        try:
            sc_mt = sc.stat().st_mtime_ns
        except OSError:
            sc_mt = 0
    return ("f", st.st_mtime_ns, st.st_size, sc_mt)


def read_item_metadata_cached(
    path: Path,
    is_dir: bool | None = None,
    stat_obj: os.stat_result | None = None,
) -> dict[str, Any]:
    """Lettura metadati con cache LRU in memoria validata da mtime/size/sidecar (100x più veloce!)."""
    if is_dir is None:
        is_dir = path.is_dir()
    key = str(path).lower()
    fp = _metadata_fingerprint(path, is_dir, stat_obj)
    with _META_CACHE_LOCK:
        hit = _META_CACHE.get(key)
        if hit and hit[0] == fp:
            val = hit[1]
            return {
                "rating": val["rating"],
                "label": val["label"],
                "tags": list(val["tags"]),
                "notes": val["notes"],
                "storage": val["storage"],
            }

    fresh = read_item_metadata(path)
    with _META_CACHE_LOCK:
        if len(_META_CACHE) >= _META_CACHE_MAX:
            # Svuota metà delle voci più vecchie
            for old_k in list(_META_CACHE.keys())[: _META_CACHE_MAX // 2]:
                _META_CACHE.pop(old_k, None)
        _META_CACHE[key] = (fp, fresh)
    return {
        "rating": fresh["rating"],
        "label": fresh["label"],
        "tags": list(fresh["tags"]),
        "notes": fresh["notes"],
        "storage": fresh["storage"],
    }


# ==============================================================================
# API PUBBLICHE: LETTURA E SCRITTURA METADATI PER FILE E CARTELLE
# ==============================================================================

def read_item_metadata(path: Path) -> dict[str, Any]:
    """Legge rating, etichetta colore, tag e note da un file (embedded XMP / sidecar) o cartella."""
    base: dict[str, Any] = {
        "rating": 0,
        "label": "",
        "tags": [],
        "notes": "",
        "storage": "none",
    }

    if path.is_dir():
        meta_file = path / FOLDER_META_FILENAME
        if meta_file.is_file():
            try:
                loaded = json.loads(meta_file.read_text(encoding="utf-8"))
                base["rating"] = max(-1, min(5, int(loaded.get("rating", 0) or 0)))
                base["label"] = normalize_label(loaded.get("label", ""))
                base["tags"] = [str(x).strip() for x in (loaded.get("tags") or []) if str(x).strip()]
                base["notes"] = str(loaded.get("notes") or "").strip()
                base["storage"] = "folder_meta"
                # Su macOS: se il Finder ha un tag colore aggiornato non ancora presente, sincronizzalo
                if platform.system() == "Darwin" and not base["label"]:
                    fl = _read_macos_finder_label(path)
                    if fl:
                        base["label"] = fl
                return base
            except Exception:
                pass
        if platform.system() == "Darwin":
            lbl = _read_macos_finder_label(path)
            if lbl:
                base["label"] = lbl
                base["storage"] = "macos_finder"
        elif platform.system() == "Windows":
            lbl = _read_windows_explorer_folder_label(path)
            if lbl:
                base["label"] = lbl
                base["storage"] = "windows_explorer"
        return base

    # 1. Cerca prima eventuale sidecar .xmp (standard Bridge ha priorità sui RAW/video)
    sidecar = _find_existing_sidecar(path)
    if sidecar is not None:
        try:
            parsed = parse_xmp_bytes(sidecar.read_bytes())
            parsed["storage"] = "sidecar_xmp"
            if platform.system() == "Darwin" and not parsed.get("label"):
                fl = _read_macos_finder_label(path)
                if fl:
                    parsed["label"] = fl
            return parsed
        except Exception:
            pass

    # 2. Cerca pacchetto XMP incorporato nel file stesso (JPG, PNG, WebP, TIFF, PSD, DNG, PDF...)
    ext = path.suffix.lower()
    if ext not in SKIP_BINARY_XMP_SCAN_EXTS:
        raw_xmp = _extract_xmp_from_binary_scan(path)
        if raw_xmp:
            parsed = parse_xmp_bytes(raw_xmp)
            parsed["storage"] = "embedded_xmp"
            if platform.system() == "Darwin" and not parsed.get("label"):
                fl = _read_macos_finder_label(path)
                if fl:
                    parsed["label"] = fl
            return parsed

    # 3. Su macOS: leggi eventuali tag messi direttamente dal Finder sui file!
    if platform.system() == "Darwin":
        fl = _read_macos_finder_label(path)
        if fl:
            base["label"] = fl
            base["storage"] = "macos_finder"

    return base


def _read_macos_finder_label(target: Path) -> str:
    try:
        res = subprocess.run(
            ["xattr", "-px", "com.apple.metadata:_kMDItemUserTags", str(target)],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return ""
        raw = bytes.fromhex(re.sub(r"\s+", "", res.stdout))
        arr = plistlib.loads(raw)
        if isinstance(arr, list) and arr:
            first = str(arr[0]).split("\n")[0].strip()
            return normalize_label(first)
    except Exception:
        return ""
    return ""


def write_item_metadata(
    path: Path,
    updates: dict[str, Any],
    embed_supported: bool = True,
    sync_os_labels: bool = True,
) -> dict[str, Any]:
    """
    Salva rating, etichetta colore, parole chiave e note in modo portabile tra computer:
      - Cartelle -> .bagbridge_folder.json dentro la cartella + Finder Tag su macOS + icona colorata Esplora Risorse su Windows
      - JPG / PNG / WebP -> incorporato LOSSLESS nel file stesso (zero perdita qualità!)
      - RAW / TIFF / PSD / Video / PDF / altri -> sidecar standard Adobe .xmp accanto al file
    """
    current = read_item_metadata(path)
    merged = {
        "rating": max(-1, min(5, int(updates["rating"]))) if "rating" in updates else current["rating"],
        "label": normalize_label(updates["label"]) if "label" in updates else current["label"],
        "tags": (
            [str(t).strip() for t in (updates["tags"] or []) if str(t).strip()]
            if "tags" in updates
            else current["tags"]
        ),
        "notes": str(updates["notes"]).strip() if "notes" in updates else current["notes"],
    }

    if path.is_dir():
        meta_file = path / FOLDER_META_FILENAME
        payload = {
            **merged,
            "updatedAt": dt.datetime.now().isoformat(timespec="seconds"),
            "app": "BagBridge 1.2",
        }
        tmp = path / f".bagbridge_folder_tmp_{os.getpid()}.json"
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, meta_file)
        _hide_file_windows(meta_file)
        if sync_os_labels:
            _sync_macos_finder_label(path, merged["label"])
            _sync_windows_explorer_folder_label(path, merged["label"])
        merged["storage"] = "folder_meta"
        invalidate_metadata_cache(path)
        return merged

    xmp_bytes = build_xmp_packet(merged)
    ext = path.suffix.lower()

    if embed_supported and ext in EMBED_XMP_EXTS:
        try:
            if ext in (".jpg", ".jpeg"):
                _embed_xmp_jpeg(path, xmp_bytes)
            elif ext == ".png":
                _embed_xmp_png(path, xmp_bytes)
            elif ext == ".webp":
                _embed_xmp_webp(path, xmp_bytes)
            old_sc = _find_existing_sidecar(path)
            if old_sc and old_sc.stem == path.stem and old_sc.with_suffix(ext) == path:
                has_raw_sibling = any(
                    path.with_suffix(rext).is_file()
                    for rext in (".cr2", ".cr3", ".nef", ".arw", ".dng", ".raf", ".orf", ".rw2", ".CR2", ".CR3", ".NEF", ".ARW", ".DNG")
                )
                if not has_raw_sibling:
                    old_sc.write_bytes(xmp_bytes)
            if sync_os_labels:
                _sync_macos_finder_label(path, merged["label"])
                _notify_windows_shell(path)
            merged["storage"] = "embedded_xmp"
            invalidate_metadata_cache(path)
            return merged
        except Exception:
            pass

    sc_path = sidecar_xmp_path(path)
    if sc_path == path:
        sc_path = Path(str(path) + ".xmp")
    _atomic_write_bytes(sc_path, xmp_bytes)
    if sync_os_labels:
        _sync_macos_finder_label(path, merged["label"])
        _notify_windows_shell(path)
    merged["storage"] = "sidecar_xmp"
    invalidate_metadata_cache(path)
    return merged


def read_exif_summary(path: Path) -> dict[str, Any]:
    """Legge info tecniche rapide (risoluzione, fotocamera, ISO, diaframma, tempi, profilo)."""
    info: dict[str, Any] = {}
    if path.is_dir():
        return info
    ext = path.suffix.lower()
    try:
        from PIL import ExifTags, Image

        if ext in {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".gif", ".psd", ".tga", ".ico", ".heic", ".heif", ".avif"}:
            with Image.open(path) as im:
                info["width"], info["height"] = im.size
                info["mode"] = im.mode
                info["format"] = im.format or ext.lstrip(".").upper()
                icc_raw = im.info.get("icc_profile")
                if icc_raw:
                    try:
                        from PIL import ImageCms
                        prof = ImageCms.ImageCmsProfile(io.BytesIO(icc_raw))
                        desc = ImageCms.getProfileDescription(prof).strip()
                        if desc:
                            info["colorProfile"] = desc
                    except Exception:
                        info["colorProfile"] = "ICC Embedded"
                exif = im.getexif()
                if exif:
                    tag_map = ExifTags.TAGS
                    raw_exif: dict[str, Any] = {}
                    for k, v in exif.items():
                        name = tag_map.get(k, str(k))
                        raw_exif[name] = v
                    # Sub-IFD EXIF (0x8769)
                    try:
                        sub = exif.get_ifd(0x8769)
                        for k, v in sub.items():
                            name = tag_map.get(k, str(k))
                            raw_exif[name] = v
                    except Exception:
                        pass
                    if raw_exif.get("Make") or raw_exif.get("Model"):
                        cam = f"{raw_exif.get('Make', '')} {raw_exif.get('Model', '')}".strip()
                        info["camera"] = re.sub(r"\s+", " ", cam)
                    if raw_exif.get("LensModel"):
                        info["lens"] = str(raw_exif["LensModel"]).strip()
                    if raw_exif.get("DateTimeOriginal") or raw_exif.get("DateTime"):
                        info["dateTaken"] = str(raw_exif.get("DateTimeOriginal") or raw_exif.get("DateTime"))
                    if raw_exif.get("ISOSpeedRatings"):
                        iso = raw_exif["ISOSpeedRatings"]
                        info["iso"] = iso[0] if isinstance(iso, (tuple, list)) else iso
                    if raw_exif.get("FNumber"):
                        try:
                            info["aperture"] = f"f/{float(raw_exif['FNumber']):.1f}"
                        except Exception:
                            pass
                    if raw_exif.get("ExposureTime"):
                        try:
                            et = float(raw_exif["ExposureTime"])
                            info["shutter"] = f"1/{int(round(1 / et))}s" if 0 < et < 1 else f"{et:.1f}s"
                        except Exception:
                            pass
                    if raw_exif.get("FocalLength"):
                        try:
                            info["focalLength"] = f"{float(raw_exif['FocalLength']):.0f}mm"
                        except Exception:
                            pass
    except Exception:
        pass

    # Fallback nativo macOS (zero dipendenze Pillow): legge dimensioni ed EXIF via sips + mdls
    if not info and platform.system() == "Darwin":
        try:
            res = subprocess.run(
                [
                    "/usr/bin/sips",
                    "-g", "pixelWidth",
                    "-g", "pixelHeight",
                    "-g", "format",
                    "-g", "space",
                    "-g", "profile",
                    str(path),
                ],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            if res.returncode == 0:
                for line in res.stdout.splitlines():
                    if ":" not in line:
                        continue
                    k, v = [p.strip() for p in line.split(":", 1)]
                    if not v or v == "<nil>":
                        continue
                    if k == "pixelWidth" and v.isdigit():
                        info["width"] = int(v)
                    elif k == "pixelHeight" and v.isdigit():
                        info["height"] = int(v)
                    elif k == "format":
                        info["format"] = v.upper()
                    elif k == "space":
                        info["mode"] = v
                    elif k == "profile":
                        info["colorProfile"] = v
        except Exception:
            pass

        try:
            res = subprocess.run(
                [
                    "/usr/bin/mdls",
                    "-name", "kMDItemAcquisitionMake",
                    "-name", "kMDItemAcquisitionModel",
                    "-name", "kMDItemLensModel",
                    "-name", "kMDItemISOSpeed",
                    "-name", "kMDItemFNumber",
                    "-name", "kMDItemExposureTimeSeconds",
                    "-name", "kMDItemFocalLength",
                    "-name", "kMDItemContentCreationDate",
                    str(path),
                ],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            if res.returncode == 0:
                md: dict[str, str] = {}
                for line in res.stdout.splitlines():
                    if "=" not in line:
                        continue
                    k, v = [p.strip() for p in line.split("=", 1)]
                    if v and v != "(null)":
                        md[k] = v.strip('"')
                make = md.get("kMDItemAcquisitionMake", "")
                model = md.get("kMDItemAcquisitionModel", "")
                if make or model:
                    info["camera"] = re.sub(r"\s+", " ", f"{make} {model}".strip())
                if md.get("kMDItemLensModel"):
                    info["lens"] = md["kMDItemLensModel"]
                if md.get("kMDItemContentCreationDate"):
                    info["dateTaken"] = md["kMDItemContentCreationDate"][:19].replace("-", ":")
                if md.get("kMDItemISOSpeed"):
                    try:
                        info["iso"] = int(float(md["kMDItemISOSpeed"]))
                    except ValueError:
                        pass
                if md.get("kMDItemFNumber"):
                    try:
                        info["aperture"] = f"f/{float(md['kMDItemFNumber']):.1f}"
                    except ValueError:
                        pass
                if md.get("kMDItemExposureTimeSeconds"):
                    try:
                        et = float(md["kMDItemExposureTimeSeconds"])
                        info["shutter"] = f"1/{int(round(1 / et))}s" if 0 < et < 1 else f"{et:.1f}s"
                    except ValueError:
                        pass
                if md.get("kMDItemFocalLength"):
                    try:
                        info["focalLength"] = f"{float(md['kMDItemFocalLength']):.0f}mm"
                    except ValueError:
                        pass
        except Exception:
            pass
    # Supporto nativo metadati dimensioni/bit-depth/profilo ICC per PSD & PSB salvati da editor esterni
    if path.suffix.lower() in (".psd", ".psb"):
        try:
            from pro_formats import read_psd_psb_info
            pinfo = read_psd_psb_info(path)
            for k, v in pinfo.items():
                if v and not info.get(k):
                    info[k] = v
        except Exception:
            pass
    return info


# ==============================================================================
# INDICIZZATORE EXIF VELOCE PER RICERCA AVANZATA IN LIBRERIA (MACOS + WINDOWS)
# ==============================================================================
_EXIF_INDEX_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def _clean_camera_name(make: str, model: str) -> str:
    mk = re.sub(r"\s+", " ", (make or "").strip())
    md = re.sub(r"\s+", " ", (model or "").strip())
    if not mk:
        return md
    if not md:
        return mk
    # Evita duplicati tipo "NIKON CORPORATION NIKON D810" -> "NIKON D810"
    mk_first = mk.split()[0].lower()
    if md.lower().startswith(mk_first):
        return md
    return f"{mk} {md}"


def _parse_tiff_exif_header(path: Path) -> dict[str, Any]:
    """Parser binario ultra-veloce EXIF/TIFF-IFD puro Python (legge NEF, ARW, CR2, DNG, TIF, JPG in <1ms)."""
    import struct

    out: dict[str, Any] = {}
    try:
        with path.open("rb") as fh:
            head = fh.read(262144)  # primi 256 KB bastano per header EXIF/IFD
    except OSError:
        return out
    if len(head) < 16:
        return out

    tiff_off = -1
    if head[:2] in (b"II", b"MM") and head[2:4] in (b"*\x00", b"\x00*"):
        tiff_off = 0
    elif head[:2] == b"\xff\xd8":
        # JPEG: cerca marker APP1 Exif\0\0
        pos = 2
        while pos + 4 < len(head):
            if head[pos] != 0xFF:
                break
            marker = head[pos + 1]
            if marker in (0xDA, 0xD9):
                break
            seg_len = struct.unpack(">H", head[pos + 2 : pos + 4])[0]
            if marker == 0xE1 and head[pos + 4 : pos + 10] == b"Exif\x00\x00":
                tiff_off = pos + 10
                break
            pos += 2 + seg_len
    if tiff_off < 0 or tiff_off + 8 > len(head):
        return out

    endian = "<" if head[tiff_off : tiff_off + 2] == b"II" else ">"
    ifd0_rel = struct.unpack(endian + "I", head[tiff_off + 4 : tiff_off + 8])[0]

    def _read_ifd(rel_off: int) -> dict[int, Any]:
        tags: dict[int, Any] = {}
        base = tiff_off + rel_off
        if base + 2 > len(head):
            return tags
        cnt = struct.unpack(endian + "H", head[base : base + 2])[0]
        if cnt > 256:
            return tags
        type_sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}
        for i in range(cnt):
            ent = base + 2 + i * 12
            if ent + 12 > len(head):
                break
            tag, typ, num = struct.unpack(endian + "HHI", head[ent : ent + 8])
            val_raw = head[ent + 8 : ent + 12]
            sz = type_sizes.get(typ, 1) * num
            if sz <= 4:
                data = val_raw[:sz]
            else:
                voff = struct.unpack(endian + "I", val_raw)[0]
                abs_v = tiff_off + voff
                if abs_v < 0 or abs_v + sz > len(head):
                    continue
                data = head[abs_v : abs_v + sz]
            if typ == 2:
                tags[tag] = data.split(b"\x00", 1)[0].decode("utf-8", errors="ignore").strip()
            elif typ == 3 and num >= 1 and len(data) >= 2:
                tags[tag] = struct.unpack(endian + "H", data[:2])[0]
            elif typ == 4 and num >= 1 and len(data) >= 4:
                tags[tag] = struct.unpack(endian + "I", data[:4])[0]
            elif typ == 5 and num >= 1 and len(data) >= 8:
                n, d = struct.unpack(endian + "II", data[:8])
                tags[tag] = (n / d) if d else 0.0
            elif typ == 10 and num >= 1 and len(data) >= 8:
                n, d = struct.unpack(endian + "ii", data[:8])
                tags[tag] = (n / d) if d else 0.0
        return tags

    t0 = _read_ifd(ifd0_rel)
    sub_tags: dict[int, Any] = {}
    if 0x8769 in t0 and isinstance(t0[0x8769], int):
        sub_tags = _read_ifd(t0[0x8769])
    all_t = {**t0, **sub_tags}

    cam = _clean_camera_name(str(all_t.get(0x010F, "")), str(all_t.get(0x0110, "")))
    if cam:
        out["camera"] = cam
    lens = str(all_t.get(0xA434, "") or "").strip()
    if lens:
        out["lens"] = lens
    if isinstance(all_t.get(0x920A), (int, float)) and all_t[0x920A] > 0:
        fm = float(all_t[0x920A])
        out["focalMm"] = round(fm, 1)
        out["focal"] = f"{fm:.0f}mm"
    if isinstance(all_t.get(0x829D), (int, float)) and all_t[0x829D] > 0:
        fn = float(all_t[0x829D])
        out["fNumber"] = round(fn, 1)
        out["aperture"] = f"f/{fn:.1f}"
    w = all_t.get(0xA002) or all_t.get(0x0100)
    h = all_t.get(0xA003) or all_t.get(0x0101)
    if isinstance(w, int) and isinstance(h, int) and w > 32 and h > 32:
        out["width"] = w
        out["height"] = h
    dt_raw = str(all_t.get(0x9003) or all_t.get(0x0132) or "").strip()
    if len(dt_raw) >= 10:
        out["dateTaken"] = dt_raw[:10].replace(":", "-")
    return out


def _normalize_exif_record(raw: dict[str, Any], path: Path, mtime_iso: str = "") -> dict[str, Any]:
    cam = str(raw.get("camera") or "").strip()
    if cam:
        parts = cam.split()
        if len(parts) >= 3 and parts[0].lower() == parts[2].lower():
            cam = " ".join(parts[2:])
        elif len(parts) >= 2 and parts[0].lower() == parts[1].lower():
            cam = " ".join(parts[1:])
    lens = str(raw.get("lens") or "").strip()
    focal_mm = raw.get("focalMm")
    focal_str = str(raw.get("focal") or raw.get("focalLength") or "").strip()
    if focal_mm is None and focal_str:
        m = re.search(r"(\d+(?:\.\d+)?)", focal_str)
        if m:
            focal_mm = round(float(m.group(1)), 1)
    if focal_mm is not None and not focal_str:
        focal_str = f"{float(focal_mm):.0f}mm"

    f_num = raw.get("fNumber")
    ap_str = str(raw.get("aperture") or "").strip()
    if f_num is None and ap_str:
        m = re.search(r"(\d+(?:\.\d+)?)", ap_str)
        if m:
            f_num = round(float(m.group(1)), 1)
    if f_num is not None and not ap_str:
        ap_str = f"f/{float(f_num):.1f}"

    w = int(raw.get("width") or 0)
    h = int(raw.get("height") or 0)
    res_str = f"{w}×{h}" if (w > 0 and h > 0) else ""
    mp = round((w * h) / 1_000_000.0, 1) if (w > 0 and h > 0) else 0.0

    dt_raw = str(raw.get("dateTaken") or "").strip()
    date_day = ""
    if len(dt_raw) >= 10:
        m = re.match(r"(\d{4})[-:](\d{2})[-:](\d{2})", dt_raw)
        if m:
            date_day = f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    if not date_day and len(mtime_iso) >= 10:
        date_day = mtime_iso[:10]
    ym = date_day[:7] if len(date_day) >= 7 else ""

    return {
        "camera": cam,
        "lens": lens,
        "focal": focal_str,
        "focalMm": focal_mm,
        "aperture": ap_str,
        "fNumber": f_num,
        "width": w,
        "height": h,
        "resolution": res_str,
        "megapixels": mp,
        "dateTaken": date_day,
        "yearMonth": ym,
        "ext": path.suffix.lstrip(".").upper(),
    }


def read_folder_exif_index(file_records: list[tuple[Path, int, int, str]]) -> dict[str, dict[str, Any]]:
    """
    Indicizza velocemente i metadati EXIF per tutti i file immagine/RAW di una cartella.
    - macOS: batch Spotlight mdls (-plist -) + parser binario TIFF/RAW per dischi non indicizzati
    - Windows/Linux: parser binario TIFF/RAW + fallback Pillow in parallelo (ThreadPoolExecutor)
    """
    import plistlib
    from concurrent.futures import ThreadPoolExecutor

    result: dict[str, dict[str, Any]] = {}
    to_fetch: list[tuple[Path, int, int, str]] = []

    for p, mtime_ns, size, mtime_iso in file_records:
        ckey = (str(p), mtime_ns, size)
        cached = _EXIF_INDEX_CACHE.get(ckey)
        if cached is not None:
            result[str(p)] = cached
        else:
            to_fetch.append((p, mtime_ns, size, mtime_iso))

    if not to_fetch:
        return result

    # 1. Su macOS: batch mdls -plist - (60 file per chiamata -> ~0.08s!)
    mdls_hits: dict[str, dict[str, Any]] = {}
    if platform.system() == "Darwin":
        fields = [
            "kMDItemAcquisitionMake", "kMDItemAcquisitionModel", "kMDItemLensModel",
            "kMDItemFocalLength", "kMDItemFNumber", "kMDItemPixelWidth",
            "kMDItemPixelHeight", "kMDItemContentCreationDate",
        ]
        batch_sz = 55
        for start in range(0, len(to_fetch), batch_sz):
            chunk = to_fetch[start : start + batch_sz]
            cmd = ["/usr/bin/mdls", "-plist", "-"]
            for fld in fields:
                cmd.extend(["-name", fld])
            cmd.extend([str(rec[0]) for rec in chunk])
            try:
                proc = subprocess.run(cmd, capture_output=True, timeout=6, check=False)
                if proc.returncode == 0 and proc.stdout:
                    plist_obj = plistlib.loads(proc.stdout)
                    items_pl = plist_obj if isinstance(plist_obj, list) else [plist_obj]
                    if len(items_pl) == len(chunk):
                        for rec, pl in zip(chunk, items_pl):
                            if not isinstance(pl, dict):
                                continue
                            raw: dict[str, Any] = {}
                            cam = _clean_camera_name(str(pl.get("kMDItemAcquisitionMake") or ""), str(pl.get("kMDItemAcquisitionModel") or ""))
                            if cam:
                                raw["camera"] = cam
                            if pl.get("kMDItemLensModel"):
                                raw["lens"] = str(pl["kMDItemLensModel"]).strip()
                            if pl.get("kMDItemFocalLength"):
                                try:
                                    raw["focalMm"] = round(float(pl["kMDItemFocalLength"]), 1)
                                except Exception:
                                    pass
                            if pl.get("kMDItemFNumber"):
                                try:
                                    raw["fNumber"] = round(float(pl["kMDItemFNumber"]), 1)
                                except Exception:
                                    pass
                            if pl.get("kMDItemPixelWidth"):
                                try:
                                    raw["width"] = int(pl["kMDItemPixelWidth"])
                                except Exception:
                                    pass
                            if pl.get("kMDItemPixelHeight"):
                                try:
                                    raw["height"] = int(pl["kMDItemPixelHeight"])
                                except Exception:
                                    pass
                            cdt = pl.get("kMDItemContentCreationDate")
                            if cdt is not None:
                                raw["dateTaken"] = str(cdt)[:10]
                            if raw:
                                mdls_hits[str(rec[0])] = raw
            except Exception:
                pass

    def _resolve_one(rec: tuple[Path, int, int, str]) -> tuple[str, tuple[str, int, int], dict[str, Any]]:
        p, mtime_ns, size, mtime_iso = rec
        raw = dict(mdls_hits.get(str(p)) or {})
        # Se mancano camera/lente/focale/risoluzione (es. Windows o disco esterno non indicizzato), usa parser binario veloce!
        if not raw.get("camera") or not raw.get("width"):
            bin_ex = _parse_tiff_exif_header(p)
            for k, v in bin_ex.items():
                if v and not raw.get(k):
                    raw[k] = v
        # Ultimo fallback per PNG/WebP/HEIC/RAF dove serve Pillow o sips
        if not raw.get("width"):
            ex = read_exif_summary(p)
            for k, v in ex.items():
                if v and not raw.get(k):
                    raw[k] = v
        norm = _normalize_exif_record(raw, p, mtime_iso)
        return str(p), (str(p), mtime_ns, size), norm

    with ThreadPoolExecutor(max_workers=8) as pool:
        for p_str, ckey, norm in pool.map(_resolve_one, to_fetch):
            _EXIF_INDEX_CACHE[ckey] = norm
            result[p_str] = norm

    # Mantieni cache entro 12.000 voci
    if len(_EXIF_INDEX_CACHE) > 12000:
        for k in list(_EXIF_INDEX_CACHE.keys())[:3000]:
            _EXIF_INDEX_CACHE.pop(k, None)

    return result


# ==============================================================================
# LETTURA CURVE / STILI NATIVI FOTOCAMERA DAI MAKERNOTES RAW (FUJI, NIKON, SONY, CANON)
# ==============================================================================

_FUJI_FILM_MODES: dict[int, tuple[str, str]] = {
    0x0000: ("fuji_provia", "Fujifilm Provia / Standard"),
    0x0100: ("fuji_astia", "Fujifilm Studio Portrait"),
    0x0110: ("fuji_astia", "Fujifilm Studio Portrait (Enhanced)"),
    0x0120: ("fuji_astia", "Fujifilm Astia / Soft"),
    0x0130: ("fuji_astia", "Fujifilm Studio Portrait"),
    0x0200: ("fuji_velvia", "Fujifilm Velvia / Vivid"),
    0x0300: ("fuji_astia", "Fujifilm Astia / Soft"),
    0x0400: ("fuji_velvia", "Fujifilm Velvia / Vivid"),
    0x0500: ("fuji_pro_neg_std", "Fujifilm PRO Neg. Std"),
    0x0501: ("fuji_pro_neg_hi", "Fujifilm PRO Neg. Hi"),
    0x0600: ("fuji_classic_chrome", "Fujifilm Classic Chrome"),
    0x0700: ("fuji_eterna", "Fujifilm Eterna / Cinema"),
    0x0800: ("fuji_classic_neg", "Fujifilm Classic Neg."),
    0x0900: ("fuji_eterna_bleach", "Fujifilm Eterna Bleach Bypass"),
    0x0A00: ("fuji_nostalgic_neg", "Fujifilm Nostalgic Neg."),
    0x0B00: ("fuji_reala_ace", "Fujifilm Reala Ace"),
}

_FUJI_BW_SAT_MODES: dict[int, tuple[str, str]] = {
    0x0300: ("fuji_acros", "Fujifilm B&W"),
    0x0301: ("fuji_acros_r", "Fujifilm B&W + Filtro Rosso"),
    0x0302: ("fuji_acros", "Fujifilm B&W + Filtro Giallo"),
    0x0303: ("fuji_acros", "Fujifilm B&W + Filtro Verde"),
    0x0500: ("fuji_acros", "Fujifilm Acros"),
    0x0501: ("fuji_acros", "Fujifilm Acros + Filtro Giallo"),
    0x0502: ("fuji_acros_r", "Fujifilm Acros + Filtro Rosso"),
    0x0503: ("fuji_acros", "Fujifilm Acros + Filtro Verde"),
}

_NIKON_PC_MAP: dict[str, tuple[str, str]] = {
    "STANDARD": ("nikon_standard", "Nikon Standard"),
    "SD": ("nikon_standard", "Nikon Standard"),
    "NEUTRAL": ("nikon_neutral", "Nikon Neutral"),
    "NL": ("nikon_neutral", "Nikon Neutral"),
    "VIVID": ("nikon_vivid", "Nikon Vivid"),
    "VI": ("nikon_vivid", "Nikon Vivid"),
    "MONOCHROME": ("nikon_mono", "Nikon Monochrome"),
    "MC": ("nikon_mono", "Nikon Monochrome"),
    "MONO": ("nikon_mono", "Nikon Monochrome"),
    "PORTRAIT": ("nikon_portrait", "Nikon Portrait"),
    "PT": ("nikon_portrait", "Nikon Portrait"),
    "LANDSCAPE": ("nikon_landscape", "Nikon Landscape"),
    "LS": ("nikon_landscape", "Nikon Landscape"),
    "FLAT": ("nikon_flat", "Nikon Flat (Max DR)"),
    "FL": ("nikon_flat", "Nikon Flat (Max DR)"),
}

_SONY_STYLE_MAP: dict[str, tuple[str, str]] = {
    "standard": ("sony_st", "Sony Creative Look ST"),
    "st": ("sony_st", "Sony Creative Look ST"),
    "portrait": ("sony_pt", "Sony Creative Look PT"),
    "pt": ("sony_pt", "Sony Creative Look PT"),
    "neutral": ("sony_nt", "Sony Creative Look NT"),
    "nt": ("sony_nt", "Sony Creative Look NT"),
    "clear": ("sony_nt", "Sony Clear / NT"),
    "light": ("sony_nt", "Sony Light / NT"),
    "vivid": ("sony_vv", "Sony Creative Look VV"),
    "vv": ("sony_vv", "Sony Creative Look VV"),
    "vv2": ("sony_vv", "Sony Creative Look VV2"),
    "deep": ("sony_vv", "Sony Deep / VV"),
    "landscape": ("sony_vv", "Sony Landscape / VV"),
    "sunset": ("sony_fl", "Sony Sunset / FL"),
    "fl": ("sony_fl", "Sony Creative Look FL"),
    "film": ("sony_fl", "Sony Creative Look FL"),
    "in": ("sony_in", "Sony Creative Look IN"),
    "instant": ("sony_in", "Sony Creative Look IN"),
    "sh": ("sony_pt", "Sony Creative Look SH"),
    "bw": ("sony_bw", "Sony B&W"),
    "b&w": ("sony_bw", "Sony B&W"),
    "s-log": ("sony_slog_flat", "Sony S-Log Flat"),
    "slog": ("sony_slog_flat", "Sony S-Log Flat"),
}

_CANON_PS_MAP: dict[int, tuple[str, str]] = {
    0x81: ("canon_standard", "Canon Standard"),
    0x82: ("canon_portrait", "Canon Portrait"),
    0x83: ("canon_landscape", "Canon Landscape"),
    0x84: ("canon_neutral", "Canon Neutral"),
    0x85: ("canon_faithful", "Canon Faithful"),
    0x86: ("canon_mono", "Canon Monochrome"),
    0x87: ("canon_standard", "Canon Auto"),
    0x88: ("canon_fine_detail", "Canon Fine Detail"),
}


def _find_exif_tiff_offset(buf: bytes) -> int:
    """Trova l'offset iniziale dell'header TIFF/EXIF dentro RAW (RAF/NEF/ARW/CR2/DNG/TIF) o JPEG."""
    if len(buf) < 16:
        return -1
    # TIFF / NEF / ARW / CR2 / DNG diretto
    if buf[:2] in (b"II", b"MM") and buf[2:4] in (b"*\x00", b"\x00*"):
        return 0
    # Fujifilm RAF: header "FUJIFILMCCD-RAW " con offset JPEG embedded ai byte 84..88 (BE uint32)
    search_start = 0
    if buf[:16] == b"FUJIFILMCCD-RAW " and len(buf) >= 92:
        joff = struct.unpack(">I", buf[84:88])[0]
        if 0 < joff < len(buf) - 16 and buf[joff : joff + 2] == b"\xff\xd8":
            search_start = joff
    # JPEG (diretto o embedded dentro RAF)
    if buf[search_start : search_start + 2] == b"\xff\xd8":
        pos = search_start + 2
        n = len(buf)
        while pos + 4 < n:
            if buf[pos] != 0xFF:
                break
            marker = buf[pos + 1]
            if marker in (0xDA, 0xD9):
                break
            if marker in (0x00, 0x01) or (0xD0 <= marker <= 0xD8):
                pos += 2
                continue
            seg_len = struct.unpack(">H", buf[pos + 2 : pos + 4])[0]
            if seg_len < 2:
                break
            if marker == 0xE1 and buf[pos + 4 : pos + 10] == b"Exif\x00\x00":
                return pos + 10
            pos += 2 + seg_len
    return -1


def _parse_ifd_raw_entries(buf: bytes, base_off: int, ifd_rel: int, endian: str) -> dict[int, tuple[int, int, bytes]]:
    """Legge le entry di un IFD restituendo {tag: (type, count, raw_bytes)}."""
    entries: dict[int, tuple[int, int, bytes]] = {}
    pos = base_off + ifd_rel
    if pos < 0 or pos + 2 > len(buf):
        return entries
    cnt = struct.unpack(endian + "H", buf[pos : pos + 2])[0]
    if cnt > 400:
        return entries
    type_sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8}
    for i in range(cnt):
        ent = pos + 2 + i * 12
        if ent + 12 > len(buf):
            break
        tag, typ, num = struct.unpack(endian + "HHI", buf[ent : ent + 8])
        val_raw = buf[ent + 8 : ent + 12]
        sz = type_sizes.get(typ, 1) * num
        if sz <= 0 or sz > 65536:
            continue
        if sz <= 4:
            data = val_raw[:sz]
        else:
            voff = struct.unpack(endian + "I", val_raw)[0]
            abs_v = base_off + voff
            if abs_v < 0 or abs_v + sz > len(buf):
                continue
            data = buf[abs_v : abs_v + sz]
        entries[tag] = (typ, num, data)
    return entries


def _parse_fuji_makernote(mn: bytes) -> dict[str, Any] | None:
    if len(mn) < 14 or not mn.startswith(b"FUJIFILM"):
        return None
    ifd_rel = struct.unpack("<I", mn[8:12])[0]
    if ifd_rel < 12 or ifd_rel + 2 > len(mn):
        return None
    tags = _parse_ifd_raw_entries(mn, 0, ifd_rel, "<")
    # 1. Controlla prima Saturation 0x1003 (Fujifilm salva qui B&W e Acros + filtri!)
    if 0x1003 in tags and len(tags[0x1003][2]) >= 2:
        sat_val = struct.unpack("<H", tags[0x1003][2][:2])[0]
        if sat_val in _FUJI_BW_SAT_MODES:
            pid, pname = _FUJI_BW_SAT_MODES[sat_val]
            return {"profileId": pid, "detectedName": pname, "brand": "Fujifilm", "source": "makernote"}
    # 2. Tag 0x1401 FilmMode (Provia, Velvia, Astia, Classic Chrome, Classic Neg, Eterna, Reala Ace...)
    if 0x1401 in tags and len(tags[0x1401][2]) >= 2:
        fm = struct.unpack("<H", tags[0x1401][2][:2])[0]
        if fm in _FUJI_FILM_MODES:
            pid, pname = _FUJI_FILM_MODES[fm]
            return {"profileId": pid, "detectedName": pname, "brand": "Fujifilm", "source": "makernote"}
    return None


def _parse_nikon_makernote(mn: bytes) -> dict[str, Any] | None:
    if len(mn) < 20 or not mn.startswith(b"Nikon\x00"):
        return None
    # Nikon Type 3 MakerNote: 10 byte header ("Nikon\0\x02\x10\x00\x00") seguito da mini-TIFF
    tiff_rel = 10
    if mn[tiff_rel : tiff_rel + 2] not in (b"II", b"MM"):
        idx = mn.find(b"II*\x00")
        if idx < 0:
            idx = mn.find(b"MM\x00*")
        if idx < 0:
            return None
        tiff_rel = idx
    endian = "<" if mn[tiff_rel : tiff_rel + 2] == b"II" else ">"
    ifd_rel = struct.unpack(endian + "I", mn[tiff_rel + 4 : tiff_rel + 8])[0]
    tags = _parse_ifd_raw_entries(mn, tiff_rel, ifd_rel, endian)
    # Tag 0x0023 PictureControlData (version 4B + name 20B + base 20B)
    if 0x0023 in tags:
        raw = tags[0x0023][2]
        if len(raw) >= 24:
            pc_name = raw[4:24].split(b"\x00", 1)[0].decode("ascii", errors="ignore").strip()
            pc_base = raw[24:44].split(b"\x00", 1)[0].decode("ascii", errors="ignore").strip() if len(raw) >= 44 else ""
            for cand in (pc_name, pc_base):
                key = cand.upper().strip()
                if key in _NIKON_PC_MAP:
                    pid, pname = _NIKON_PC_MAP[key]
                    label = f"{pname} ({pc_name})" if pc_name and pc_name.upper() != key else pname
                    return {"profileId": pid, "detectedName": label, "brand": "Nikon", "source": "makernote"}
                for k_map, (pid, pname) in _NIKON_PC_MAP.items():
                    if len(k_map) >= 4 and k_map in key:
                        return {"profileId": pid, "detectedName": f"Nikon {pc_name or cand}", "brand": "Nikon", "source": "makernote"}
    return None


def _parse_sony_makernote(buf: bytes, tiff_off: int, mn_abs: int, mn_len: int, endian: str) -> dict[str, Any] | None:
    if mn_abs < 0 or mn_abs + 14 > len(buf):
        return None
    # Alcuni file Sony hanno prefisso "SONY DSC \0\0\0" (12 byte), altri partono subito con IFD
    rel_start = mn_abs - tiff_off
    if buf[mn_abs : mn_abs + 9] == b"SONY DSC ":
        rel_start += 12
    tags = _parse_ifd_raw_entries(buf, tiff_off, rel_start, endian)
    # Tag 0xB020 CreativeStyle (ASCII)
    if 0xB020 in tags:
        raw_s = tags[0xB020][2].split(b"\x00", 1)[0].decode("ascii", errors="ignore").strip()
        low = raw_s.lower()
        if low in _SONY_STYLE_MAP:
            pid, pname = _SONY_STYLE_MAP[low]
            return {"profileId": pid, "detectedName": f"Sony {raw_s}", "brand": "Sony", "source": "makernote"}
        for k_map, (pid, pname) in _SONY_STYLE_MAP.items():
            if len(k_map) >= 3 and k_map in low:
                return {"profileId": pid, "detectedName": f"Sony {raw_s}", "brand": "Sony", "source": "makernote"}
    return None


def _parse_canon_makernote(buf: bytes, tiff_off: int, mn_abs: int, endian: str) -> dict[str, Any] | None:
    if mn_abs < 0 or mn_abs + 14 > len(buf):
        return None
    tags = _parse_ifd_raw_entries(buf, tiff_off, mn_abs - tiff_off, endian)
    # Tag 0x00A0 ProcessingInfo: array di int16, elemento 10 = PictureStyle (0x81..0x88)
    if 0x00A0 in tags:
        raw = tags[0x00A0][2]
        if len(raw) >= 22:
            ps_code = struct.unpack(endian + "H", raw[20:22])[0]
            if ps_code in _CANON_PS_MAP:
                pid, pname = _CANON_PS_MAP[ps_code]
                return {"profileId": pid, "detectedName": pname, "brand": "Canon", "source": "makernote"}
    return None


def read_camera_picture_style(path: Path, exif_summary: dict[str, Any] | None = None) -> dict[str, Any]:
    """
    Legge i MakerNotes nativi del file RAW/JPEG (.RAF, .NEF, .ARW, .CR2, .DNG, .JPG)
    per rilevare la Simulazione Pellicola / Picture Control / Creative Look impostata in macchina.
    Ritorna: { profileId, detectedName, brand, source } con source in ("makernote", "exif_camera", "default").
    """
    cam_hint = str((exif_summary or {}).get("camera") or "").strip()
    make_str = ""
    model_str = ""

    try:
        with path.open("rb") as fh:
            buf = fh.read(524288)  # 512 KB coprono l'header completo di RAF, NEF, ARW, CR2 e JPG
    except OSError:
        buf = b""

    if len(buf) >= 16:
        # 1. Prova parsing strutturato TIFF/EXIF -> ExifIFD (0x8769) -> MakerNote (0x927C)
        tiff_off = _find_exif_tiff_offset(buf)
        if tiff_off >= 0 and tiff_off + 8 <= len(buf):
            endian = "<" if buf[tiff_off : tiff_off + 2] == b"II" else ">"
            ifd0_rel = struct.unpack(endian + "I", buf[tiff_off + 4 : tiff_off + 8])[0]
            t0 = _parse_ifd_raw_entries(buf, tiff_off, ifd0_rel, endian)
            if 0x010F in t0:
                make_str = t0[0x010F][2].split(b"\x00", 1)[0].decode("utf-8", errors="ignore").strip()
            if 0x0110 in t0:
                model_str = t0[0x0110][2].split(b"\x00", 1)[0].decode("utf-8", errors="ignore").strip()
            cam_all = f"{make_str} {model_str} {cam_hint}".lower()

            if 0x8769 in t0 and len(t0[0x8769][2]) >= 4:
                exif_ifd_rel = struct.unpack(endian + "I", t0[0x8769][2][:4])[0]
                # Leggi posizione assoluta del MakerNote (0x927C) oltre ai dati
                pos = tiff_off + exif_ifd_rel
                if 0 <= pos and pos + 2 <= len(buf):
                    cnt = struct.unpack(endian + "H", buf[pos : pos + 2])[0]
                    if cnt <= 400:
                        for i in range(cnt):
                            ent = pos + 2 + i * 12
                            if ent + 12 > len(buf):
                                break
                            tag, typ, num = struct.unpack(endian + "HHI", buf[ent : ent + 8])
                            if tag != 0x927C:
                                continue
                            val_raw = buf[ent + 8 : ent + 12]
                            mn_len = num
                            if mn_len <= 4:
                                mn_abs = ent + 8
                            else:
                                mn_abs = tiff_off + struct.unpack(endian + "I", val_raw)[0]
                            if 0 <= mn_abs and mn_abs + min(16, mn_len) <= len(buf):
                                mn_bytes = buf[mn_abs : min(len(buf), mn_abs + max(mn_len, 4096))]
                                # Fujifilm MakerNote
                                if mn_bytes.startswith(b"FUJIFILM") or "fuji" in cam_all:
                                    res = _parse_fuji_makernote(mn_bytes)
                                    if res:
                                        return res
                                # Nikon MakerNote
                                if mn_bytes.startswith(b"Nikon\x00") or "nikon" in cam_all:
                                    res = _parse_nikon_makernote(mn_bytes)
                                    if res:
                                        return res
                                # Sony MakerNote
                                if "sony" in cam_all:
                                    res = _parse_sony_makernote(buf, tiff_off, mn_abs, mn_len, endian)
                                    if res:
                                        return res
                                # Canon MakerNote
                                if "canon" in cam_all:
                                    res = _parse_canon_makernote(buf, tiff_off, mn_abs, endian)
                                    if res:
                                        return res
                            break

        # 2. Fallback scan diretto per signature Fuji / Nikon nei primi 512 KB (utile su RAF multi-chunk)
        fuji_idx = buf.find(b"FUJIFILM\x0c\x00\x00\x00")
        if fuji_idx >= 0:
            res = _parse_fuji_makernote(buf[fuji_idx : fuji_idx + 16384])
            if res:
                return res
        nikon_idx = buf.find(b"Nikon\x00\x02")
        if nikon_idx >= 0:
            res = _parse_nikon_makernote(buf[nikon_idx : nikon_idx + 32768])
            if res:
                return res

    # 3. Fallback pulito in base alla marca fotocamera letta da EXIF
    cam_low = f"{make_str} {model_str} {cam_hint}".lower()
    if "fuji" in cam_low:
        return {"profileId": "fuji_provia", "detectedName": "Fujifilm Provia / Standard", "brand": "Fujifilm", "source": "exif_camera"}
    if "nikon" in cam_low:
        return {"profileId": "nikon_standard", "detectedName": "Nikon Standard", "brand": "Nikon", "source": "exif_camera"}
    if "sony" in cam_low:
        return {"profileId": "sony_st", "detectedName": "Sony Creative Look ST", "brand": "Sony", "source": "exif_camera"}
    if "canon" in cam_low:
        return {"profileId": "canon_standard", "detectedName": "Canon Standard", "brand": "Canon", "source": "exif_camera"}

    return {"profileId": "none", "detectedName": "Standard Neutro", "brand": "", "source": "default"}
