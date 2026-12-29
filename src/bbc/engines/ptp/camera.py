"""BagBridge 3 — camera drivers over a PTP transport (phase 7, written by Claude).

A transport offers:
    transact(op, params=(), data=None, timeout=10.0) -> proto.Response   (never raises on a PTP error code)
    events() -> list[proto.Event]       PTP interrupt events received since the last call (may be empty)
    close()
The transport opens the PTP session itself (ImageCaptureCore / WPD do it), so drivers never send OpenSession.

Driver interface (Camera): connect(), close(), capture() (release only), poll() → list of new object refs,
download(ref) → (camera file name, bytes), props() → normalised list, set_prop(key, raw), live_start(),
live_frame() → JPEG bytes | None, live_stop(). Brand specifics (public vendor extensions):
  Sony (PC Remote): SDIO connect handshake, all properties at once (0x9209), shutter via S1/S2 control props,
                    captures appear as the virtual object 0xFFFFC001 (flag 0x8000 in prop 0xD215), live view 0xFFFFC002.
  Nikon:            capture to SDRAM (0x90C0, no card needed), DeviceReady polling, CheckEvent (0x90C7),
                    live view 0x9201/0x9203/0x9202.
  Canon EOS:        remote + event mode, GetEvent polling (objects and property values), RemoteReleaseOn/Off,
                    TransferComplete after download, EVF output to the PC and GetViewFinderData.
  Fujifilm/other:   standard InitiateCapture, ObjectAdded events or a new-handle scan, standard properties.
Sony and Fujifilm specifics in particular must be verified on the user's cameras (see STATO_LAVORI).
"""

from __future__ import annotations

import logging
import struct
import time

from bbc.engines.ptp import values
from bbc.engines.ptp.proto import (OK, DEVICE_BUSY, Ev, Op, Prop, PTPError, SONY_LIVE_HANDLE, SONY_SHOT_HANDLE,
                                    canon_prop_blob, find_jpeg, pack_value, parse_canon_events, parse_device_info,
                                    parse_nikon_events, parse_object_info, parse_prop_desc, parse_sony_all_props)

logger = logging.getLogger("bbc.tether")

VENDORS = {0x054C: "sony", 0x04B0: "nikon", 0x04A9: "canon", 0x04CB: "fuji"}
KEYS = ("program", "shutter", "aperture", "iso", "ec", "wb", "battery")
READ_ONLY = {"program", "battery"}


def brand_of(vid: int | None, manufacturer: str = "") -> str:
    if vid in VENDORS:
        return VENDORS[vid]
    m = (manufacturer or "").lower()
    for k in ("sony", "nikon", "canon"):
        if k in m:
            return k
    return "fuji" if "fuji" in m else "generic"


