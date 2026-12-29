"""BagBridge 3 — XMP metadata for files and folders (stdlib only).

Compatible with BagBridge 2.x, Adobe Bridge/Lightroom and the macOS Finder:
- RAW and other files: Adobe sidecar `<stem>.xmp` (or `<name>.<ext>.xmp` for RAW+JPEG pairs);
- JPG/PNG/WebP (pref embedXmp): XMP embedded losslessly in the file, like 2.x;
- folders: `.bagbridge_folder.json` inside the folder (2.x format).
Writes MERGE into existing XMP: other namespaces (Lightroom crs:, photoshop:, exif: ...) are preserved.
(Embedding code by Qwen, the rest rewritten in review; see _dev/REVIEW_LOG.md.)
"""

from __future__ import annotations

import copy
import ctypes
import datetime
import json
import logging
import os
import plistlib
import re
import struct
import sys
import threading
import zlib
from pathlib import Path

from bbc.engines.filetypes import FOLDER_META, RAW_EXTS

logger = logging.getLogger("bbc.xmp")

LABEL_IDS = ["Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Gray"]
FINDER_COLORS = {"Gray": 1, "Green": 2, "Purple": 3, "Blue": 4, "Yellow": 5, "Red": 6, "Orange": 7}
_ALIASES = {
    "red": "Red", "rosso": "Red", "select": "Red",
    "orange": "Orange", "arancione": "Orange",
    "yellow": "Yellow", "giallo": "Yellow", "second": "Yellow",
    "green": "Green", "verde": "Green", "approved": "Green",
    "blue": "Blue", "blu": "Blue", "review": "Blue",
    "purple": "Purple", "viola": "Purple", "to do": "Purple",
    "gray": "Gray", "grey": "Gray", "grigio": "Gray",
}
EMBED_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
XMP_HEADER_JPEG = b"http://ns.adobe.com/xap/1.0/\x00"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_XMP_KEYWORD = b"XML:com.adobe.xmp\x00\x00\x00\x00\x00"   # keyword, NUL, compression flag+method, lang NUL, key NUL
_NS = {
    "xmp": "http://ns.adobe.com/xap/1.0/",
    "dc": "http://purl.org/dc/elements/1.1/",
    "MicrosoftPhoto": "http://ns.microsoft.com/photo/1.0/",
}
_MS_RATING = {1: 1, 2: 25, 3: 50, 4: 75, 5: 99}


def _empty(storage: str = "none") -> dict:
    return {"rating": 0, "label": "", "tags": [], "notes": "", "storage": storage}


def normalize_label(raw) -> str:
    if raw is None:
        return ""
    s = str(raw).strip()
    return _ALIASES.get(s.lower(), s) if s else ""


def _unescape(s: str) -> str:
    return (s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"')
            .replace("&apos;", "'").replace("&#xA;", "\n").replace("&#10;", "\n").replace("&amp;", "&"))


