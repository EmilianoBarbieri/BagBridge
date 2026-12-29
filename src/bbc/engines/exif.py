"""BagBridge 3 — fast read-only EXIF reader and embedded-JPEG finder (stdlib only).

Formats: TIFF and TIFF-based RAW (DNG, NEF, ARW, CR2, ORF, RW2, PEF, ...), JPEG, Fujifilm RAF, Canon CR3
(ISO-BMFF), plus cheap width/height for PNG and WebP. Reads only the head of a file (4 MiB) and seeks for the
few structures that lie further. Never raises on bad input.
(Qwen's version could not read any file — wrong IFD entry size and format magic — and was rewritten in review.)
"""

from __future__ import annotations

import os
import struct
from pathlib import Path

HEAD = 4 * 1024 * 1024
_TYPE_SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4}
_TYPE_FMT = {1: "B", 3: "H", 4: "I", 6: "b", 8: "h", 9: "i", 11: "f", 12: "d", 13: "I"}
_SUMMARY_TAGS = {271, 272, 274, 305, 306, 315, 33432, 256, 257, 33434, 33437, 34855, 34867, 36867, 37386,
                 41989, 40962, 40963, 42035, 42036, 40961, 1}   # 40961 ColorSpace, 1 InteropIndex (interop IFD)
_CR3_META_UUID = bytes.fromhex("85c0b687820f11e08111f4ce462b6a48")
_CR3_PRVW_UUID = bytes.fromhex("eaf42b5e1c984b88b9fbb7dc406e4d16")
_BRANDS = {
    "nikon": "Nikon", "sony": "Sony", "canon": "Canon", "fujifilm": "Fujifilm", "olympus": "OM System",
    "om digital": "OM System", "panasonic": "Panasonic", "ricoh": "Ricoh", "pentax": "Pentax", "leica": "Leica",
    "hasselblad": "Hasselblad", "phase one": "Phase One", "samsung": "Samsung", "sigma": "Sigma", "apple": "Apple",
    "google": "Google", "dji": "DJI", "gopro": "GoPro", "eastman kodak": "Kodak", "kodak": "Kodak", "minolta": "Minolta",
    "konica minolta": "Konica Minolta",
}


def _empty() -> dict:
    return {"make": "", "model": "", "camera": "", "lens": "", "iso": None, "exposure": "", "fnumber": None,
            "focal": None, "focal35": None, "captured": "", "orientation": 1, "width": None, "height": None,
            "software": "", "artist": "", "copyright": "", "colorSpace": ""}


class _Src:
    """File head in memory + bounded seeks beyond it."""

    def __init__(self, path: str | Path):
        self.fh = open(path, "rb")
        self.size = os.fstat(self.fh.fileno()).st_size
        self.head = self.fh.read(HEAD)

    def get(self, off: int, n: int) -> bytes:
        if off < 0 or n <= 0 or off >= self.size:
            return b""
        n = min(n, 1024 * 1024, self.size - off)
        if off + n <= len(self.head):
            return self.head[off:off + n]
        self.fh.seek(off)
        return self.fh.read(n)

    def close(self) -> None:
        self.fh.close()


