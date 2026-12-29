"""BagBridge 3 — Windows PTP transport over Windows Portable Devices (WPD), phase 7 (written by Claude, revised).

Uses the system MTP/PTP class driver (no driver replacement, unlike libusb/WinUSB) through the documented MTP
pass-through commands of WpdMtpExtensions.h (WPD_COMMAND_MTP_EXT_EXECUTE_COMMAND_WITHOUT_DATA_PHASE / _WITH_DATA_TO_READ /
_WITH_DATA_TO_WRITE, READ_DATA, WRITE_DATA, END_DATA_TRANSFER). COM access via `comtypes` (MIT). The command sequence
follows the MIT-licensed Sony-PMCA-RE project (pmca/usb/driver/windows/wpd.py, (c) ma1co), rewritten for this app.

Design notes
- COM threading: every WPD object lives on ONE dedicated thread initialised as a multithreaded apartment (MTA). The
  app calls the transport from HTTP threads and from the tether worker; STA objects used from other threads fail
  (RPC_E_WRONG_THREAD) and STA event sinks need a message pump. With MTA, WPD event callbacks arrive on RPC threads
  without a pump; the sink only puts events in a queue.
- WPD must know in advance whether an operation reads data: READ_OPS lists the operations used by camera.py that do.
- Large data (an 85 MB RAW) is read in chunks (READ_DATA called repeatedly on the same transfer context) and copied with
  ctypes.string_at; the buffers WPD allocates are freed with CoTaskMemFree.
- The class driver owns the PTP session and the transaction ids: OpenSession / CloseSession are answered locally.
- Diagnostics: set BBC_WPD_TRACE=1 to log every operation (code, params, sizes, response, duration) at INFO level.
NOT YET TESTED ON WINDOWS: verify on the user's PC (Z4) with `_dev/tests/wpd_probe.py`.
"""

from __future__ import annotations

import ctypes
import logging
import os
import queue
import re
import struct
import threading
import time

from bbc.engines.ptp.camera import brand_of
from bbc.engines.ptp.proto import OK, Ev, Event, Op, Response

logger = logging.getLogger("bbc.tether")
TRACE = os.environ.get("BBC_WPD_TRACE", "") not in ("", "0")

OPEN_SESSION, CLOSE_SESSION = 0x1002, 0x1003
READ_OPS = {Op.GetDeviceInfo, Op.GetStorageIDs, Op.GetStorageInfo, Op.GetObjectHandles, Op.GetObjectInfo, Op.GetObject, Op.GetDevicePropDesc,
            Op.GetDevicePropValue, Op.NikonCheckEvent, Op.NikonGetLiveViewImg, Op.CanonGetEvent, Op.CanonGetViewFinderData,
            Op.SonyGetAllDevicePropData}
# Sony reuses 0x9201/0x9202 (SDIO handshake, both with a data-in phase) where Nikon has Start/EndLiveView (no data):
# the read set depends on the brand.
SONY_READ_OPS = READ_OPS | {Op.SonySDIOConnect, Op.SonyGetSDIOGetExtDeviceInfo}

CHUNK = 4 * 1024 * 1024                     # bytes per READ_DATA / WRITE_DATA call
UNKNOWN_SIZES = (0xFFFFFFFF, 0xFFFFFFFFFFFFFFFF)

# ---- WPD constants (WpdMtpExtensions.h / PortableDevice.h)
COMMON = "{F0422A9C-5DC8-4440-B5BD-5DF28835658A}"           # WPD_CATEGORY_COMMON
P_CATEGORY, P_COMMAND_ID, P_HRESULT, P_DRIVER_ERROR = 1001, 1002, 1003, 1004
MTP = "{4D545058-1A2E-4106-A357-771E0819FC56}"              # WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS
CMD_NO_DATA, CMD_READ, CMD_WRITE, CMD_READ_DATA, CMD_WRITE_DATA, CMD_END = 12, 13, 14, 15, 16, 17
M_OPCODE, M_PARAMS, M_RESP_CODE, M_RESP_PARAMS = 1001, 1002, 1003, 1004
M_CONTEXT, M_TOTAL, M_TO_READ, M_READ, M_TO_WRITE, M_WRITTEN, M_DATA = 1006, 1007, 1008, 1009, 1010, 1011, 1012
EVENTS_PARAMS = "{4D545058-EF88-4E4D-95C3-4F327F728A96}"    # WPD_PROPERTY_MTP_EXT_EVENT_PARAMS (pid 1011)
EVENT_ID = "{15AB1953-F817-4FEF-A921-5676E838F6E0}"         # WPD_EVENT_PARAMETER_EVENT_ID (pid 3)
OBJECT_ID_KEY = ("{EF6B490D-5CD8-437A-AFFC-DA8B60EE4A3C}", 2)  # WPD_OBJECT_ID
OBJECT_ADDED = "{A726DA95-E207-4B02-8D44-BEF2E86CBFFC}"
DEVICE_REMOVED = "{E4CBCA1B-6918-48B9-85EE-02BE7C850AF9}"
VENDOR_EVENT_SUFFIX = "-5738-4FF2-8445-BE3126691059}"       # {0000xxxx-5738-...}: xxxx = PTP event code
VT_UI4 = 19
HR_NAMES = {0x8007001F: "the camera is not responding (device not functioning)",
            0x80070079: "timeout (semaphore timeout)", 0x800700AA: "the camera is busy",
            0x80070015: "the camera is not ready", 0x80070057: "invalid parameter",
            0x80070490: "element not found", 0x8007048F: "the camera was disconnected",
            0x80042009: "invalid transfer context", 0x80070005: "access denied (another program uses the camera?)",
            0x800700E7: "the camera is in use by another program"}