class Camera:
    brand = "generic"
    PROPS = {"program": Prop.ExposureProgramMode, "shutter": Prop.ExposureTime, "aperture": Prop.FNumber,
             "iso": Prop.ExposureIndex, "ec": Prop.ExposureBiasCompensation, "wb": Prop.WhiteBalance, "battery": Prop.BatteryLevel}

    def __init__(self, transport, info=None):
        self.t = transport
        self.info = info
        self.live = False
        self._known: set[int] = set()
        self._pending: list = []

    # ---------------------------------------------------------------- helpers
    def call(self, op, params=(), data=None, timeout=10.0, accept=(OK,)):
        r = self.t.transact(op, list(params), data, timeout)
        if r.code not in accept:
            raise PTPError(op, r.code)
        return r

    def supports(self, op: int) -> bool:
        return bool(self.info and op in self.info.ops)

    def has_prop(self, code: int) -> bool:
        return bool(self.info and code in self.info.props)

    def wait_ready(self, timeout=8.0):
        """Nikon-style DeviceReady polling; other brands just sleep a little."""
        time.sleep(0.05)

    # ---------------------------------------------------------------- life cycle
    def connect(self):
        if self.info is None:
            self.info = parse_device_info(self.call(Op.GetDeviceInfo).data)
        self._known = set(self._handles())

    def close(self):
        if self.live:
            try:
                self.live_stop()
            except Exception:  # noqa: BLE001
                pass

    def _handles(self) -> list[int]:
        try:
            r = self.call(Op.GetObjectHandles, [0xFFFFFFFF, 0, 0], timeout=15.0)
        except PTPError:
            return []
        return list(struct.unpack_from(f"<{len(r.data) // 4 - 1}I", r.data, 4)) if len(r.data) >= 4 else []

    # ---------------------------------------------------------------- capture
    def capture(self):
        self.call(Op.InitiateCapture, [0, 0], timeout=15.0)

    def poll(self) -> list:
        """New objects to download (object handles or brand specific refs)."""
        new = []
        for e in self.t.events():
            if e.code == Ev.ObjectAdded and e.params:
                h = e.params[0]
                if h not in self._known:
                    self._known.add(h)
                    new.append(h)
        new = self._pending + new
        self._pending = []
        return new

    def scan(self) -> list:
        """Fallback when a camera sends no events: handles that were not there before."""
        hs = self._handles()
        new = [h for h in hs if h not in self._known]
        self._known.update(new)
        return new

    def download(self, ref) -> tuple[str, bytes]:
        info = parse_object_info(self.call(Op.GetObjectInfo, [ref], timeout=10.0).data)
        if info.format == 0x3001:                 # association (folder)
            return "", b""
        data = self.call(Op.GetObject, [ref], timeout=120.0).data
        return info.filename or f"IMG_{ref & 0xFFFF:04d}", data

    # ---------------------------------------------------------------- properties
    def _desc(self, code):
        return parse_prop_desc(self.call(Op.GetDevicePropDesc, [code], timeout=5.0).data)

    def props(self) -> list[dict]:
        out = []
        for key in KEYS:
            code = self.PROPS.get(key)
            if not code or not self.has_prop(code):
                continue
            try:
                p = self._desc(code)
            except (PTPError, ValueError):
                continue
            out.append(self._norm(key, p.current, p.choices, p.writable and key not in READ_ONLY))
        return out

    def _norm(self, key, value, choices, writable) -> dict:
        v = int(value) if isinstance(value, int) else 0
        return {"key": key, "code": self.PROPS.get(key, 0), "value": v, "display": values.label(self.brand, key, v),
                "choices": values.nominal_list(self.brand, key, [int(c) for c in choices if isinstance(c, int)]) if choices else [],
                "writable": bool(writable)}

    def set_prop(self, key: str, raw: int):
        code = self.PROPS.get(key)
        if not code or key in READ_ONLY:
            raise KeyError(key)
        p = self._desc(code)
        self.call(Op.SetDevicePropValue, [code], pack_value(p.dtype, raw), timeout=5.0)

    # ---------------------------------------------------------------- live view
    def supports_live(self) -> bool:
        return False

    def live_start(self):
        raise PTPError(0, 0x2005, "Live View not supported by this camera")

    def live_frame(self) -> bytes | None:
        return None

    def live_stop(self):
        self.live = False