class _Tiff:
    """TIFF structure at absolute offset `base` of the source; all TIFF offsets are relative to base."""

    def __init__(self, src: _Src, base: int):
        self.src, self.base = src, base
        bo = src.get(base, 2)
        self.e = "<" if bo == b"II" else ">" if bo == b"MM" else ""
        self.tags: dict[int, object] = {}         # summary tags, first occurrence wins
        self.jpegs: list[tuple[int, int]] = []     # absolute (offset, length)
        self.fullres: list[tuple[int, int]] = []   # (w, h) of full-resolution IFDs
        self._seen: set[int] = set()

    def u(self, fmt: str, off: int, n: int):
        return struct.unpack(self.e + fmt, self.src.get(off, n))

    def first_ifd(self) -> int:
        try:
            return self.u("I", self.base + 4, 4)[0]
        except struct.error:
            return 0

    def _values(self, typ: int, count: int, pos: int):
        size = _TYPE_SIZE.get(typ, 0) * count
        if size == 0 or size > 1024 * 1024:
            return None
        raw = self.src.get(pos, size)
        if len(raw) < size:
            return None
        if typ in (2, 7):
            return raw
        if typ in (5, 10):
            f = "I" if typ == 5 else "i"
            nums = struct.unpack(self.e + f * (2 * count), raw)
            return [nums[i] / nums[i + 1] if nums[i + 1] else 0.0 for i in range(0, len(nums), 2)]
        return list(struct.unpack(self.e + _TYPE_FMT[typ] * count, raw))

    def walk(self, ifd: int, summary: bool, depth: int = 0) -> None:
        """Parse an IFD chain. `summary` IFDs (IFD0, Exif) feed the summary tags."""
        hops = 0
        while ifd and hops < 8 and depth < 4:
            pos = self.base + ifd
            if pos in self._seen or not self.e:
                return
            self._seen.add(pos)
            try:
                n = self.u("H", pos, 2)[0]
            except struct.error:
                return
            if n == 0 or n > 1000:
                return
            entries: dict[int, object] = {}
            raw = self.src.get(pos + 2, n * 12)
            for i in range(len(raw) // 12):
                tag, typ, count = struct.unpack(self.e + "HHI", raw[i * 12:i * 12 + 8])
                size = _TYPE_SIZE.get(typ, 0) * count
                vpos = pos + 2 + i * 12 + 8
                if size > 4:
                    vpos = self.base + struct.unpack(self.e + "I", raw[i * 12 + 8:i * 12 + 12])[0]
                if tag in _SUMMARY_TAGS or tag in (254, 259, 273, 279, 513, 514, 330, 34665, 40965):
                    entries[tag] = self._values(typ, count, vpos)
            if summary:
                for tag, v in entries.items():
                    if tag in _SUMMARY_TAGS and v is not None and tag not in self.tags:
                        self.tags[tag] = v
            self._collect(entries)
            if entries.get(34665):
                self.walk(int(entries[34665][0]), True, depth + 1)
            if entries.get(40965) and summary:                  # interoperability IFD: "R03" = Adobe RGB
                try:
                    self.walk(int(entries[40965][0]), True, depth + 1)
                except (TypeError, ValueError, IndexError):
                    pass
            for sub in entries.get(330) or []:
                self.walk(int(sub), False, depth + 1)
            hops += 1
            nxt = self.src.get(pos + 2 + n * 12, 4)
            ifd = struct.unpack(self.e + "I", nxt)[0] if len(nxt) == 4 else 0
            summary = False                                  # IFD1, IFD2... are previews/raw data

    def _collect(self, en: dict) -> None:
        if en.get(513) and en.get(514):
            self.jpegs.append((self.base + int(en[513][0]), int(en[514][0])))
        comp = (en.get(259) or [0])[0]
        if comp in (6, 7) and en.get(273) and en.get(279) and len(en[273]) == 1:
            self.jpegs.append((self.base + int(en[273][0]), int(en[279][0])))
        if (en.get(254) or [0])[0] == 0 and en.get(256) and en.get(257):
            self.fullres.append((int(en[256][0]), int(en[257][0])))


def _jpeg_size(data: bytes) -> tuple[int, int] | None:
    i, n = 2, len(data)
    if not data.startswith(b"\xff\xd8"):
        return None
    while i + 9 <= n:
        if data[i] != 0xFF:
            return None
        m = data[i + 1]
        if m == 0xFF:
            i += 1
            continue
        if m in (0xD8, 0x01) or 0xD0 <= m <= 0xD7:
            i += 2
            continue
        if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
            if m in (0xC3, 0xC7, 0xCB, 0xCF):
                return None                      # lossless JPEG = RAW sensor data (CR2, DNG), not a preview
            h, w = struct.unpack(">HH", data[i + 5:i + 9])
            return (w, h)
        if m in (0xD9, 0xDA):
            return None
        i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    return None


def jpeg_size(data: bytes) -> tuple[int, int] | None:
    try:
        return _jpeg_size(data)
    except (struct.error, IndexError):
        return None


def _parse_jpeg(src: _Src, start: int, out: dict) -> None:
    """Walk JPEG markers at absolute `start`: EXIF APP1 → TIFF; SOF → size."""
    data = src.get(start, 512 * 1024)
    i = 2
    while i + 4 <= len(data) and data[i] == 0xFF:
        m = data[i + 1]
        if m == 0xFF:
            i += 1
            continue
        if m in (0xD9, 0xDA):
            break
        seg_len = struct.unpack(">H", data[i + 2:i + 4])[0]
        if m == 0xE1 and data[i + 4:i + 10] == b"Exif\x00\x00" and "tiff" not in out:
            t = _Tiff(src, start + i + 10)
            t.walk(t.first_ifd(), True)
            out["tiff"] = t
        elif 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC) and "sof" not in out:
            h, w = struct.unpack(">HH", data[i + 5:i + 9])
            out["sof"] = (w, h)
        i += 2 + seg_len


