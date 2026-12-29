"""BagBridge 3 — camera property values ↔ labels (phase 7, written by Claude; the Qwen task produced no output).

label(brand, key, raw) never raises. Encodings:
  aperture  canon: code c → N = 2^((c−8)/16); others (0x5007): raw/100 (Fujifilm 0 = set on the lens ring)
  shutter   sony 0xD20D and nikon 0xD100: (num << 16) | den; canon: t = 2^(−(c−56)/8);
            fuji 0x500D: microseconds (verified on X-H2); nikon/generic 0x500D: 1/10000 s
  iso       sony: low 24 bits (0xFFFFFF auto); canon: 100·2^((c−72)/8); others: raw (0xFFFF/0xFFFFFFFF/−1 auto)
  ec        canon: int8 eighths of a stop; others: int16 thousandths
"""

from __future__ import annotations

import math

F_NOMINAL = [1.0, 1.1, 1.2, 1.4, 1.6, 1.7, 1.8, 2.0, 2.2, 2.5, 2.8, 3.2, 3.5, 4.0, 4.5, 5.0, 5.6, 6.3, 7.1, 8.0, 9.0, 10, 11,
             13, 14, 16, 18, 20, 22, 25, 29, 32, 36, 40, 45, 51, 57, 64]
LONG = [0.4, 0.5, 0.6, 0.8, 1, 1.3, 1.6, 2, 2.5, 3.2, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30]
SHORT = [3, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30, 40, 50, 60, 80, 100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000,
         1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400, 8000, 10000, 12800, 16000, 20000, 25600, 32000]
ISO_NOMINAL = [50, 64, 80, 100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000,
               6400, 8000, 10000, 12800, 16000, 20000, 25600, 32000, 40000, 51200, 64000, 80000, 102400]
WB = {1: "Manuale", 2: "Auto", 3: "One-push", 4: "Luce diurna", 5: "Fluorescente", 6: "Tungsteno", 7: "Flash"}
WB_VENDOR = {
    "sony": {0x8001: "Fluorescente 1", 0x8002: "Fluorescente 2", 0x8003: "Fluorescente 3", 0x8004: "Fluorescente 4",
             0x8010: "Nuvoloso", 0x8011: "Ombra", 0x8012: "Temperatura colore", 0x8020: "Personalizzato 1",
             0x8021: "Personalizzato 2", 0x8022: "Personalizzato 3", 0x8030: "Subacqueo"},
    "nikon": {0x8010: "Nuvoloso", 0x8011: "Ombra", 0x8012: "Temperatura colore", 0x8013: "Preimpostazione"},
    "fuji": {8: "Nuvoloso", 0x8001: "Ombra", 0x8002: "Fluorescente 1", 0x8003: "Fluorescente 2", 0x8004: "Fluorescente 3",
             0x8006: "Subacqueo", 0x8007: "Temperatura colore", 0x8008: "Personalizzato 1", 0x8009: "Personalizzato 2",
             0x800A: "Personalizzato 3", 0x8020: "Auto (bianco)", 0x8021: "Auto (ambiente)"},
}
WB_CANON = {0: "Auto", 1: "Luce diurna", 2: "Nuvoloso", 3: "Tungsteno", 4: "Fluorescente", 5: "Flash", 6: "Manuale",
            8: "Ombra", 9: "Temperatura colore", 23: "Auto (bianco)"}
PROGRAM = {1: "M", 2: "P", 3: "A", 4: "S", 5: "Creativo", 6: "Azione", 7: "Ritratto"}
PROGRAM_SONY = {0x8000: "Auto", 0x8001: "Auto+", 0x8050: "Video P", 0x8051: "Video A", 0x8052: "Video S", 0x8053: "Video M"}
PROGRAM_CANON = {0: "P", 1: "Tv", 2: "Av", 3: "M", 4: "Bulb", 7: "C1", 8: "C2"}


def _near(x: float, table) -> float:
    return min(table, key=lambda v: abs(math.log(v) - math.log(x))) if x > 0 else table[0]


def _fmt_num(v: float) -> str:
    return str(int(v)) if float(v).is_integer() else f"{v:g}"