class PROPVARIANT(ctypes.Structure):
    """Enough of PROPVARIANT for VT_UI4 values (24 bytes on x64, like the real one)."""
    _fields_ = [("vt", ctypes.c_ushort), ("r1", ctypes.c_ushort), ("r2", ctypes.c_ushort), ("r3", ctypes.c_ushort),
                ("ulVal", ctypes.c_ulong), ("pad", ctypes.c_ulong), ("pad2", ctypes.c_ulonglong)]


def _hr(e) -> int:
    h = getattr(e, "hresult", None)
    if h is None and getattr(e, "args", None):
        h = e.args[0] if isinstance(e.args[0], int) else None
    return (h or 0) & 0xFFFFFFFF


def _hr_text(h: int) -> str:
    return f"0x{h:08X}" + (f" ({HR_NAMES[h]})" if h in HR_NAMES else "")


# ------------------------------------------------------------------ the COM thread
class _ComThread:
    """One MTA thread that owns every WPD object; call(fn) runs fn there and returns its result (or raises)."""

    def __init__(self):
        self.jobs: queue.Queue = queue.Queue()
        self.lib = None
        self.ready = threading.Event()
        self.init_error: BaseException | None = None
        self.thread = threading.Thread(target=self._loop, name="bbc-wpd-com", daemon=True)
        self.thread.start()
        self.ready.wait(30)
        if self.init_error:
            raise RuntimeError(f"WPD not available: {self.init_error}") from self.init_error

    def _loop(self):
        try:
            import sys
            sys.coinit_flags = 0                         # COINIT_MULTITHREADED for comtypes' own import-time init
            import comtypes
            comtypes.CoInitializeEx(comtypes.COINIT_MULTITHREADED)
            import comtypes.client as cc
            import importlib
            importlib.invalidate_caches()               # the wrappers below are generated on the first run
            cc.GetModule("PortableDeviceApi.dll")
            cc.GetModule("PortableDeviceTypes.dll")
            importlib.invalidate_caches()
            from comtypes.gen import PortableDeviceApiLib as api
            from comtypes.gen import PortableDeviceTypesLib as types
            self.lib = (comtypes, cc, api, types)
        except BaseException as e:  # noqa: BLE001
            self.init_error = e
            self.ready.set()
            return
        self.ready.set()
        while True:
            fn, box, done = self.jobs.get()
            try:
                box["value"] = fn()
            except BaseException as e:  # noqa: BLE001
                box["error"] = e
            done.set()

    def call(self, fn, timeout: float = 60.0):
        if threading.current_thread() is self.thread:
            return fn()
        box: dict = {}
        done = threading.Event()
        self.jobs.put((fn, box, done))
        if not done.wait(timeout):
            raise TimeoutError("WPD call timed out")
        if "error" in box:
            raise box["error"]
        return box.get("value")


_com_thread: _ComThread | None = None
_ct_lock = threading.Lock()


def _ct() -> _ComThread:
    global _com_thread
    with _ct_lock:
        if _com_thread is None:
            _com_thread = _ComThread()
        return _com_thread


def _key(fmtid: str, pid: int):
    """PROPERTYKEY pointer typed as the interfaces expect it (call on the COM thread)."""
    comtypes, _cc, api, _t = _ct().lib
    k = api._tagpropertykey()
    k.fmtid = comtypes.GUID(fmtid)
    k.pid = pid
    return ctypes.pointer(k)