def _boxes(src: _Src, start: int, end: int):
    i = start
    while i + 8 <= end:
        hdr = src.get(i, 16)
        if len(hdr) < 8:
            return
        size, typ = struct.unpack(">I4s", hdr[:8])
        hlen = 8
        if size == 1:
            if len(hdr) < 16:
                return
            size, hlen = struct.unpack(">Q", hdr[8:16])[0], 16
        elif size == 0:
            size = end - i
        if size < hlen:
            return
        yield typ, i + hlen, i + size
        i += size


def _parse_cr3(src: _Src, out: dict) -> None:
    for typ, ps, pe in _boxes(src, 0, src.size):
        if typ == b"moov":
            for t2, p2, e2 in _boxes(src, ps, pe):
                if t2 == b"uuid" and src.get(p2, 16) == _CR3_META_UUID:
                    for t3, p3, e3 in _boxes(src, p2 + 16, e2):
                        if t3 in (b"CMT1", b"CMT2"):
                            t = _Tiff(src, p3)
                            t.walk(t.first_ifd(), True)
                            out.setdefault("cmt", []).append(t)
                        elif t3 == b"THMB":
                            k = src.get(p3, 64).find(b"\xff\xd8")
                            if k >= 0:
                                out.setdefault("jpegs", []).append((p3 + k, e3 - p3 - k))
        elif typ == b"uuid" and src.get(ps, 16) == _CR3_PRVW_UUID:
            for t2, p2, e2 in _boxes(src, ps + 16 + 8, pe):      # 8 bytes of version/flags after the uuid
                if t2 == b"PRVW":
                    k = src.get(p2, 64).find(b"\xff\xd8")
                    if k >= 0:
                        out.setdefault("jpegs", []).append((p2 + k, e2 - p2 - k))