def _escape(s: str) -> str:
    return (s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;").replace("\n", "&#xA;"))


def _clean_tags(tags) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for t in tags or []:
        v = str(t).strip()
        if v and v.casefold() not in seen:
            seen.add(v.casefold())
            out.append(v)
    return out


# ------------------------------------------------------------------ parsing
def parse_xmp(raw: bytes) -> dict:
    res = {"rating": 0, "label": "", "tags": [], "notes": ""}
    if not raw:
        return res
    text = raw.decode("utf-8", errors="ignore")
    m = (re.search(r"(?:xmp|xap):Rating\s*=\s*[\"'](-?\d+(?:\.\d+)?)[\"']", text)
         or re.search(r"<(?:xmp|xap):Rating>\s*(-?\d+(?:\.\d+)?)\s*</(?:xmp|xap):Rating>", text))
    if m:
        res["rating"] = max(-1, min(5, int(float(m.group(1)))))
    m = (re.search(r"(?:xmp|xap):Label\s*=\s*[\"']([^\"']*)[\"']", text)
         or re.search(r"<(?:xmp|xap):Label>([^<]*)</(?:xmp|xap):Label>", text))
    if m:
        res["label"] = normalize_label(_unescape(m.group(1)))
    m = re.search(r"<dc:subject\b[^>]*>(.*?)</dc:subject>", text, re.S)
    if m:
        items = re.findall(r"<rdf:li\b[^>]*>(.*?)</rdf:li>", m.group(1), re.S)
        res["tags"] = _clean_tags(_unescape(i) for i in items)
    m = re.search(r"<dc:description\b[^>]*>(.*?)</dc:description>", text, re.S)
    if m:
        lis = re.findall(r"<rdf:li\b([^>]*)>(.*?)</rdf:li>", m.group(1), re.S)
        pick = next((v for a, v in lis if 'x-default' in a), lis[0][1] if lis else "")
        res["notes"] = _unescape(pick).strip()
    return res


# ------------------------------------------------------------------ merging
_DESC_TOKEN = re.compile(r"<rdf:Description\b[^>]*?(/?)>|</rdf:Description\s*>", re.S)
_OUR_ATTRS = re.compile(
    r"\s+(?:(?:xmp|xap):(?:Rating|Label|MetadataDate)|MicrosoftPhoto:Rating)\s*=\s*(?:\"[^\"]*\"|'[^']*')")
_OUR_ELEMS = [
    re.compile(r"<(xmp|xap):(Rating|Label|MetadataDate)\b[^>]*?/>|<(xmp|xap):(Rating|Label|MetadataDate)\b[^>]*>.*?</\3:\4>", re.S),
    re.compile(r"<MicrosoftPhoto:Rating\b[^>]*?/>|<MicrosoftPhoto:Rating\b[^>]*>.*?</MicrosoftPhoto:Rating>", re.S),
    re.compile(r"<dc:subject\b[^>]*?/>|<dc:subject\b[^>]*>.*?</dc:subject>", re.S),
    re.compile(r"<dc:description\b[^>]*?/>|<dc:description\b[^>]*>.*?</dc:description>", re.S),
]


def _top_descriptions(text: str) -> list[tuple[int, int, int, int]]:
    """Top-level rdf:Description blocks: (tag start, tag end, close start, close end); close = -1 when self-closing.
    Nested descriptions (e.g. Lightroom crs:Look structs) are skipped."""
    out, depth, cur = [], 0, None
    for m in _DESC_TOKEN.finditer(text):
        if m.group(0).startswith("</"):
            depth -= 1
            if depth == 0 and cur:
                out.append((cur[0], cur[1], m.start(), m.end()))
                cur = None
        elif m.group(1) == "/":
            if depth == 0:
                out.append((m.start(), m.end(), -1, -1))
        else:
            if depth == 0:
                cur = (m.start(), m.end())
            depth += 1
    return out


def _now_iso() -> str:
    s = datetime.datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M:%S%z")
    return s[:-2] + ":" + s[-2:]


def _our_attrs(meta: dict) -> str:
    rating = int(meta.get("rating") or 0)
    parts = [f' xmp:Rating="{rating}"', f' xmp:MetadataDate="{_now_iso()}"']
    if meta.get("label"):
        parts.append(f' xmp:Label="{_escape(meta["label"])}"')
    if rating > 0:
        parts.append(f' MicrosoftPhoto:Rating="{_MS_RATING[rating]}"')
    return "".join(parts)


def _our_elems(meta: dict) -> str:
    out = ""
    if meta.get("tags"):
        lis = "".join(f"<rdf:li>{_escape(t)}</rdf:li>" for t in meta["tags"])
        out += f"\n   <dc:subject><rdf:Bag>{lis}</rdf:Bag></dc:subject>"
    if meta.get("notes"):
        out += f'\n   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">{_escape(meta["notes"])}</rdf:li></rdf:Alt></dc:description>'
    return out


def _fresh_packet(meta: dict) -> str:
    ns = "".join(f' xmlns:{k}="{v}"' for k, v in _NS.items())
    elems = _our_elems(meta)
    desc = (f'  <rdf:Description rdf:about=""{ns}{_our_attrs(meta)}>{elems}\n  </rdf:Description>' if elems
            else f'  <rdf:Description rdf:about=""{ns}{_our_attrs(meta)}/>')
    return ('<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n'
            '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="BagBridge 3">\n'
            ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n'
            f"{desc}\n </rdf:RDF>\n</x:xmpmeta>\n" '<?xpacket end="w"?>')


def merge_xmp(existing: bytes | None, meta: dict) -> bytes:
    text = existing.decode("utf-8", errors="ignore") if existing else ""
    descs = _top_descriptions(text) if "<rdf:RDF" in text else []
    if not descs:
        return _fresh_packet(meta).encode("utf-8")
    # rebuild from the last block backwards so earlier offsets stay valid
    for i in range(len(descs) - 1, -1, -1):
        ts, te, cs, ce = descs[i]
        tag = text[ts:te]
        self_closing = cs < 0
        tag = _OUR_ATTRS.sub("", tag)
        body = "" if self_closing else text[te:cs]
        for rx in _OUR_ELEMS:
            body = rx.sub("", body)
        if i == 0:
            head = tag[:-2] if self_closing else tag[:-1]
            head = head.rstrip()
            for k, v in _NS.items():
                if not re.search(rf"\sxmlns:{k}\s*=", head):
                    head += f' xmlns:{k}="{v}"'
            head += _our_attrs(meta)
            elems = _our_elems(meta)
            if self_closing and not elems:
                new = head + "/>"
            else:
                new = head + ">" + elems + body + "</rdf:Description>"
        else:
            new = tag if self_closing else tag + body + "</rdf:Description>"
        end = te if self_closing else ce
        text = text[:ts] + new + text[end:]
    if "<?xpacket begin" not in text:
        text = '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' + text.strip() + '\n<?xpacket end="w"?>'
    return text.encode("utf-8")


# ------------------------------------------------------------------ sidecars
def sidecar_candidates(path: Path) -> list[Path]:
    return [c for c in (Path(str(path) + ".xmp"), path.with_suffix(".xmp")) if c != path]


def _siblings_with_stem(path: Path) -> list[str]:
    """Names of other files in the folder with the same stem (case-insensitive), .xmp excluded."""
    stem = path.stem.casefold()
    out = []
    try:
        with os.scandir(path.parent) as it:
            for e in it:
                p = Path(e.name)
                if e.name != path.name and p.stem.casefold() == stem and p.suffix.lower() != ".xmp":
                    out.append(e.name)
    except OSError:
        pass
    return out


def sidecar_for_write(path: Path) -> Path:
    full, short = Path(str(path) + ".xmp"), path.with_suffix(".xmp")
    if path.suffix.lower() in RAW_EXTS:
        return full if full.exists() and not short.exists() else short
    if full.exists():
        return full
    others = _siblings_with_stem(path)
    raw_sibling = any(Path(n).suffix.lower() in RAW_EXTS for n in others)
    if short.exists() and not raw_sibling:
        return short
    if not short.exists() and not others:
        return short
    return full


def _shared_with_raw(sidecar: Path, path: Path) -> bool:
    """True when `sidecar` is the `<stem>.xmp` of a RAW file next to `path`."""
    if sidecar != path.with_suffix(".xmp"):
        return False
    return any(Path(n).suffix.lower() in RAW_EXTS for n in _siblings_with_stem(path))


# ------------------------------------------------------------------ embedded packets
def _jpeg_segments(data: bytes):
    pos, n = 2, len(data)
    while pos + 4 <= n and data[pos] == 0xFF:
        marker = data[pos + 1]
        if marker in (0xDA, 0xD9):
            return
        if marker == 0xFF:
            pos += 1
            continue
        if marker in (0x01,) or 0xD0 <= marker <= 0xD7:
            pos += 2
            continue
        seg_len = struct.unpack(">H", data[pos + 2:pos + 4])[0]
        yield marker, pos, pos + 2 + seg_len, data[pos + 4:pos + 2 + seg_len]
        pos += 2 + seg_len


def _read_embedded_packet(path: Path) -> bytes | None:
    """XMP packet embedded in JPEG/PNG/WebP (format-aware), else a binary scan of the file head."""
    ext = path.suffix.lower()
    try:
        with path.open("rb") as fh:
            if ext in (".jpg", ".jpeg"):
                data = fh.read(2 * 1024 * 1024)
                for marker, _s, _e, body in _jpeg_segments(data):
                    if marker == 0xE1 and body.startswith(XMP_HEADER_JPEG):
                        return body[len(XMP_HEADER_JPEG):]
                return None
            if ext in (".png", ".webp"):
                data = fh.read()
                if ext == ".png":
                    pos = 8
                    while pos + 8 <= len(data):
                        ln = struct.unpack(">I", data[pos:pos + 4])[0]
                        if data[pos + 4:pos + 8] == b"iTXt" and data[pos + 8:pos + 26].startswith(b"XML:com.adobe.xmp\x00"):
                            chunk = data[pos + 8:pos + 8 + ln]
                            i = chunk.find(b"<")
                            return chunk[i:] if i >= 0 else None
                        pos += 12 + ln
                    return None
                pos = 12
                while pos + 8 <= len(data):
                    ln = struct.unpack("<I", data[pos + 4:pos + 8])[0]
                    if data[pos:pos + 4] == b"XMP ":
                        return data[pos + 8:pos + 8 + ln]
                    pos += 8 + ln + (ln & 1)
                return None
            head = fh.read(256 * 1024)
    except OSError:
        return None
    i = head.find(b"<x:xmpmeta")
    j = head.find(b"</x:xmpmeta>", i) if i >= 0 else -1
    return head[i:j + len(b"</x:xmpmeta>")] if j > 0 else None


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + ".tmp-bbc")
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def _embed_xmp_jpeg(path: Path, xmp_bytes: bytes) -> None:
    data = path.read_bytes()
    if not data.startswith(b"\xff\xd8"):
        raise ValueError("not a JPEG file")
    payload = XMP_HEADER_JPEG + xmp_bytes
    if len(payload) + 2 > 65535:
        raise ValueError("XMP packet too large for a JPEG APP1 segment")
    new_seg = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload
    out = bytearray(b"\xff\xd8")
    pos, inserted = 2, False
    for marker, s, e, body in _jpeg_segments(data):
        if marker == 0xE1 and body.startswith(XMP_HEADER_JPEG):
            pos = e
            continue                                   # old XMP segment dropped, new one goes in the front group
        if not inserted and marker not in (0xE0, 0xE1):
            out.extend(new_seg)
            inserted = True
        out.extend(data[s:e])
        pos = e
    if not inserted:
        out.extend(new_seg)
    out.extend(data[pos:])
    _atomic_write_bytes(path, bytes(out))