# ====================================================================== Nikon
class Nikon(Camera):
    brand = "nikon"

    def __init__(self, transport, info=None):
        super().__init__(transport, info)
        self.PROPS = dict(Camera.PROPS)

    def connect(self):
        super().connect()
        if self.has_prop(Prop.NikonExposureTime):
            self.PROPS["shutter"] = Prop.NikonExposureTime

    OUT_OF_FOCUS = 0xA002

    def wait_ready(self, timeout=8.0) -> int:
        """Poll DeviceReady until the camera is no longer busy; returns the last response code."""
        if not self.supports(Op.NikonDeviceReady):
            time.sleep(0.3)
            return OK
        end = time.time() + timeout
        code = DEVICE_BUSY
        while time.time() < end:
            code = self.t.transact(Op.NikonDeviceReady, [], None, 3.0).code
            if code != DEVICE_BUSY:
                return code
            time.sleep(0.08)
        return code

    def capture(self):
        """Verified on D810 (2026-12-23): AfDrive, then InitiateCaptureRecInSdram (0x90C0) with ONE parameter
        (0xFFFFFFFF; two parameters answer 0x2006). With focus priority the body refuses to release when it cannot
        focus: DeviceReady answers 0xA002 (out of focus) and no file is produced. Files go where the camera records
        (memory card: ObjectAdded; SDRAM: ObjectAddedInSdram)."""
        if self.live:                       # the manager restarts live view after the download
            self.live_stop()
        if not self.supports(Op.NikonCapture):
            super().capture()
            self.wait_ready(20.0)
            return
        if self.supports(Op.NikonAfDrive):
            r = self.t.transact(Op.NikonAfDrive, [], None, 10.0)
            if r.code == OK:
                self.wait_ready(8.0)        # 0xA002 here is fine: in MF or release priority the shot still happens
        self.call(Op.NikonCapture, [0xFFFFFFFF], timeout=15.0, accept=(OK, DEVICE_BUSY))
        if self.wait_ready(20.0) == self.OUT_OF_FOCUS:
            raise PTPError(Op.NikonCapture, self.OUT_OF_FOCUS,
                           "Focus not found: aim at a subject with contrast (not too close) or set the lens to MF")

    _last_scan = 0.0

    def scan(self) -> list:
        """New objects on the card without events (D810, 2026-12-23: shots taken with the camera's shutter button were
        written to the card but announced by no event). An object whose info is not readable yet (being written)
        is retried at the next scan instead of being marked as known."""
        out = []
        for h in self._handles():
            if h in self._known:
                continue
            r = self.t.transact(Op.GetObjectInfo, [h], None, 5.0)
            if r.code != OK or len(r.data) < 53:
                continue
            self._known.add(h)
            if parse_object_info(r.data).format != 0x3001:          # not a folder
                out.append(h)
        return out

    def poll(self):
        new = super().poll()
        if not new and time.time() - self._last_scan > 2.0:
            self._last_scan = time.time()
            try:
                new = self.scan()
            except PTPError:
                new = []
        if self.supports(Op.NikonCheckEvent):
            try:
                for e in parse_nikon_events(self.call(Op.NikonCheckEvent, timeout=3.0).data):
                    if e.code in (Ev.ObjectAdded, Ev.NikonObjectAddedInSdram) and e.params:
                        h = e.params[0] or 0xFFFF0001
                        if h not in self._known or h == 0xFFFF0001:
                            self._known.add(h)
                            new.append(h)
            except PTPError:
                pass
        return new

    def supports_live(self):
        return self.supports(Op.NikonStartLiveView)

    def live_start(self):
        if not self.supports(Op.NikonStartLiveView):
            return super().live_start()
        self.call(Op.NikonStartLiveView, timeout=5.0, accept=(OK, DEVICE_BUSY))
        self.wait_ready(5.0)
        self.live = True

    def live_frame(self):
        if not self.live:
            return None
        r = self.t.transact(Op.NikonGetLiveViewImg, [], None, 3.0)
        return find_jpeg(r.data) if r.code == OK else None

    def live_stop(self):
        if self.live and self.supports(Op.NikonEndLiveView):
            self.t.transact(Op.NikonEndLiveView, [], None, 3.0)
            # D810: the mirror goes down after EndLiveView; a capture sent before the body is ready is accepted but
            # silently not taken (no event, no file). Wait for DeviceReady and give the mirror a moment.
            self.wait_ready(5.0)
            time.sleep(0.3)
        self.live = False