def _scan(path: str | Path) -> tuple[dict, list[tuple[int, int]], tuple[int, int] | None]:
    """→ (summary tags, embedded jpegs, full size)."""
    src = _Src(path)
    try:
        h = src.head
        tags: dict = {}
        jpegs: list[tuple[int, int]] = []
        size = None
        if h[:4] in (b"II*\x00", b"MM\x00*", b"IIRO", b"IIRS", b"IIU\x00"):
            t = _Tiff(src, 0)
            t.walk(t.first_ifd(), True)
            tags, jpegs = t.tags, t.jpegs
            if t.fullres:
                size = max(t.fullres, key=lambda wh: wh[0] * wh[1])
        elif h[:2] == b"\xff\xd8":
            out: dict = {}
            _parse_jpeg(src, 0, out)
            if "tiff" in out:
                tags, jpegs = out["tiff"].tags, out["tiff"].jpegs
            size = out.get("sof")
        elif h[:16] == b"FUJIFILMCCD-RAW ":
            joff, jlen = struct.unpack(">II", h[84:92])
            if 0 < joff < src.size:
                jpegs.append((joff, jlen))
                out = {}
                _parse_jpeg(src, joff, out)
                if "tiff" in out:
                    tags = dict(out["tiff"].tags)
                    jpegs += out["tiff"].jpegs
            if 272 not in tags:
                tags[272] = h[28:60].split(b"\x00")[0]
                tags.setdefault(271, b"FUJIFILM")
        elif h[4:8] == b"ftyp" and h[8:12] == b"crx ":
            out = {}
            _parse_cr3(src, out)
            for t in out.get("cmt", []):
                for k, v in t.tags.items():
                    tags.setdefault(k, v)
            jpegs = out.get("jpegs", [])
        elif h[:8] == b"\x89PNG\r\n\x1a\n" and h[12:16] == b"IHDR":
            size = struct.unpack(">II", h[16:24])
        elif h[:4] == b"RIFF" and h[8:12] == b"WEBP":
            c = h[12:16]
            if c == b"VP8X":
                size = (int.from_bytes(h[24:27], "little") + 1, int.from_bytes(h[27:30], "little") + 1)
            elif c == b"VP8 ":
                size = (struct.unpack("<H", h[26:28])[0] & 0x3FFF, struct.unpack("<H", h[28:30])[0] & 0x3FFF)
            elif c == b"VP8L":
                b = int.from_bytes(h[21:25], "little")
                size = ((b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1)
        jpegs = [(o, n) for o, n in jpegs if 0 < o and n > 100 and o + n <= src.size]
        return tags, jpegs, size
    finally:
        src.close()


def _ascii(v) -> str:
    if isinstance(v, (bytes, bytearray)):
        return bytes(v).split(b"\x00")[0].decode("latin-1", "replace").strip()
    return ""


def _num(v):
    if isinstance(v, list) and v:
        return v[0]
    return None


def _brand(make: str) -> str:
    low = make.lower()
    for key, name in _BRANDS.items():
        if low.startswith(key):
            return name
    word = make.split()[0] if make else ""
    return word.title() if word.isupper() and len(word) > 3 else word      # "SIGMA" → "Sigma", keep "TestCam"


def _summary(tags: dict, size) -> dict:
    s = _empty()
    make = _ascii(tags.get(271))
    model = " ".join(_ascii(tags.get(272)).split())
    brand = _brand(make)
    s["make"], s["model"] = brand, model
    if brand and model and not model.lower().startswith(brand.lower()) and not model.lower().startswith(make.lower()):
        s["camera"] = f"{brand} {model}"
    else:
        s["camera"] = model or brand
    lens = _ascii(tags.get(42036))
    s["lens"] = lens
    for k, tag in (("software", 305), ("artist", 315), ("copyright", 33432)):
        s[k] = _ascii(tags.get(tag))
    iso = _num(tags.get(34855))
    if not iso or iso >= 65535:
        iso = _num(tags.get(34867)) or iso
    s["iso"] = int(iso) if iso else None
    exp = _num(tags.get(33434))
    if exp and exp > 0:
        s["exposure"] = (f"{exp:.1f}".rstrip("0").rstrip(".") + "s") if exp >= 1 else f"1/{round(1 / exp)}"
    fn = _num(tags.get(33437))
    s["fnumber"] = round(float(fn), 1) if fn else None
    fl = _num(tags.get(37386))
    s["focal"] = round(float(fl), 1) if fl else None
    f35 = _num(tags.get(41989))
    s["focal35"] = int(f35) if f35 else None
    dt = _ascii(tags.get(36867)) or _ascii(tags.get(306))
    if len(dt) >= 19 and dt[4] == ":" and dt[7] == ":" and dt[:4].isdigit() and dt[:4] != "0000":
        s["captured"] = f"{dt[:4]}-{dt[5:7]}-{dt[8:10]}T{dt[11:19]}"
    o = _num(tags.get(274))
    s["orientation"] = int(o) if o and 1 <= o <= 8 else 1
    w, h = _num(tags.get(40962)), _num(tags.get(40963))
    if not (w and h) and size:
        w, h = size
    if not (w and h):
        w, h = _num(tags.get(256)), _num(tags.get(257))
    s["width"], s["height"] = (int(w), int(h)) if w and h else (None, None)
    # colour space (phase 9): 1 = sRGB, 2 = Adobe RGB (some bodies), 0xFFFF = uncalibrated + interop "R03" = Adobe RGB
    cs = _num(tags.get(40961))
    interop = _ascii(tags.get(1)).strip().upper()
    s["colorSpace"] = "adobe" if cs == 2 or (cs == 65535 and interop == "R03") or interop == "R03" else ("srgb" if cs == 1 else "")
    s["_csUncal"] = cs == 65535
    return s


def read_exif(path: str | Path) -> dict:
    try:
        tags, _j, size = _scan(path)
        s = _summary(tags, size)
    except Exception:  # noqa: BLE001 - a broken file must never break the caller
        return _empty()
    # DCF rule: "uncalibrated" + a file name starting with "_" (e.g. _DSC1234.JPG) = Adobe RGB
    if s.pop("_csUncal", False) and not s["colorSpace"] and Path(path).name.startswith("_"):
        s["colorSpace"] = "adobe"
    return s


def find_embedded_jpegs(path: str | Path) -> list[tuple[int, int]]:
    try:
        _t, jpegs, _s = _scan(path)
    except Exception:  # noqa: BLE001
        return []
    seen, out = set(), []
    for j in sorted(jpegs, key=lambda x: -x[1]):
        if j[0] not in seen:
            seen.add(j[0])
            out.append(j)
    return out


def read_embedded_jpeg(path: str | Path, min_long_side: int = 0) -> bytes | None:
    try:
        with open(path, "rb") as fh:
            for off, n in find_embedded_jpegs(path):
                fh.seek(off)
                head = fh.read(min(n, 256 * 1024))      # check the header before reading the whole stream
                wh = jpeg_size(head)
                if not wh or max(wh) < min_long_side:
                    continue
                return head + fh.read(n - len(head))
    except OSError:
        return None
    return None