def _make_png_chunk(chunk_type: bytes, chunk_data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
    return struct.pack(">I", len(chunk_data)) + chunk_type + chunk_data + struct.pack(">I", crc)


def _embed_xmp_png(path: Path, xmp_bytes: bytes) -> None:
    data = path.read_bytes()
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("not a PNG file")
    new_chunk = _make_png_chunk(b"iTXt", PNG_XMP_KEYWORD + xmp_bytes)
    out = bytearray(PNG_SIGNATURE)
    pos, n, inserted = len(PNG_SIGNATURE), len(data), False
    while pos + 8 <= n:
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        ctype = data[pos + 4:pos + 8]
        cend = pos + 12 + length
        if cend > n:
            raise ValueError("truncated PNG")
        if ctype == b"iTXt" and data[pos + 8:pos + 8 + length].startswith(b"XML:com.adobe.xmp\x00"):
            pos = cend
            continue
        out.extend(data[pos:cend])
        if ctype == b"IHDR" and not inserted:
            out.extend(new_chunk)
            inserted = True
        pos = cend
    if not inserted:
        raise ValueError("PNG without IHDR")
    out.extend(data[pos:])
    _atomic_write_bytes(path, bytes(out))


def _embed_xmp_webp(path: Path, xmp_bytes: bytes) -> None:
    data = path.read_bytes()
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise ValueError("not a WebP file")
    chunks: list[tuple[bytes, bytes]] = []
    pos, n = 12, len(data)
    while pos + 8 <= n:
        fourcc = data[pos:pos + 4]
        clen = struct.unpack("<I", data[pos + 4:pos + 8])[0]
        cend = pos + 8 + clen
        if cend > n:
            raise ValueError("truncated WebP")
        if fourcc != b"XMP ":
            chunks.append((fourcc, data[pos + 8:cend]))
        pos = cend + (clen % 2)
    if any(fc == b"VP8X" for fc, _ in chunks):
        chunks = [(fc, bytes([cd[0] | 0x04]) + cd[1:]) if fc == b"VP8X" and len(cd) >= 10 else (fc, cd)
                  for fc, cd in chunks]
    else:
        from PIL import Image                          # simple (VP8/VP8L) WebP: a VP8X header is required
        with Image.open(path) as im:
            w, h = im.size
            has_alpha = im.mode in ("RGBA", "LA") or "transparency" in im.info
        flags = 0x04 | (0x10 if has_alpha else 0)
        vp8x = bytes([flags, 0, 0, 0]) + struct.pack("<I", w - 1)[:3] + struct.pack("<I", h - 1)[:3]
        chunks.insert(0, (b"VP8X", vp8x))
    chunks.append((b"XMP ", xmp_bytes))
    body = bytearray(b"WEBP")
    for fc, cd in chunks:
        body.extend(fc + struct.pack("<I", len(cd)) + cd)
        if len(cd) % 2:
            body.append(0)
    _atomic_write_bytes(path, b"RIFF" + struct.pack("<I", len(body)) + bytes(body))


# ------------------------------------------------------------------ read
def read_item_metadata(path: Path, sync_finder: bool = True) -> dict:
    if path.is_dir():
        res = _empty()
        mf = path / FOLDER_META
        if mf.is_file():
            try:
                d = json.loads(mf.read_text("utf-8"))
                res.update(rating=max(-1, min(5, int(d.get("rating") or 0))), label=normalize_label(d.get("label")),
                           tags=_clean_tags(d.get("tags")), notes=str(d.get("notes") or "").strip(), storage="folder")
            except (OSError, ValueError, TypeError, AttributeError):
                logger.debug("bad folder meta %s", mf)
    else:
        res = None
        for c in sidecar_candidates(path):
            if c.is_file():
                try:
                    res = {**parse_xmp(c.read_bytes()), "storage": "sidecar"}
                    break
                except OSError:
                    continue
        if res is None and path.suffix.lower() not in RAW_EXTS:
            pkt = _read_embedded_packet(path)
            if pkt:
                res = {**parse_xmp(pkt), "storage": "embedded"}
        res = res or _empty()
    if sync_finder and not res["label"]:
        fl = read_finder_label(path)
        if fl:
            res["label"] = fl
            if res["storage"] == "none":
                res["storage"] = "finder"
    return res


_cache: dict[str, tuple[tuple, dict]] = {}
_cache_lock = threading.Lock()
_CACHE_MAX = 20000


def _fingerprint(path: Path, st: os.stat_result | None) -> tuple:
    try:
        st = st or path.stat()
    except OSError:
        return ("missing",)
    extra = [path / FOLDER_META] if path.is_dir() else sidecar_candidates(path)
    stamps = []
    for c in extra:
        try:
            stamps.append(c.stat().st_mtime_ns)
        except OSError:
            stamps.append(0)
    return (st.st_mtime_ns, st.st_size, *stamps)


def read_item_metadata_cached(path: Path, st: os.stat_result | None = None) -> dict:
    key = os.path.normcase(str(path))
    fp = _fingerprint(path, st)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] == fp:
            return copy.deepcopy(hit[1])
    meta = read_item_metadata(path)
    with _cache_lock:
        if len(_cache) >= _CACHE_MAX:
            for k in list(_cache)[:_CACHE_MAX // 2]:
                del _cache[k]
        _cache[key] = (fp, meta)
    return copy.deepcopy(meta)


def invalidate(path: Path | None = None) -> None:
    with _cache_lock:
        if path is None:
            _cache.clear()
        else:
            _cache.pop(os.path.normcase(str(path)), None)


# ------------------------------------------------------------------ write
def _merge_updates(cur: dict, updates: dict) -> dict:
    m = {k: copy.deepcopy(cur.get(k)) for k in ("rating", "label", "tags", "notes")}
    if "rating" in updates:
        m["rating"] = max(-1, min(5, int(updates["rating"] or 0)))
    if "label" in updates:
        m["label"] = normalize_label(updates["label"])
    if "tags" in updates:
        m["tags"] = _clean_tags(updates["tags"])
    if "notes" in updates:
        m["notes"] = str(updates["notes"] or "").strip()
    tags = list(m["tags"] or [])
    tags = _clean_tags(tags + [str(t) for t in updates.get("addTags") or []])
    rm = {str(t).strip().casefold() for t in updates.get("removeTags") or []}
    m["tags"] = [t for t in tags if t.casefold() not in rm]
    return m


def _same_fields(a: dict, b: dict) -> bool:
    return all(a.get(k) == b.get(k) for k in ("rating", "label", "tags", "notes"))


def _write_sidecar(sc: Path, meta: dict) -> None:
    old = None
    if sc.is_file():
        old = sc.read_bytes()
        if _same_fields(parse_xmp(old), meta):
            return
    _atomic_write_bytes(sc, merge_xmp(old, meta))


def write_item_metadata(path: Path, updates: dict, embed: bool = True, sync_finder: bool = True) -> dict:
    cur = read_item_metadata(path, sync_finder=sync_finder)
    meta = _merge_updates(cur, updates)
    if path.is_dir():
        mf = path / FOLDER_META
        payload = {**meta, "updatedAt": datetime.datetime.now().isoformat(timespec="seconds"), "app": "BagBridge 3"}
        _atomic_write_bytes(mf, json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"))
        if sys.platform == "win32":
            try:
                ctypes.windll.kernel32.SetFileAttributesW(str(mf), 2)
            except Exception:  # noqa: BLE001 - cosmetic only
                pass
        storage = "folder"
    else:
        storage = ""
        ext = path.suffix.lower()
        if embed and ext in EMBED_EXTS:
            try:
                old = _read_embedded_packet(path)
                if not (old and _same_fields(parse_xmp(old), meta)):
                    pkt = merge_xmp(old, meta)
                    {".png": _embed_xmp_png, ".webp": _embed_xmp_webp}.get(ext, _embed_xmp_jpeg)(path, pkt)
                storage = "embedded"
                for c in sidecar_candidates(path):        # keep an existing private sidecar in step
                    if c.is_file() and not _shared_with_raw(c, path):
                        _write_sidecar(c, meta)
            except Exception as e:  # noqa: BLE001 - any embed failure falls back to the sidecar
                logger.warning("embedding XMP failed for %s (%s), using a sidecar", path, e)
                storage = ""
        if not storage:
            _write_sidecar(sidecar_for_write(path), meta)
            storage = "sidecar"
    if sync_finder:
        write_finder_label(path, meta["label"])
    invalidate(path)
    return {**meta, "storage": storage}


# ------------------------------------------------------------------ macOS Finder tags
_TAGS_ATTR = b"com.apple.metadata:_kMDItemUserTags"
_libc = None


def _get_libc():
    global _libc
    if _libc is None:
        lib = ctypes.CDLL(None, use_errno=True)
        lib.getxattr.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
        lib.getxattr.restype = ctypes.c_ssize_t
        lib.setxattr.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
        lib.setxattr.restype = ctypes.c_int
        lib.removexattr.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
        lib.removexattr.restype = ctypes.c_int
        _libc = lib
    return _libc


def _read_tags(path: Path) -> list[str]:
    lib = _get_libc()
    p = os.fsencode(str(path))
    size = lib.getxattr(p, _TAGS_ATTR, None, 0, 0, 0)
    if size <= 0:
        return []
    buf = ctypes.create_string_buffer(size)
    got = lib.getxattr(p, _TAGS_ATTR, buf, size, 0, 0)
    if got <= 0:
        return []
    val = plistlib.loads(buf.raw[:got])
    return [t for t in val if isinstance(t, str)] if isinstance(val, list) else []


def read_finder_label(path: Path) -> str:
    if sys.platform != "darwin":
        return ""
    try:
        for t in _read_tags(path):
            name = t.split("\n")[0].strip()
            if normalize_label(name) in FINDER_COLORS:
                return normalize_label(name)
    except Exception as e:  # noqa: BLE001
        logger.debug("finder label read failed %s: %s", path, e)
    return ""


def write_finder_label(path: Path, label: str) -> None:
    if sys.platform != "darwin":
        return
    try:
        cur = _read_tags(path)
        tags = [t for t in cur if normalize_label(t.split("\n")[0].strip()) not in FINDER_COLORS]
        if label in FINDER_COLORS:
            tags.insert(0, f"{label}\n{FINDER_COLORS[label]}")
        if tags == cur:
            return
        lib, p = _get_libc(), os.fsencode(str(path))
        if not tags:
            lib.removexattr(p, _TAGS_ATTR, 0)
        else:
            data = plistlib.dumps(tags, fmt=plistlib.FMT_BINARY)
            lib.setxattr(p, _TAGS_ATTR, data, len(data), 0, 0)
    except Exception as e:  # noqa: BLE001
        logger.debug("finder label write failed %s: %s", path, e)