# ====================================================================== Canon EOS
class Canon(Camera):
    brand = "canon"
    PROPS = {"program": Prop.CanonAutoExposureMode, "shutter": Prop.CanonShutterSpeed, "aperture": Prop.CanonAperture,
             "iso": Prop.CanonISOSpeed, "ec": Prop.CanonExpCompensation, "wb": Prop.CanonWhiteBalance, "battery": Prop.CanonBatteryPower}

    def __init__(self, transport, info=None):
        super().__init__(transport, info)
        self.vals: dict[int, int] = {}
        self.avail: dict[int, list] = {}

    def connect(self):
        if self.info is None:
            self.info = parse_device_info(self.call(Op.GetDeviceInfo).data)
        if self.supports(Op.CanonSetRemoteMode):
            self.call(Op.CanonSetRemoteMode, [1], accept=(OK, DEVICE_BUSY))
        if self.supports(Op.CanonSetEventMode):
            self.call(Op.CanonSetEventMode, [1], accept=(OK, DEVICE_BUSY))
        self._events()            # first GetEvent returns every property value and list

    def _events(self) -> list:
        if not self.supports(Op.CanonGetEvent):
            return []
        new = []
        r = self.t.transact(Op.CanonGetEvent, [], None, 5.0)
        if r.code != OK:
            return []
        for rec in parse_canon_events(r.data):
            typ = rec["type"]
            if typ == Ev.CanonPropValueChanged and "prop" in rec:
                self.vals[rec["prop"]] = rec["value"]
            elif typ == Ev.CanonAvailListChanged and "prop" in rec:
                self.avail[rec["prop"]] = rec["choices"]
            elif typ in (Ev.CanonObjectAddedEx, Ev.CanonRequestObjectTransfer) and rec.get("handle"):
                h = rec["handle"]
                if h not in self._known:
                    self._known.add(h)
                    new.append(h)
        return new

    def close(self):
        super().close()
        try:
            if self.supports(Op.CanonSetEventMode):
                self.t.transact(Op.CanonSetEventMode, [0], None, 3.0)
            if self.supports(Op.CanonSetRemoteMode):
                self.t.transact(Op.CanonSetRemoteMode, [0], None, 3.0)
        except Exception:  # noqa: BLE001
            pass

    def capture(self):
        if self.supports(Op.CanonRemoteReleaseOn):
            self.call(Op.CanonRemoteReleaseOn, [3, 0], timeout=10.0, accept=(OK, DEVICE_BUSY))
            time.sleep(0.15)
            self.call(Op.CanonRemoteReleaseOff, [3], timeout=10.0, accept=(OK, DEVICE_BUSY))
        else:
            super().capture()

    def poll(self):
        return super().poll() + self._events()

    def download(self, ref):
        name, data = super().download(ref)
        if self.supports(Op.CanonTransferComplete):
            self.t.transact(Op.CanonTransferComplete, [ref], None, 5.0)
        return name, data

    def props(self):
        self._events()
        out = []
        for key in KEYS:
            code = self.PROPS[key]
            if code in self.vals:
                out.append(self._norm(key, self.vals[code], self.avail.get(code, []), key not in READ_ONLY))
        return out

    def set_prop(self, key, raw):
        code = self.PROPS.get(key)
        if not code or key in READ_ONLY:
            raise KeyError(key)
        self.call(Op.CanonSetDevicePropValueEx, [], canon_prop_blob(code, int(raw)), timeout=5.0)
        self.vals[code] = int(raw)

    def supports_live(self):
        return self.supports(Op.CanonGetViewFinderData)

    def live_start(self):
        self.call(Op.CanonSetDevicePropValueEx, [], canon_prop_blob(Prop.CanonEVFOutputDevice, 2), timeout=5.0)
        self.live = True
        time.sleep(0.3)

    def live_frame(self):
        if not self.live:
            return None
        r = self.t.transact(Op.CanonGetViewFinderData, [0x00100000], None, 3.0)
        return find_jpeg(r.data) if r.code == OK else None

    def live_stop(self):
        if self.live:
            self.t.transact(Op.CanonSetDevicePropValueEx, [], canon_prop_blob(Prop.CanonEVFOutputDevice, 0), 3.0)
        self.live = False


# ====================================================================== Sony
def _sony_shutters() -> list[int]:
    """30" … 1/8000 in 1/3 stops, Sony encoding (num << 16) | den."""
    longs = [(30, 1), (25, 1), (20, 1), (15, 1), (13, 1), (10, 1), (8, 1), (6, 1), (5, 1), (4, 1), (32, 10), (25, 10), (2, 1),
             (16, 10), (13, 10), (1, 1), (8, 10), (6, 10), (5, 10), (4, 10)]
    shorts = [3, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30, 40, 50, 60, 80, 100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000,
              1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400, 8000]
    return [(n << 16) | d for n, d in longs] + [(1 << 16) | d for d in shorts]


SONY_APERTURES = [100, 110, 120, 140, 160, 180, 200, 220, 250, 280, 320, 350, 400, 450, 500, 560, 630, 710, 800, 900, 1000,
                  1100, 1300, 1400, 1600, 1800, 2000, 2200]


