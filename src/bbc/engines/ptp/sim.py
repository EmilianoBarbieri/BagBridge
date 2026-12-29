"""BagBridge 3 — simulated PTP cameras for tests and demos (phase 7, written by Claude).

Enable in the app with the environment variable BBC_TETHER_SIM=sony,nikon,canon,fuji (any subset): the tether
manager then lists these cameras next to the real ones. Each simulator answers, byte for byte, the operations the
drivers in camera.py use, with the behaviour of that brand (Sony object-in-memory flag, Nikon SDRAM capture and
busy DeviceReady, Canon GetEvent records, standard ObjectAdded events for Fujifilm). Captures are real JPEG files.
"""

from __future__ import annotations

import io
import struct
import threading
import time

from bbc.engines.ptp.proto import (OK, DEVICE_BUSY, Ev, Event, Op, Prop, Response, SONY_LIVE_HANDLE, SONY_SHOT_HANDLE,
                                    pack_string, pack_value)

MODELS = {"sony": ("Sony Corporation", "ILCE-7RM3", 0x054C), "nikon": ("Nikon Corporation", "D810", 0x04B0),
          "canon": ("Canon Inc.", "Canon EOS 5DS R", 0x04A9), "fuji": ("FUJIFILM", "X-H2", 0x04CB)}


def _arr(fmt, items):
    return struct.pack("<I", len(items)) + b"".join(struct.pack("<" + fmt, x) for x in items)


def device_info(manuf, model, ops, props, events=(Ev.ObjectAdded,)) -> bytes:
    return (struct.pack("<HIH", 100, 6, 100) + pack_string("") + struct.pack("<H", 0) + _arr("H", ops) +
            _arr("H", list(events)) + _arr("H", props) + _arr("H", [0x3801]) + _arr("H", [0x3801, 0xB101]) +
            pack_string(manuf) + pack_string(model) + pack_string("1.00") + pack_string("SIM0001"))


def object_info(name, size, fmt=0x3801, storage=0x00010001) -> bytes:
    return (struct.pack("<IHHI", storage, fmt, 0, size) + struct.pack("<HIII", 0, 0, 0, 0) + struct.pack("<III", 0, 0, 0) +
            struct.pack("<IHII", 0, 0, 0, 0) + pack_string(name) + pack_string("") + pack_string("") + pack_string(""))


def prop_desc(code, dt, cur, choices, writable=True, sony_enabled=None) -> bytes:
    head = struct.pack("<HHB", code, dt, 1 if writable else 0)
    if sony_enabled is not None:
        head += struct.pack("<B", 1 if sony_enabled else 0)
    body = pack_value(dt, cur) + pack_value(dt, cur)
    if choices:
        body += struct.pack("<BH", 2, len(choices)) + b"".join(pack_value(dt, c) for c in choices)
    else:
        body += struct.pack("<B", 0)
    return head + body