def _vidpid(dev_id: str):
    m = re.search(r"vid_([0-9a-f]{4})&pid_([0-9a-f]{4})", dev_id, re.I)
    return (int(m.group(1), 16), int(m.group(2), 16)) if m else (0, 0)


def _dev_string(pdm, method: str, dev_id: str) -> str:
    try:
        size = ctypes.c_ulong(0)
        getattr(pdm, method)(dev_id, None, ctypes.pointer(size))
        if not size.value:
            return ""
        buf = ctypes.create_unicode_buffer(size.value + 1)
        getattr(pdm, method)(dev_id, buf, ctypes.pointer(size))
        return buf.value or ""
    except Exception:  # noqa: BLE001
        return ""


def _list_devices_raw() -> list[dict]:
    """Every WPD device (cameras, phones, players, card readers' MTP...). Runs on the COM thread."""
    _comtypes, cc, api, _t = _ct().lib
    pdm = cc.CreateObject(api.PortableDeviceManager)
    try:
        pdm.RefreshDeviceList()                      # otherwise a camera plugged in after start-up is not listed
    except Exception:  # noqa: BLE001
        pass
    n = ctypes.c_ulong(0)
    pdm.GetDevices(ctypes.POINTER(ctypes.c_wchar_p)(), ctypes.pointer(n))
    if not n.value:
        return []
    ids = (ctypes.c_wchar_p * n.value)()
    pdm.GetDevices(ids, ctypes.pointer(n))
    out = []
    for dev_id in list(ids)[: n.value]:
        if not dev_id:
            continue
        vid, pid = _vidpid(dev_id)
        out.append({"pnp": dev_id, "vid": vid, "pid": pid,
                    "name": _dev_string(pdm, "GetDeviceFriendlyName", dev_id) or _dev_string(pdm, "GetDeviceDescription", dev_id),
                    "manufacturer": _dev_string(pdm, "GetDeviceManufacturer", dev_id)})
    return out


def list_devices_raw() -> list[dict]:
    return _ct().call(_list_devices_raw, 20.0)


def list_cameras() -> list[dict]:
    out = []
    for d in list_devices_raw():
        name = d["name"] or "Camera"
        brand = brand_of(d["vid"], f"{d['manufacturer']} {name}")
        if brand == "generic" and "camera" not in name.lower():
            continue                              # phones, players: not cameras
        out.append({"id": f"wpd:{d['pnp']}", "name": name, "brand": brand, "transport": "wpd"})
    return out


