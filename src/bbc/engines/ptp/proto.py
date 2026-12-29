"""BagBridge 3 — PTP (ISO 15740) data structures and the vendor extensions used for tethering (phase 7, Claude).

Transport independent: a transport (transport_mac / transport_wpd / sim) carries one operation (code + up to 5
parameters + optional data phase) and returns (response code, response parameters, data in). Everything here only
packs and parses bytes (little endian). Vendor codes follow the public PTP extension documentation of each maker as
also implemented by open projects (libgphoto2 used as a reference, no code copied).
"""

from __future__ import annotations

import struct
from dataclasses import dataclass, field

# ------------------------------------------------------------------ codes
OK = 0x2001
DEVICE_BUSY = 0x2019
RESP_NAMES = {0x2001: "OK", 0x2002: "General error", 0x2003: "Session not open", 0x2005: "Operation not supported",
              0x2009: "Invalid object handle", 0x200A: "Device prop not supported", 0x2019: "Device busy",
              0x201D: "Invalid parameter", 0x201E: "Session already open", 0xA200: "Not in live view / not ready"}

class Op:
    GetDeviceInfo = 0x1001
    GetStorageIDs = 0x1004
    GetStorageInfo = 0x1005
    GetObjectHandles = 0x1007
    GetObjectInfo = 0x1008
    GetObject = 0x1009
    DeleteObject = 0x100B
    InitiateCapture = 0x100E
    GetDevicePropDesc = 0x1014
    GetDevicePropValue = 0x1015
    SetDevicePropValue = 0x1016
    InitiateOpenCapture = 0x101C
    TerminateOpenCapture = 0x1018
    # Nikon
    NikonCapture = 0x90C0              # InitiateCaptureRecInSdram (param 0xFFFFFFFF = no AF)
    NikonAfDrive = 0x90C1
    NikonCheckEvent = 0x90C7
    NikonDeviceReady = 0x90C8
    NikonStartLiveView = 0x9201
    NikonEndLiveView = 0x9202
    NikonGetLiveViewImg = 0x9203
    # Canon EOS
    CanonSetDevicePropValueEx = 0x9110
    CanonSetRemoteMode = 0x9114
    CanonSetEventMode = 0x9115
    CanonGetEvent = 0x9116
    CanonTransferComplete = 0x9117
    CanonRemoteReleaseOn = 0x9128
    CanonRemoteReleaseOff = 0x9129
    CanonGetViewFinderData = 0x9153
    # Sony
    SonySDIOConnect = 0x9201
    SonyGetSDIOGetExtDeviceInfo = 0x9202
    SonySetControlDeviceA = 0x9205
    SonySetControlDeviceB = 0x9207
    SonyGetAllDevicePropData = 0x9209

class Ev:
    ObjectAdded = 0x4002
    DevicePropChanged = 0x4006
    CaptureComplete = 0x400D
    NikonObjectAddedInSdram = 0xC101
    NikonCaptureCompleteRecInSdram = 0xC102
    CanonObjectAddedEx = 0xC181
    CanonObjectAddedEx64 = 0xC1A7
    CanonPropValueChanged = 0xC189
    CanonAvailListChanged = 0xC18A
    CanonRequestObjectTransfer = 0xC186
    CanonObjectContentChanged = 0xC18F
    SonyObjectAdded = 0xC201
    SonyPropChanged = 0xC203

class Prop:
    BatteryLevel = 0x5001
    WhiteBalance = 0x5005
    FNumber = 0x5007
    ExposureTime = 0x500D
    ExposureProgramMode = 0x500E
    ExposureIndex = 0x500F
    ExposureBiasCompensation = 0x5010
    NikonExposureTime = 0xD100
    CanonAperture = 0xD101
    CanonShutterSpeed = 0xD102
    CanonISOSpeed = 0xD103
    CanonExpCompensation = 0xD104
    CanonAutoExposureMode = 0xD105
    CanonWhiteBalance = 0xD109
    CanonBatteryPower = 0xD111
    CanonEVFOutputDevice = 0xD1B0
    SonyShutterSpeed = 0xD20D
    SonyObjectInMemory = 0xD215
    SonyISO = 0xD21E
    SonyBatteryLevel = 0xD218
    SonyShutterHalf = 0xD2C1        # S1 (half press): 2 = down, 1 = up
    SonyShutterFull = 0xD2C2        # S2 (full press)
    FujiPriorityMode = 0xD207       # 1 camera, 2 PC
    FujiCaptureControl = 0xD208
    FujiObjectCount = 0xD222