class Sony(Camera):
    """Verified on ILCE-7RM2 (firmware 4.0, PC Remote, 2026-12-23): SDIO handshake, then the property values are
    filled after about a second; shutter speed, aperture, ISO and exposure compensation are read-only as values and
    change in steps with SetControlDeviceB (int8 +1 = shorter time / larger f-number / higher ISO), white balance is
    set by value with SetControlDeviceA; values read back with a short delay; live view ~18 fps (0xFFFFC002)."""
    brand = "sony"
    PROPS = {"program": Prop.ExposureProgramMode, "shutter": Prop.SonyShutterSpeed, "aperture": Prop.FNumber,
             "iso": Prop.SonyISO, "ec": Prop.ExposureBiasCompensation, "wb": Prop.WhiteBalance, "battery": Prop.SonyBatteryLevel}
    STEPPED = ("shutter", "aperture", "iso", "ec")

    def connect(self):
        if self.info is None:
            self.info = parse_device_info(self.call(Op.GetDeviceInfo).data)
        for step in ((1, 0, 0), (2, 0, 0)):
            self.call(Op.SonySDIOConnect, list(step), accept=(OK, DEVICE_BUSY))
        self.call(Op.SonyGetSDIOGetExtDeviceInfo, [0xC8], accept=(OK, DEVICE_BUSY))
        self.call(Op.SonySDIOConnect, [3, 0, 0], accept=(OK, DEVICE_BUSY))
        try:
            self.info = parse_device_info(self.call(Op.GetDeviceInfo).data)
        except (PTPError, ValueError):
            pass
        end = time.time() + 3.0                     # values arrive about a second after the handshake
        while time.time() < end:
            try:
                a = self._all()
            except (PTPError, ValueError):
                a = {}
            if any(isinstance(p.current, int) and p.current for c, p in a.items() if c in (Prop.SonyShutterSpeed, Prop.FNumber)):
                break
            time.sleep(0.2)

    def _all(self):
        return parse_sony_all_props(self.call(Op.SonyGetAllDevicePropData, timeout=5.0).data)

    def _control(self, code, value, dtype=0x0004):
        self.call(Op.SonySetControlDeviceB, [code], pack_value(dtype, value), timeout=5.0)

    def capture(self):
        self._control(Prop.SonyShutterHalf, 2)
        time.sleep(0.12)
        self._control(Prop.SonyShutterFull, 2)
        time.sleep(0.16)
        self._control(Prop.SonyShutterFull, 1)
        self._control(Prop.SonyShutterHalf, 1)

    def poll(self):
        try:
            p = self._all().get(Prop.SonyObjectInMemory)
        except (PTPError, ValueError):
            return []
        if p is not None and isinstance(p.current, int) and p.current & 0x8000:
            return [SONY_SHOT_HANDLE]
        return []

    def download(self, ref):
        info = parse_object_info(self.call(Op.GetObjectInfo, [SONY_SHOT_HANDLE], timeout=10.0).data)
        data = self.call(Op.GetObject, [SONY_SHOT_HANDLE], timeout=120.0).data
        return info.filename or "DSC.ARW", data

    def props(self):
        allp = self._all()
        out = []
        for key in KEYS:
            p = allp.get(self.PROPS[key])
            if p is None and key == "battery":
                p = allp.get(Prop.BatteryLevel)
            if p is None:
                continue
            choices = p.choices
            if key == "shutter" and not choices:
                choices = _sony_shutters()
            elif key == "aperture" and not choices:
                choices = SONY_APERTURES
            writable = key not in READ_ONLY and (p.writable or (key in self.STEPPED and p.enabled == 1))
            out.append(self._norm(key, p.current, choices, writable))
        return out

    @staticmethod
    def _rank(key, raw):
        """Comparable value growing with Sony's +1 step: shorter time, larger f-number, higher ISO, more EV."""
        if key == "shutter":
            num, den = (raw >> 16) & 0xFFFF, raw & 0xFFFF
            return -(num / den) if den else 0.0
        if key == "iso":
            v = raw & 0xFFFFFF
            return 0 if v == 0xFFFFFF else v
        if key == "ec":
            return raw - 65536 if raw > 32767 else raw
        return raw

    def set_prop(self, key, raw):
        code = self.PROPS.get(key)
        if not code or key in READ_ONLY:
            raise KeyError(key)
        p = self._all().get(code)
        if p is None:
            raise KeyError(key)
        if p.writable:
            self.call(Op.SonySetControlDeviceA, [code], pack_value(p.dtype, raw), timeout=5.0)
            return
        if key not in self.STEPPED or p.enabled != 1:
            raise PTPError(Op.SonySetControlDeviceA, 0x200A, "This setting is controlled on the camera")
        target = self._rank(key, int(raw))
        cur = p.current
        for _ in range(60):                         # one step at a time, waiting for the camera to apply it
            now = self._rank(key, cur)
            if abs(now - target) < 1e-9:
                return
            step = 1 if target > now else -1
            self.call(Op.SonySetControlDeviceB, [code], pack_value(0x0001, step), timeout=5.0)
            end, new = time.time() + 2.0, cur
            while time.time() < end and new == cur:
                time.sleep(0.15)
                new = self._all()[code].current
            if new == cur:
                return                              # lens / camera limit reached
            if (self._rank(key, new) - target) * step > 0:
                return                              # passed between two values: keep the nearest the camera offers
            cur = new

    def supports_live(self):
        return True

    def live_start(self):
        self.live = True

    def live_frame(self):
        if not self.live:
            return None
        r = self.t.transact(Op.GetObject, [SONY_LIVE_HANDLE], None, 3.0)
        return find_jpeg(r.data) if r.code == OK else None