def _jpeg(text: str, w=1200, h=800) -> bytes:
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (w, h), (70, 90, 120))
    d = ImageDraw.Draw(im)
    for i in range(0, w, 60):
        d.line([(i, 0), (i - h // 2, h)], fill=(90, 110, 140), width=6)
    d.ellipse((w * 0.3, h * 0.2, w * 0.7, h * 0.8), fill=(225, 205, 160))
    d.text((20, 20), text, fill=(255, 255, 255))
    b = io.BytesIO()
    im.save(b, "JPEG", quality=88)
    return b.getvalue()


class SimTransport:
    name = "sim"

    def __init__(self, brand: str):
        self.brand = brand
        self.manuf, self.model, self.vid = MODELS[brand]
        self.lock = threading.Lock()
        self.objects: dict[int, tuple[str, bytes]] = {}
        self.next_handle = 0x00010001
        self.shots = 0
        self.ev: list[Event] = []
        self.busy = 0
        self.live = False
        self.sdram_pending = []
        self.canon_pending = []
        self.canon_first = True
        self.sony_mem = 0
        self.sony_s1 = self.sony_s2 = 1
        self.closed = False
        # property values (raw camera encodings, see values.py)
        if brand == "canon":
            self.props = {Prop.CanonAperture: (0x0006, 0x28, [0x20, 0x23, 0x25, 0x28, 0x2B, 0x2D, 0x30, 0x40, 0x50]),
                          Prop.CanonShutterSpeed: (0x0006, 0x70, [0x60, 0x65, 0x68, 0x6D, 0x70, 0x75, 0x78, 0x80, 0x88]),
                          Prop.CanonISOSpeed: (0x0006, 0x48, [0x00, 0x48, 0x50, 0x58, 0x60, 0x68, 0x70]),
                          Prop.CanonExpCompensation: (0x0006, 0, [0xF8, 0xFB, 0xFD, 0, 3, 5, 8]),
                          Prop.CanonWhiteBalance: (0x0006, 0, [0, 1, 2, 3, 4, 5, 8]),
                          Prop.CanonAutoExposureMode: (0x0006, 3, []), Prop.CanonBatteryPower: (0x0006, 4, [])}
        elif brand == "sony":
            self.props = {Prop.SonyShutterSpeed: (0x0006, (1 << 16) | 125, [(1 << 16) | d for d in (30, 60, 125, 250, 500, 1000)]),
                          Prop.FNumber: (0x0004, 800, [280, 400, 560, 800, 1100, 1600]),
                          Prop.SonyISO: (0x0006, 100, [0xFFFFFF, 100, 200, 400, 800, 1600, 3200]),
                          Prop.ExposureBiasCompensation: (0x0003, 0, [-1000, -667, -333, 0, 333, 667, 1000]),
                          Prop.WhiteBalance: (0x0004, 2, [2, 4, 0x8010, 0x8011, 6, 0x8012]),
                          Prop.ExposureProgramMode: (0x0004, 1, []), Prop.SonyBatteryLevel: (0x0001, 80, []),
                          Prop.SonyObjectInMemory: (0x0004, 0, [])}
        else:
            shutter = Prop.NikonExposureTime if brand == "nikon" else Prop.ExposureTime
            sh_ch = [(1 << 16) | d for d in (30, 60, 125, 250, 500)] if brand == "nikon" else [333, 166, 80, 40, 20]
            self.props = {shutter: (0x0006, sh_ch[2], sh_ch),
                          Prop.FNumber: (0x0004, 560, [280, 400, 560, 800, 1100]),
                          Prop.ExposureIndex: (0x0004, 200, [64, 100, 200, 400, 800, 1600]),
                          Prop.ExposureBiasCompensation: (0x0003, 0, [-1000, -333, 0, 333, 1000]),
                          Prop.WhiteBalance: (0x0004, 2, [2, 4, 6, 7]),
                          Prop.ExposureProgramMode: (0x0004, 1, []), Prop.BatteryLevel: (0x0002, 75, [])}

    # ---------------------------------------------------------------- helpers
    def _ops(self):
        base = [Op.GetDeviceInfo, Op.GetObjectHandles, Op.GetObjectInfo, Op.GetObject, Op.InitiateCapture,
                Op.GetDevicePropDesc, Op.SetDevicePropValue]
        extra = {"nikon": [Op.NikonCapture, Op.NikonCheckEvent, Op.NikonDeviceReady, Op.NikonStartLiveView,
                           Op.NikonEndLiveView, Op.NikonGetLiveViewImg],
                 "canon": [Op.CanonSetRemoteMode, Op.CanonSetEventMode, Op.CanonGetEvent, Op.CanonTransferComplete,
                           Op.CanonRemoteReleaseOn, Op.CanonRemoteReleaseOff, Op.CanonSetDevicePropValueEx,
                           Op.CanonGetViewFinderData],
                 "sony": [Op.SonySDIOConnect, Op.SonyGetSDIOGetExtDeviceInfo, Op.SonySetControlDeviceA,
                          Op.SonySetControlDeviceB, Op.SonyGetAllDevicePropData],
                 "fuji": [Op.GetStorageIDs, Op.GetStorageInfo, Op.DeleteObject, Op.InitiateOpenCapture,
                          Op.TerminateOpenCapture]}
        return base + extra.get(self.brand, [])

    def _new_object(self) -> int:
        self.shots += 1
        ext = "JPG"
        name = {"sony": f"DSC{self.shots:05d}.{ext}", "nikon": f"DSC_{self.shots:04d}.{ext}",
                "canon": f"_MG_{self.shots:04d}.{ext}", "fuji": f"DSCF{self.shots:04d}.{ext}"}[self.brand]
        h = self.next_handle
        self.next_handle += 1
        self.objects[h] = (name, _jpeg(f"{self.model} — scatto {self.shots}"))
        return h

    def _canon_records(self) -> bytes:
        out = b""
        if self.canon_first:
            self.canon_first = False
            for code, (_dt, cur, ch) in self.props.items():
                out += struct.pack("<IIII", 16, Ev.CanonPropValueChanged, code, cur)
                if ch:
                    out += struct.pack("<IIIII", 20 + 4 * len(ch), Ev.CanonAvailListChanged, code, 3, len(ch)) + struct.pack(f"<{len(ch)}I", *ch)
        for h in self.canon_pending:
            name = self.objects[h][0].encode() + b"\x00"
            pl = struct.pack("<IIHHII", h, 0x00020001, 0x3801, 0, len(self.objects[h][1]), 0) + b"\x00" * 8 + name
            out += struct.pack("<II", 8 + len(pl), Ev.CanonObjectAddedEx) + pl
        self.canon_pending = []
        return out + struct.pack("<II", 8, 0)

    def _sony_all(self) -> bytes:
        blobs = [prop_desc(c, dt, cur, ch, writable=c not in (Prop.ExposureProgramMode, Prop.SonyBatteryLevel, Prop.SonyObjectInMemory),
                           sony_enabled=True) for c, (dt, cur, ch) in self.props.items()]
        return struct.pack("<Q", len(blobs)) + b"".join(blobs)

    # ---------------------------------------------------------------- transport API
    def events(self):
        with self.lock:
            e, self.ev = self.ev, []
            return e

    def close(self):
        self.closed = True

    def transact(self, op, params=(), data=None, timeout=10.0) -> Response:
        with self.lock:
            time.sleep(0.002)
            return self._do(op, list(params or []), data)

    def _do(self, op, p, data) -> Response:
        b = self.brand
        if op == Op.GetDeviceInfo:
            return Response(OK, [], device_info(self.manuf, self.model, self._ops(), list(self.props)))
        if op == Op.GetObjectHandles:
            hs = [h for h in self.objects if h < 0xFFFF0000]
            return Response(OK, [], _arr("I", hs))
        if op in (Op.GetObjectInfo, Op.GetObject):
            h = p[0] if p else 0
            if b == "fuji" and h == 0x80000001 and op == Op.GetObject:
                return Response(OK, [], _jpeg("LIVE", 1024, 768)) if self.live else Response(0x2009)
            if b == "sony" and h == SONY_LIVE_HANDLE and op == Op.GetObject:
                return Response(OK, [], b"\x00" * 136 + _jpeg("LIVE", 320, 214))
            if b == "sony" and h == SONY_SHOT_HANDLE:
                if not self.sony_mem:
                    return Response(0x2009)
                k = min(self.objects)
                name, blob = self.objects[k]
                if op == Op.GetObject:
                    del self.objects[k]
                    self.sony_mem = 0x8000 | len(self.objects) if self.objects else 0
                    self.props[Prop.SonyObjectInMemory] = (0x0004, self.sony_mem, [])
                    return Response(OK, [], blob)
                return Response(OK, [], object_info(name, len(blob)))
            if h not in self.objects:
                return Response(0x2009)
            name, blob = self.objects[h]
            # Fujifilm tether mode: shots live in the internal buffer (storage 0x10000001, Fixed RAM)
            st = 0x10000001 if b == "fuji" else 0x00010001
            return Response(OK, [], blob if op == Op.GetObject else object_info(name, len(blob), storage=st))
        if op == Op.InitiateOpenCapture and b == "fuji":
            self.live = True
            return Response(OK)
        if op == Op.TerminateOpenCapture and b == "fuji":
            self.live = False
            return Response(OK)
        if op == Op.GetStorageIDs:
            return Response(OK, [], _arr("I", [0x10000001] if b == "fuji" else [0x00010001]))
        if op == Op.GetStorageInfo:
            # type 3 = Fixed RAM (Fuji buffer), 4 = Removable RAM (memory card)
            return Response(OK, [], struct.pack("<HHH", 3 if b == "fuji" else 4, 2, 0) + b"\x00" * 20)
        if op == Op.DeleteObject and b == "fuji":
            return Response(OK) if self.objects.pop(p[0] if p else 0, None) else Response(0x2009)
        if op == Op.InitiateCapture:
            h = self._new_object()
            self.ev.append(Event(Ev.ObjectAdded, [h]))
            return Response(OK)
        if op == Op.GetDevicePropDesc:
            c = p[0] if p else 0
            if c not in self.props:
                return Response(0x200A)
            dt, cur, ch = self.props[c]
            return Response(OK, [], prop_desc(c, dt, cur, ch, writable=c not in (Prop.ExposureProgramMode, Prop.BatteryLevel)))
        if op == Op.SetDevicePropValue:
            c = p[0] if p else 0
            if c not in self.props:
                return Response(0x200A)
            dt, _cur, ch = self.props[c]
            v = struct.unpack("<" + {3: "h", 4: "H", 6: "I", 1: "b", 2: "B"}[dt], data)[0]
            self.props[c] = (dt, v, ch)
            return Response(OK)
        # ---- Nikon
        if b == "nikon":
            if op == Op.NikonCapture:
                h = 0xFFFF0001
                name_h = self._new_object()
                self.objects[h] = self.objects.pop(name_h)
                self.sdram_pending.append(h)
                self.busy = 2
                return Response(OK)
            if op == Op.NikonDeviceReady:
                if self.busy:
                    self.busy -= 1
                    return Response(DEVICE_BUSY)
                return Response(OK)
            if op == Op.NikonCheckEvent:
                evs = [(Ev.NikonObjectAddedInSdram, h) for h in self.sdram_pending]
                self.sdram_pending = []
                return Response(OK, [], struct.pack("<H", len(evs)) + b"".join(struct.pack("<HI", c, h) for c, h in evs))
            if op == Op.NikonStartLiveView:
                self.live = True
                return Response(OK)
            if op == Op.NikonEndLiveView:
                self.live = False
                return Response(OK)
            if op == Op.NikonGetLiveViewImg:
                return Response(OK, [], b"\x00" * 384 + _jpeg("LIVE", 320, 214)) if self.live else Response(0xA00B)
        # ---- Canon
        if b == "canon":
            if op in (Op.CanonSetRemoteMode, Op.CanonSetEventMode, Op.CanonTransferComplete, Op.CanonRemoteReleaseOn):
                return Response(OK)
            if op == Op.CanonRemoteReleaseOff:
                self.canon_pending.append(self._new_object())
                return Response(OK)
            if op == Op.CanonGetEvent:
                return Response(OK, [], self._canon_records())
            if op == Op.CanonSetDevicePropValueEx:
                _size, code, val = struct.unpack("<III", data[:12])
                if code == Prop.CanonEVFOutputDevice:
                    self.live = val == 2
                elif code in self.props:
                    dt, _c, ch = self.props[code]
                    self.props[code] = (dt, val, ch)
                return Response(OK)
            if op == Op.CanonGetViewFinderData:
                return Response(OK, [], struct.pack("<II", 8, 1) + _jpeg("LIVE", 320, 214)) if self.live else Response(0xA102)
        # ---- Sony
        if b == "sony":
            if op in (Op.SonySDIOConnect, Op.SonyGetSDIOGetExtDeviceInfo):
                return Response(OK, [], struct.pack("<H", 0x00C8) if op == Op.SonyGetSDIOGetExtDeviceInfo else b"")
            if op == Op.SonyGetAllDevicePropData:
                return Response(OK, [], self._sony_all())
            if op == Op.SonySetControlDeviceB:
                v = struct.unpack("<H", data[:2])[0]
                if p[0] == Prop.SonyShutterFull:
                    if self.sony_s2 == 2 and v == 1 and self.sony_s1 == 2:
                        self._new_object()
                        self.sony_mem = 0x8000 | len(self.objects)
                        self.props[Prop.SonyObjectInMemory] = (0x0004, self.sony_mem, [])
                    self.sony_s2 = v
                elif p[0] == Prop.SonyShutterHalf:
                    self.sony_s1 = v
                return Response(OK)
            if op == Op.SonySetControlDeviceA:
                c = p[0]
                if c in self.props:
                    dt, _cur, ch = self.props[c]
                    v = struct.unpack("<" + {3: "h", 4: "H", 6: "I", 1: "b"}[dt], data)[0]
                    self.props[c] = (dt, v, ch)
                    return Response(OK)
                return Response(0x200A)
        return Response(0x2005)