SONY_LIVE_HANDLE = 0xFFFFC002
SONY_SHOT_HANDLE = 0xFFFFC001

# data types (size in bytes; strings 0xFFFF)
_DT = {0x0001: "b", 0x0002: "B", 0x0003: "h", 0x0004: "H", 0x0005: "i", 0x0006: "I", 0x0007: "q", 0x0008: "Q"}


class PTPError(RuntimeError):
    def __init__(self, op: int, code: int, msg: str = ""):
        self.op, self.code = op, code
        super().__init__(msg or f"PTP 0x{op:04X}: {RESP_NAMES.get(code, f'0x{code:04X}')}")


@dataclass
class Response:
    code: int
    params: list = field(default_factory=list)
    data: bytes = b""


@dataclass
class Event:
    code: int
    params: list = field(default_factory=list)


# ------------------------------------------------------------------ reader
class Reader:
    def __init__(self, data: bytes, off: int = 0):
        self.b, self.o = data, off

    def left(self) -> int:
        return len(self.b) - self.o

    def u(self, fmt: str):
        n = struct.calcsize("<" + fmt)
        if self.o + n > len(self.b):
            raise ValueError("short PTP data")
        v = struct.unpack_from("<" + fmt, self.b, self.o)[0]
        self.o += n
        return v

    def string(self) -> str:
        n = self.u("B")
        if n == 0:
            return ""
        raw = self.b[self.o:self.o + 2 * n]
        self.o += 2 * n
        return raw.decode("utf-16-le", errors="replace").rstrip("\x00")

    def array(self, fmt: str) -> list:
        n = self.u("I")
        if n > 100000:
            raise ValueError("bad PTP array")
        return [self.u(fmt) for _ in range(n)]

    def value(self, dt: int):
        if dt == 0xFFFF:
            return self.string()
        if dt in _DT:
            return self.u(_DT[dt])
        if dt & 0x4000 and (dt & 0xBFFF) in _DT:          # arrays
            return self.array(_DT[dt & 0xBFFF])
        raise ValueError(f"PTP data type 0x{dt:04X}")