# ====================================================================== Fujifilm
class Fuji(Camera):
    """Verified on X-H2 (firmware 5.20, 2026-12-23, "USB tether shooting AUTO"): PC priority (0xD207 = 2) must be
    set once and given a moment before the first command (writing it again answers 0xA002); the shutter is the
    release gesture prop 0xD208 (0x0200 focus, 0x0304 release), each followed by InitiateCapture; the focus state
    0xD209 goes 1 (working) → 2 (ok) / 3 (failed); new files arrive as standard ObjectAdded events."""
    brand = "fuji"
    _last_scan = 0.0

    def _u16(self, code):
        r = self.t.transact(Op.GetDevicePropValue, [code], None, 3.0)
        return struct.unpack("<H", r.data[:2])[0] if r.code == OK and len(r.data) >= 2 else None

    def _pc_priority(self):
        if self.has_prop(Prop.FujiPriorityMode) and self._u16(Prop.FujiPriorityMode) != 2:
            self.t.transact(Op.SetDevicePropValue, [Prop.FujiPriorityMode], pack_value(0x0004, 2), 5.0)
            time.sleep(0.6)

    _buffers: set[int] | None = None

    def connect(self):
        self._buffers = None
        super().connect()
        self._pc_priority()
        # shots left in the internal buffer (e.g. taken while the app was closed, or not delivered because of an
        # error) were never downloaded: deliver them now instead of treating them as already known
        left = []
        for h in list(self._known):
            try:
                if parse_object_info(self.call(Op.GetObjectInfo, [h], timeout=5.0).data).storage in self._buffer_storages():
                    left.append(h)
            except PTPError:
                pass
        if left:
            logger.info("fuji: %d shot(s) left in the camera buffer, downloading them", len(left))
            self._known.difference_update(left)
            self._pending = sorted(left)

    def close(self):
        super().close()
        try:                                       # give the camera its own controls back
            if self.has_prop(Prop.FujiPriorityMode):
                self.t.transact(Op.SetDevicePropValue, [Prop.FujiPriorityMode], pack_value(0x0004, 1), 3.0)
        except Exception:  # noqa: BLE001
            pass

    # ---------------------------------------------------------------- live view (verified on X-H2, 2026-12-23)
    # InitiateOpenCapture starts the stream, each GetObject(0x80000001) returns the latest JPEG (1024x768),
    # TerminateOpenCapture(0xFFFFFFFF) stops it. Same sequence as libgphoto2's Fujifilm preview (no code copied).
    LIVE_HANDLE = 0x80000001

    def supports_live(self) -> bool:
        return self.supports(Op.InitiateOpenCapture) and self.supports(Op.TerminateOpenCapture)

    def live_start(self):
        if not self.supports_live():
            return super().live_start()
        self._pc_priority()
        self.call(Op.InitiateOpenCapture, [0, 0], timeout=10.0)
        self.live = True

    def live_frame(self):
        if not self.live:
            return None
        r = self.t.transact(Op.GetObject, [self.LIVE_HANDLE], None, 3.0)
        # the camera keeps returning the same frame until it is consumed: DeleteObject asks for the next one
        # (measured: 1 distinct frame in 3 s without it, ~19 distinct frames per second with it)
        self.t.transact(Op.DeleteObject, [self.LIVE_HANDLE, 0], None, 3.0)
        return r.data if r.code == OK and r.data[:2] == b"\xff\xd8" else None

    def _handles(self) -> list[int]:
        return [h for h in super()._handles() if h != self.LIVE_HANDLE]   # the live view frame is not a shot

    def live_stop(self):
        if self.live:
            try:
                self.t.transact(Op.TerminateOpenCapture, [0xFFFFFFFF], None, 5.0)
            finally:
                self.live = False

    def capture(self):
        if not self.has_prop(Prop.FujiCaptureControl):
            return super().capture()
        if self.live:                              # the manager restarts live view after the download
            self.live_stop()
            time.sleep(0.2)
        self._pc_priority()
        self.call(Op.SetDevicePropValue, [Prop.FujiCaptureControl], pack_value(0x0004, 0x0200), timeout=5.0)
        self.t.transact(Op.InitiateCapture, [0, 0], None, 15.0)          # autofocus (refused in MF: fine)
        end = time.time() + 4.0
        while time.time() < end and self._u16(0xD209) == 1:
            time.sleep(0.1)
        self.call(Op.SetDevicePropValue, [Prop.FujiCaptureControl], pack_value(0x0004, 0x0304), timeout=5.0)
        end = time.time() + 6.0                   # busy while the previous file is still being written: retry
        while True:
            r = self.t.transact(Op.InitiateCapture, [0, 0], None, 20.0)
            if r.code == OK:
                return
            if r.code != DEVICE_BUSY or time.time() > end:
                raise PTPError(Op.InitiateCapture, r.code)
            time.sleep(0.3)

    def _buffer_storages(self) -> set[int]:
        """Storages of type Fixed RAM (3): the camera's internal tether buffer. Memory cards are Removable RAM (4)."""
        if self._buffers is None:
            found: set[int] = set()
            try:
                r = self.t.transact(Op.GetStorageIDs, [], None, 5.0)
                n = struct.unpack_from("<I", r.data)[0] if r.code == OK and len(r.data) >= 4 else 0
                for sid in struct.unpack_from(f"<{n}I", r.data, 4) if n else ():
                    ri = self.t.transact(Op.GetStorageInfo, [sid], None, 5.0)
                    if ri.code == OK and len(ri.data) >= 2 and struct.unpack_from("<H", ri.data)[0] == 3:
                        found.add(sid)
            except Exception as e:  # noqa: BLE001 - unknown: never delete
                logger.info("fuji: storages not read: %s", e)
            self._buffers = found
            logger.info("fuji: internal buffer storages %s", " ".join(f"0x{x:08X}" for x in sorted(found)) or "none")
        return self._buffers

    def download(self, ref):
        info = parse_object_info(self.call(Op.GetObjectInfo, [ref], timeout=10.0).data)
        name, data = super().download(ref)
        if data and info.storage in self._buffer_storages():
            # tethered files stay in the internal buffer until deleted, and a full buffer answers Device busy.
            # Only the internal buffer (Fixed RAM) is cleaned: objects on a memory card are NEVER deleted.
            r = self.t.transact(Op.DeleteObject, [ref, 0], None, 5.0)
            logger.info("fuji: buffer object 0x%08X %s deleted after download: 0x%04X", ref, name, r.code)
            self._known.discard(ref)
        return name, data

    def poll(self):
        new = [h for h in super().poll() if h != self.LIVE_HANDLE]
        if not new and time.time() - self._last_scan > 1.5:      # bodies that send no ObjectAdded event
            self._last_scan = time.time()
            new = self.scan()
        return new


DRIVERS = {"sony": Sony, "nikon": Nikon, "canon": Canon, "fuji": Fuji, "generic": Camera}


def make(brand: str, transport):
    return DRIVERS.get(brand, Camera)(transport)