# ------------------------------------------------------------------ transport
class WpdTransport:
    name = "wpd"

    def __init__(self, dev_id: str, brand: str = "generic"):
        self.read_ops = SONY_READ_OPS if brand == "sony" else READ_OPS
        self.ct = _ct()
        self.dev_id = dev_id
        self.q: queue.Queue = queue.Queue()
        self.removed = False
        self.broken = ""
        self.cookie = None
        self.sink = None
        self.lock = threading.Lock()
        self.ct.call(self._open, 30.0)

    # ---------------------------------------------------------------- COM-thread helpers
    def _open(self):
        comtypes, cc, api, types = self.ct.lib
        self.api, self.types, self.cc = api, types, cc
        self.pkey = api._tagpropertykey
        self.dev = cc.CreateObject(api.PortableDevice)
        client = cc.CreateObject(types.PortableDeviceValues)
        # client information is optional for the MTP driver; a name helps when reading the driver's logs
        try:
            client.SetStringValue(_key("{204D9F0C-2292-4080-9F42-40664E70F859}", 2), "BagBridge")   # CLIENT_NAME
        except Exception:  # noqa: BLE001
            pass
        try:
            self.dev.Open(self.dev_id, client)
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(f"Cannot open the camera: {_hr_text(_hr(e))}") from e
        try:
            self._advise()
        except Exception as e:  # noqa: BLE001 - events are optional (the drivers also poll)
            logger.info("WPD events not available: %s", e)

    def _k(self, fmtid: str, pid: int):
        return ctypes.cast(_key(fmtid, pid), ctypes.POINTER(self.pkey))

    def _values(self, cmd_pid: int, context: str | None = None):
        import comtypes
        v = self.cc.CreateObject(self.types.PortableDeviceValues)
        v.SetGuidValue(_key(COMMON, P_CATEGORY), comtypes.GUID(MTP))
        v.SetUnsignedIntegerValue(_key(COMMON, P_COMMAND_ID), cmd_pid)
        if context:
            v.SetStringValue(_key(MTP, M_CONTEXT), context)
        return v

    def _params(self, values):
        coll = self.cc.CreateObject(self.types.PortableDevicePropVariantCollection)
        for x in values:
            p = PROPVARIANT()
            p.vt = VT_UI4
            p.ulVal = int(x) & 0xFFFFFFFF
            coll.Add(ctypes.cast(ctypes.pointer(p), ctypes.POINTER(self.api.tag_inner_PROPVARIANT)))
        return coll

    def _read_collection(self, coll) -> list[int]:
        out = []
        n = ctypes.c_ulong(0)
        try:
            coll.GetCount(ctypes.pointer(n))
        except TypeError:
            n = ctypes.c_ulong(int(coll.GetCount()))
        for i in range(n.value):
            p = PROPVARIANT()
            coll.GetAt(i, ctypes.cast(ctypes.pointer(p), ctypes.POINTER(self.api.tag_inner_PROPVARIANT)))
            out.append(int(p.ulVal))
        return out

    def _send(self, v, what: str):
        try:
            r = self.dev.SendCommand(0, v)
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(f"WPD {what}: {_hr_text(_hr(e))}") from e
        hr = r.GetErrorValue(self._k(COMMON, P_HRESULT)) & 0xFFFFFFFF
        if hr != 0:
            raise RuntimeError(f"WPD {what}: {_hr_text(hr)}")
        return r

    def _uint(self, r, fmtid: str, pid: int) -> int:
        """Read an unsigned value stored as VT_UI4 or VT_UI8 (drivers differ)."""
        try:
            return int(r.GetUnsignedIntegerValue(self._k(fmtid, pid)))
        except Exception:  # noqa: BLE001
            return int(r.GetUnsignedLargeIntegerValue(self._k(fmtid, pid)))

    def _response(self, r, data: bytes = b"") -> Response:
        code = self._uint(r, MTP, M_RESP_CODE)
        params: list[int] = []
        try:
            params = self._read_collection(r.GetIPortableDevicePropVariantCollectionValue(self._k(MTP, M_RESP_PARAMS)))
        except Exception:  # noqa: BLE001 - no response parameters
            pass
        return Response(code, params, data)

    def _start(self, cmd: int, op: int, params):
        v = self._values(cmd)
        v.SetUnsignedIntegerValue(_key(MTP, M_OPCODE), int(op))
        v.SetIPortableDevicePropVariantCollectionValue(_key(MTP, M_PARAMS), self._params(params))
        return v

    def _buffer(self, r) -> bytes:
        ptr, n = r.GetBufferValue(self._k(MTP, M_DATA))
        try:
            return ctypes.string_at(ptr, int(n)) if n else b""
        finally:
            try:
                ctypes.windll.ole32.CoTaskMemFree(ptr)
            except Exception:  # noqa: BLE001
                pass

    def _do_read(self, op: int, params) -> Response:
        r = self._send(self._start(CMD_READ, op, params), f"op 0x{op:04X} start")
        ctx = r.GetStringValue(self._k(MTP, M_CONTEXT))
        try:
            total = self._uint(r, MTP, M_TOTAL)
        except Exception:  # noqa: BLE001
            total = 0xFFFFFFFF
        known = total not in UNKNOWN_SIZES
        parts: list[bytes] = []
        got = 0
        try:
            while not known or got < total:
                want = min(CHUNK, total - got) if known else CHUNK
                rd = self._values(CMD_READ_DATA, ctx)
                rd.SetUnsignedLargeIntegerValue(_key(MTP, M_TO_READ), want)
                rd.SetBufferValue(_key(MTP, M_DATA), (ctypes.c_ubyte * want)(), want)
                part = self._buffer(self._send(rd, f"op 0x{op:04X} read"))
                if not part:
                    break
                parts.append(part)
                got += len(part)
                if not known and len(part) < want:
                    break
        finally:
            end = self._send(self._values(CMD_END, ctx), f"op 0x{op:04X} end")
        return self._response(end, b"".join(parts))

    def _do_write(self, op: int, params, data: bytes) -> Response:
        v = self._start(CMD_WRITE, op, params)
        v.SetUnsignedLargeIntegerValue(_key(MTP, M_TOTAL), len(data))
        ctx = self._send(v, f"op 0x{op:04X} start").GetStringValue(self._k(MTP, M_CONTEXT))
        try:
            for i in range(0, len(data), CHUNK):
                part = data[i:i + CHUNK]
                w = self._values(CMD_WRITE_DATA, ctx)
                w.SetUnsignedLargeIntegerValue(_key(MTP, M_TO_WRITE), len(part))
                w.SetBufferValue(_key(MTP, M_DATA), (ctypes.c_ubyte * len(part)).from_buffer_copy(part), len(part))
                self._send(w, f"op 0x{op:04X} write")
        finally:
            end = self._send(self._values(CMD_END, ctx), f"op 0x{op:04X} end")
        return self._response(end)

    def _do(self, op: int, params, data) -> Response:
        if data:
            return self._do_write(op, params, data)
        if op in self.read_ops:
            return self._do_read(op, params)
        return self._response(self._send(self._start(CMD_NO_DATA, op, params), f"op 0x{op:04X}"))

    # ---------------------------------------------------------------- transport API
    def transact(self, op, params=(), data=None, timeout=10.0) -> Response:
        op = int(op)
        ps = [int(p) & 0xFFFFFFFF for p in params or []]
        if op in (OPEN_SESSION, CLOSE_SESSION):
            return Response(OK, [])                     # the class driver owns the session
        if self.removed:
            raise RuntimeError("Camera disconnected")
        if self.broken:
            raise RuntimeError(self.broken)
        with self.lock:
            t0 = time.perf_counter()
            try:
                # big downloads take longer than the PTP timeout of a single command: allow ~25 MB/s minimum
                r = self.ct.call(lambda: self._do(op, ps, data), max(float(timeout), 5.0) + 60.0)
            except TimeoutError:
                # the COM thread is stuck inside the driver: this session cannot be used any more
                self.broken = f"The camera stopped answering (op 0x{op:04X})"
                raise RuntimeError(self.broken) from None
            if TRACE:
                logger.info("WPD op 0x%04X %s data_out=%d -> 0x%04X %s data_in=%d %.0f ms", op, ps, len(data or b""),
                            r.code, r.params, len(r.data), (time.perf_counter() - t0) * 1000)
            return r

    def _advise(self):
        from comtypes import COMObject
        api, outer = self.api, self

        class Sink(COMObject):
            _com_interfaces_ = [api.IPortableDeviceEventCallback]

            def OnEvent(self, params):              # runs on an RPC thread (MTA): no COM calls on outer.dev here
                try:
                    gid = str(params.GetGuidValue(outer._k(EVENT_ID, 3))).upper()
                    if gid.endswith(VENDOR_EVENT_SUFFIX):
                        code = int(gid[1:9], 16) & 0xFFFF
                        ps: list[int] = []
                        try:
                            ps = outer._read_collection(
                                params.GetIPortableDevicePropVariantCollectionValue(outer._k(EVENTS_PARAMS, 1011)))
                        except Exception:  # noqa: BLE001
                            pass
                        outer.q.put(Event(code, ps))
                    elif gid == OBJECT_ADDED:
                        oid = str(params.GetStringValue(outer._k(*OBJECT_ID_KEY)))
                        if re.fullmatch(r"o[0-9A-Fa-f]+", oid):      # MTP driver ids: "o" + object handle (hex)
                            outer.q.put(Event(Ev.ObjectAdded, [int(oid[1:], 16)]))
                    elif gid == DEVICE_REMOVED:
                        outer.removed = True
                    if TRACE:
                        logger.info("WPD event %s", gid)
                except Exception as e:  # noqa: BLE001
                    logger.debug("WPD event not decoded: %s", e)
                return 0

        self.sink = Sink()
        cookie = self.dev.Advise(0, self.sink, None)
        self.cookie = cookie if isinstance(cookie, str) else str(cookie)

    def events(self) -> list[Event]:
        out = []
        while True:
            try:
                out.append(self.q.get_nowait())
            except queue.Empty:
                break
        if self.removed and not out:
            raise RuntimeError("Camera disconnected")
        return out

    def close(self):
        def _close():
            try:
                if self.cookie:
                    self.dev.Unadvise(self.cookie)
            except Exception:  # noqa: BLE001
                pass
            try:
                self.dev.Close()
            except Exception:  # noqa: BLE001
                pass
        try:
            self.ct.call(_close, 10.0)
        except Exception:  # noqa: BLE001
            pass


def open_camera(cam_id: str, brand: str = "generic") -> WpdTransport:
    return WpdTransport(cam_id.split(":", 1)[1], brand)


def unpack_handles(data: bytes) -> list[int]:
    """PTP array of UINT32 (GetObjectHandles / GetStorageIDs): helper for the probe script."""
    if len(data) < 4:
        return []
    n = struct.unpack_from("<I", data)[0]
    return list(struct.unpack_from(f"<{min(n, (len(data) - 4) // 4)}I", data, 4))