def pack_value(dt: int, v) -> bytes:
    if dt == 0xFFFF:
        s = str(v)
        if not s:
            return b"\x00"
        enc = (s + "\x00").encode("utf-16-le")
        return struct.pack("<B", len(enc) // 2) + enc
    return struct.pack("<" + _DT[dt], int(v))


def pack_string(s: str) -> bytes:
    return pack_value(0xFFFF, s)


# ------------------------------------------------------------------ datasets
@dataclass
class DeviceInfo:
    vendor_ext: int = 0
    ops: list = field(default_factory=list)
    events: list = field(default_factory=list)
    props: list = field(default_factory=list)
    manufacturer: str = ""
    model: str = ""
    version: str = ""
    serial: str = ""


def parse_device_info(data: bytes) -> DeviceInfo:
    r = Reader(data)
    d = DeviceInfo()
    r.u("H")                                   # standard version
    d.vendor_ext = r.u("I")
    r.u("H")                                   # vendor ext version
    r.string()                                 # vendor ext description
    r.u("H")                                   # functional mode
    d.ops = r.array("H")
    d.events = r.array("H")
    d.props = r.array("H")
    r.array("H")                               # capture formats
    r.array("H")                               # image formats
    d.manufacturer = r.string()
    d.model = r.string()
    d.version = r.string()
    try:
        d.serial = r.string()
    except ValueError:
        pass
    return d


@dataclass
class ObjectInfo:
    storage: int = 0
    format: int = 0
    size: int = 0
    filename: str = ""
    parent: int = 0


def parse_object_info(data: bytes) -> ObjectInfo:
    r = Reader(data)
    o = ObjectInfo()
    o.storage = r.u("I")
    o.format = r.u("H")
    r.u("H")                                   # protection
    o.size = r.u("I")
    r.u("H"); r.u("I"); r.u("I"); r.u("I")     # thumb format, size, w, h
    r.u("I"); r.u("I"); r.u("I")               # image w, h, depth
    o.parent = r.u("I")
    r.u("H"); r.u("I"); r.u("I")               # assoc type, desc, sequence
    o.filename = r.string()
    return o


@dataclass
class PropDesc:
    code: int
    dtype: int
    writable: bool
    default: object = None
    current: object = None
    form: int = 0                               # 0 none, 1 range, 2 enumeration
    choices: list = field(default_factory=list)
    rng: tuple = ()
    enabled: int = 1                            # Sony: 0 off, 1 enabled, 2 display only


def _read_form(r: Reader, p: PropDesc) -> None:
    p.form = r.u("B") if r.left() else 0
    if p.form == 1:
        p.rng = (r.value(p.dtype), r.value(p.dtype), r.value(p.dtype))
    elif p.form == 2:
        n = r.u("H")
        p.choices = [r.value(p.dtype) for _ in range(n)]


def parse_prop_desc(data: bytes) -> PropDesc:
    r = Reader(data)
    code, dt, gs = r.u("H"), r.u("H"), r.u("B")
    p = PropDesc(code, dt, gs == 1)
    p.default = r.value(dt)
    p.current = r.value(dt)
    _read_form(r, p)
    return p


def parse_sony_all_props(data: bytes) -> dict[int, PropDesc]:
    """Sony GetAllDevicePropData (0x9209): uint64 count, then descriptors with an extra 'enabled' byte."""
    r = Reader(data)
    out: dict[int, PropDesc] = {}
    n = min(r.u("Q"), 1024)
    for _ in range(n):
        try:
            code, dt, gs, en = r.u("H"), r.u("H"), r.u("B"), r.u("B")
            p = PropDesc(code, dt, gs == 1 and en == 1, enabled=en)
            p.default = r.value(dt)
            p.current = r.value(dt)
            _read_form(r, p)
        except ValueError:
            break
        out[code] = p
    return out


def parse_nikon_events(data: bytes) -> list[Event]:
    """Nikon CheckEvent (0x90C7): uint16 count, then (uint16 code, uint32 param)."""
    r = Reader(data)
    out = []
    try:
        for _ in range(r.u("H")):
            out.append(Event(r.u("H"), [r.u("I")]))
    except ValueError:
        pass
    return out


def parse_canon_events(data: bytes) -> list[dict]:
    """Canon EOS GetEvent (0x9116): records (uint32 size, uint32 type, payload) until a type 0 / size 8 record.
    Returns dicts: {"type", "handle"?, "filename"?, "prop"?, "value"?, "choices"?}."""
    out = []
    o = 0
    while o + 8 <= len(data):
        size, typ = struct.unpack_from("<II", data, o)
        if size < 8 or o + size > len(data) or typ == 0:
            break
        pl = data[o + 8:o + size]
        rec: dict = {"type": typ}
        try:
            if typ in (Ev.CanonObjectAddedEx, Ev.CanonRequestObjectTransfer) and len(pl) >= 4:
                rec["handle"] = struct.unpack_from("<I", pl, 0)[0]
                if typ == Ev.CanonObjectAddedEx and len(pl) >= 32:
                    rec["filename"] = pl[28:].split(b"\x00", 1)[0].decode("ascii", "replace")
            elif typ == Ev.CanonPropValueChanged and len(pl) >= 8:
                rec["prop"], rec["value"] = struct.unpack_from("<II", pl, 0)
            elif typ == Ev.CanonAvailListChanged and len(pl) >= 12:
                prop, _dt, n = struct.unpack_from("<III", pl, 0)
                n = min(n, (len(pl) - 12) // 4)
                rec["prop"] = prop
                rec["choices"] = list(struct.unpack_from(f"<{n}I", pl, 12))
        except struct.error:
            pass
        out.append(rec)
        o += size
    return out


def find_jpeg(data: bytes) -> bytes | None:
    """Live view buffers carry a vendor header before the JPEG: return the JPEG part."""
    s = data.find(b"\xff\xd8\xff", 0, 8192)
    if s < 0:
        return None
    e = data.rfind(b"\xff\xd9")
    return data[s:e + 2] if e > s else data[s:]


def canon_prop_blob(prop: int, value: int) -> bytes:
    """Data phase of Canon SetDevicePropValueEx: uint32 size (12), uint32 prop, uint32 value."""
    return struct.pack("<III", 12, prop, value)