def _seconds(t: float) -> str:
    if t <= 0:
        return "?"
    if t >= 0.4:
        return (_fmt_num(_near(t, LONG)) if t <= 32 else str(round(t))) + '"'
    n = 1 / t
    return "1/" + (_fmt_num(_near(n, SHORT)) if n <= 33000 else str(round(n)))


def _frac(num_den: int) -> float:
    num, den = (num_den >> 16) & 0xFFFF, num_den & 0xFFFF
    return num / den if den else 0.0


def _ev(ev: float) -> str:
    if abs(ev) < 0.05:
        return "0"
    sign = "+" if ev > 0 else "-"
    a = abs(ev)
    whole, rest = int(a + 1e-9), a - int(a + 1e-9)
    for f, s in ((1 / 3, "1/3"), (0.5, "1/2"), (2 / 3, "2/3")):
        if abs(rest - f) < 0.05:
            return f"{sign}{whole} {s}" if whole else f"{sign}{s}"
    if abs(rest) < 0.05:
        return f"{sign}{whole}"
    if abs(rest - 1) < 0.05:
        return f"{sign}{whole + 1}"
    return f"{sign}{a:.1f}"


def label(brand: str, key: str, raw: int) -> str:
    try:
        raw = int(raw)
        if key == "aperture":
            if brand == "canon":
                if raw in (0, 0xFF):
                    return "Auto"
                n = 2 ** ((raw - 8) / 16)
            else:
                if raw in (0, 0xFFFF):
                    return "Auto"
                n = raw / 100
            return "f/" + _fmt_num(_near(n, F_NOMINAL))
        if key == "shutter":
            if brand == "sony":
                return "Bulb" if raw == 0 else _seconds(_frac(raw))
            if brand == "canon":
                if raw == 0x0C:
                    return "Bulb"
                if raw == 0:
                    return "Auto"
                return _seconds(2 ** (-(raw - 56) / 8))
            if raw in (0xFFFFFFFF, -1):
                return "Bulb"
            if brand == "nikon":
                if raw == 0xFFFFFFFD:
                    return "Time"
                if raw > 0xFFFF:
                    return _seconds(_frac(raw))
                return _seconds(raw / 10000)
            if brand == "fuji":
                return _seconds(raw / 1_000_000)
            return _seconds(raw / 10000)
        if key == "iso":
            if brand == "sony":
                v = raw & 0xFFFFFF
                if v == 0xFFFFFF:
                    return "Auto"
                return f"{v} MFNR" if (raw >> 24) == 0x10 else str(v)
            if brand == "canon":
                if raw == 0:
                    return "Auto"
                return _fmt_num(_near(100 * 2 ** ((raw - 72) / 8), ISO_NOMINAL))
            if raw in (0xFFFF, 0xFFFFFFFF, -1) or raw < 0:
                return "Auto"
            return str(raw)
        if key == "ec":
            if brand == "canon":
                c = raw - 256 if raw > 127 else raw
                return _ev(c / 8)
            v = raw - 65536 if raw > 32767 else raw
            return _ev(v / 1000)
        if key == "wb":
            if brand == "canon":
                return WB_CANON.get(raw, f"WB 0x{raw & 0xFFFF:04X}")
            return WB_VENDOR.get(brand, {}).get(raw) or WB.get(raw) or f"WB 0x{raw & 0xFFFF:04X}"
        if key == "program":
            if brand == "canon":
                return PROGRAM_CANON.get(raw, "?")
            return PROGRAM_SONY.get(raw) if brand == "sony" and raw in PROGRAM_SONY else PROGRAM.get(raw, "?")
        if key == "battery":
            if brand == "canon":
                return f"{min(4, max(0, raw)) * 25} %"
            return f"{raw} %"
    except (TypeError, ValueError, OverflowError):
        pass
    try:
        return f"0x{int(raw):X}"
    except (TypeError, ValueError):
        return "?"


def nominal_list(brand: str, key: str, raws: list[int]) -> list[dict]:
    out, seen = [], set()
    for r in raws:
        lb = label(brand, key, r)
        if lb in seen:
            continue
        seen.add(lb)
        out.append({"value": int(r), "label": lb})
    return out
