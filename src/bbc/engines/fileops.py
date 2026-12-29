"""Safe file operations for the BagBridge library (validation by Qwen; companions, rename, transfer and trash
rewritten in review, see _dev/REVIEW_LOG.md). Nothing is deleted except through the system trash."""
from __future__ import annotations

import os
import sys
import shutil
import subprocess
import logging
from pathlib import Path

from bbc.engines.filetypes import RAW_EXTS, SIDECAR_EXTS, SERVICE_DIR
from bbc.engines import xmp

logger = logging.getLogger("bbc.fileops")

class OpError(Exception):
    """Short English error message."""
    pass

WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
                    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"}

def validate_name(name: str) -> str:
    name = name.strip()
    if not name or name in (".", ".."):
        raise OpError("Invalid name")
    if any(c in name for c in "/\\:*?\"<>|"):
        raise OpError("File name contains invalid characters.")
    if any(ord(c) < 32 or ord(c) == 127 for c in name):
        raise OpError("File name contains control characters.")
    if name.endswith(".") or name.endswith(" "):
        raise OpError("File name cannot end with a dot or space.")
    if len(name.encode("utf-8")) > 255:
        raise OpError("File name is too long (max 255 bytes).")
    
    stem = Path(name).stem.upper()
    ext = Path(name).suffix.upper()
    if stem in WINDOWS_RESERVED:
        raise OpError("File name is a reserved Windows device name.")
    if ext and stem in {r + str(i) for r in ("COM", "LPT") for i in range(1, 10)}:
        raise OpError("File name is a reserved Windows device name.")
        
    return name

def _service_subdirs(folder: Path) -> list[Path]:
    """Direct subfolders of the per-folder service dir (`BagBridge/`, matched case-insensitively)."""
    try:
        with os.scandir(folder) as it:
            svc = next((Path(e.path) for e in it if e.name.lower() == SERVICE_DIR.lower() and e.is_dir()), None)
        if svc is None:
            return []
        with os.scandir(svc) as it:
            return [Path(e.path) for e in it if e.is_dir()]
    except OSError:
        return []


def companions(path: Path) -> list[tuple[Path, str]]:
    if path.is_dir():
        return []
    d, n, s = path.parent, path.name, path.stem
    out: list[tuple[Path, str]] = []
    full = d / f"{n}.xmp"
    if full.is_file():
        out.append((full, "xmp-full"))
    short = d / f"{s}.xmp"
    if short.is_file() and short != path:
        follow = path.suffix.lower() in RAW_EXTS
        if not follow:
            follow = True
            try:
                with os.scandir(d) as it:
                    for e in it:
                        p = Path(e.name)
                        if e.name != n and p.stem.lower() == s.lower() and p.suffix.lower() not in SIDECAR_EXTS:
                            follow = False
                            break
            except OSError:
                follow = False
        if follow:
            out.append((short, "xmp"))
    for sub in _service_subdirs(d):
        try:
            with os.scandir(sub) as it:
                for e in it:
                    if e.is_file() and (e.name.startswith(n + ".") or e.name.startswith(n + "__")):
                        out.append((Path(e.path), "service:" + sub.name))
        except OSError:
            continue
    return out


def _companion_target(comp: Path, kind: str, src: Path, dst: Path) -> Path:
    """Where a companion of `src` goes when `src` becomes `dst` (same mapping for rename and transfer)."""
    if kind == "xmp-full":
        return dst.parent / f"{dst.name}.xmp"
    if kind == "xmp":
        return dst.parent / f"{dst.stem}.xmp"
    sub = kind.split(":", 1)[1]
    return dst.parent / SERVICE_DIR / sub / (dst.name + comp.name[len(src.name):])


def _same_file(a: Path, b: Path) -> bool:
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False


def rename_one(path: Path, new_name: str) -> Path:
    new_name = validate_name(new_name)
    target = path.parent / new_name
    if target == path:
        return path
    if target.exists() and not _same_file(path, target):
        raise OpError("A file with this name already exists")
    comps = companions(path)                      # before the main rename
    if target.exists():                           # case-only rename on a case-insensitive file system
        tmp = path.parent / f".bbc-tmp-{os.getpid()}-{path.name}"
        os.rename(path, tmp)
        os.rename(tmp, target)
    else:
        os.rename(path, target)
    for comp, kind in comps:
        ct = _companion_target(comp, kind, path, target)
        if ct.exists() and not _same_file(comp, ct):
            logger.warning("companion %s not renamed: %s exists", comp, ct)
            continue
        try:
            os.rename(comp, ct)
        except OSError as e:
            logger.warning("companion %s not renamed: %s", comp, e)
    xmp.invalidate(path)
    xmp.invalidate(target)
    return target


def make_dir(parent: Path, name: str) -> Path:
    name = validate_name(name)
    target = parent / name
    if target.exists():
        raise OpError("A file with this name already exists")
    target.mkdir()
    return target


def _move(src: Path, dst: Path, same_dev: bool) -> None:
    if same_dev:
        os.replace(src, dst)
        return
    if src.is_dir():
        shutil.copytree(src, dst, copy_function=shutil.copy2)
        shutil.rmtree(src)
    else:
        shutil.copy2(src, dst)
        if dst.stat().st_size != src.stat().st_size:
            raise OpError("Copy incomplete, source kept")
        os.remove(src)


def _copy(src: Path, dst: Path) -> None:
    if src.is_dir():
        shutil.copytree(src, dst, copy_function=shutil.copy2)
    else:
        shutil.copy2(src, dst)


def transfer(paths: list[Path], dest: Path, op: str, conflict: str) -> dict:
    if op not in ("copy", "move"):
        raise OpError("Invalid operation")
    if conflict not in ("skip", "rename", "overwrite"):
        raise OpError("Invalid conflict mode")
    if not dest.is_dir():
        raise OpError("Destination is not a folder")
    done: list[dict] = []
    skipped: list[str] = []
    errors: list[dict] = []
    seen: set[str] = set()
    dest_real = dest.resolve()
    dest_dev = dest.stat().st_dev
    for src in paths:
        key = os.path.normcase(str(src))
        if key in seen:
            continue
        seen.add(key)
        ps = str(src)
        try:
            if not src.exists():
                errors.append({"path": ps, "error": "Not found"})
                continue
            if src.is_dir():
                real = src.resolve()
                if dest_real == real or real in dest_real.parents:
                    errors.append({"path": ps, "error": "A folder cannot go inside itself"})
                    continue
            if op == "move" and src.parent.resolve() == dest_real:
                skipped.append(ps)
                continue
            target = dest / src.name
            overwrite = False
            if target.exists() or target.is_symlink():
                if conflict == "skip":
                    skipped.append(ps)
                    continue
                if conflict == "rename":
                    target = dest / unique_name(dest, src.name)
                else:
                    if src.is_dir() or target.is_dir():
                        errors.append({"path": ps, "error": "A folder cannot be overwritten"})
                        continue
                    res = trash([target])
                    if res["errors"]:
                        errors.append({"path": ps, "error": res["errors"][0]["error"]})
                        continue
                    overwrite = True
            comps = companions(src)
            same_dev = op == "move" and src.stat().st_dev == dest_dev
            if op == "copy":
                _copy(src, target)
            else:
                _move(src, target, same_dev)
            done.append({"src": ps, "dst": str(target)})
            for comp, kind in comps:
                ct = _companion_target(comp, kind, src, target)
                try:
                    if ct.exists():
                        if not overwrite:
                            logger.warning("companion %s skipped: %s exists", comp, ct)
                            continue
                        trash([ct])
                    ct.parent.mkdir(parents=True, exist_ok=True)
                    if op == "copy":
                        shutil.copy2(comp, ct)
                    else:
                        _move(comp, ct, comp.stat().st_dev == dest_dev)
                except (OSError, OpError) as e:
                    logger.warning("companion %s not transferred: %s", comp, e)
            xmp.invalidate(src)
            xmp.invalidate(target)
        except (OSError, OpError, shutil.Error) as e:
            errors.append({"path": ps, "error": str(e)})
    return {"done": done, "skipped": skipped, "errors": errors}


def trash(paths: list[Path]) -> dict:
    done: list[str] = []
    errors: list[dict] = []
    for p in paths:
        ps = str(p)
        try:
            items = [p] + [c for c, _k in companions(p)]
            for i, item in enumerate(items):
                try:
                    if sys.platform == "darwin":
                        _trash_macos(item)
                    elif sys.platform == "win32":
                        _trash_windows(item)
                    else:
                        subprocess.run(["gio", "trash", str(item)], check=True, timeout=30,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                except Exception:  # noqa: BLE001
                    if i == 0:
                        raise
                    logger.warning("companion %s not trashed", item)
            xmp.invalidate(p)
            done.append(ps)
        except Exception as e:  # noqa: BLE001 - one failure never stops the batch
            errors.append({"path": ps, "error": str(e) or "Could not move to the trash"})
    return {"done": done, "errors": errors}


_objc = None


def _objc_lib():
    global _objc
    if _objc is None:
        import ctypes
        lib = ctypes.cdll.LoadLibrary("/usr/lib/libobjc.A.dylib")
        ctypes.cdll.LoadLibrary("/System/Library/Frameworks/Foundation.framework/Foundation")
        lib.objc_getClass.restype = ctypes.c_void_p
        lib.objc_getClass.argtypes = [ctypes.c_char_p]
        lib.sel_registerName.restype = ctypes.c_void_p
        lib.sel_registerName.argtypes = [ctypes.c_char_p]
        _objc = lib
    return _objc


def _trash_macos(path: Path) -> None:
    """[[NSFileManager defaultManager] trashItemAtURL:resultingItemURL:error:] through the ObjC runtime."""
    import ctypes
    lib = _objc_lib()
    send = ctypes.cast(lib.objc_msgSend, ctypes.c_void_p).value
    vp = ctypes.c_void_p
    msg0 = ctypes.CFUNCTYPE(vp, vp, vp)(send)
    msg_str = ctypes.CFUNCTYPE(vp, vp, vp, ctypes.c_char_p)(send)
    msg_obj = ctypes.CFUNCTYPE(vp, vp, vp, vp)(send)
    msg_trash = ctypes.CFUNCTYPE(ctypes.c_bool, vp, vp, vp, vp, ctypes.POINTER(vp))(send)
    sel = lib.sel_registerName
    pool = msg0(msg0(lib.objc_getClass(b"NSAutoreleasePool"), sel(b"alloc")), sel(b"init"))
    try:
        ns_path = msg_str(lib.objc_getClass(b"NSString"), sel(b"stringWithUTF8String:"), os.fsencode(str(path)))
        url = msg_obj(lib.objc_getClass(b"NSURL"), sel(b"fileURLWithPath:"), ns_path)
        fm = msg0(lib.objc_getClass(b"NSFileManager"), sel(b"defaultManager"))
        err = vp()
        if not msg_trash(fm, sel(b"trashItemAtURL:resultingItemURL:error:"), url, None, ctypes.byref(err)):
            text = "Could not move to the trash"
            if err.value:
                desc = msg0(err.value, sel(b"localizedDescription"))
                cstr = ctypes.CFUNCTYPE(ctypes.c_char_p, vp, vp)(send)(desc, sel(b"UTF8String"))
                if cstr:
                    text = cstr.decode("utf-8", "replace")
            raise OpError(text)
    finally:
        msg0(pool, sel(b"drain"))


def _trash_windows(path: Path) -> None:
    import ctypes
    from ctypes import wintypes

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR),
                    ("pTo", wintypes.LPCWSTR), ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", wintypes.LPCWSTR)]

    flags = 0x40 | 0x10 | 0x4 | 0x400           # ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI
    op = SHFILEOPSTRUCTW(None, 3, str(path.resolve()) + "\0", None, flags, False, None, None)
    res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if res != 0 or op.fAnyOperationsAborted:
        raise OpError("Could not move to the trash")


def unique_name(folder: Path, name: str) -> str:
    base, ext = Path(name).stem, Path(name).suffix
    i = 2
    while (folder / f"{base} ({i}){ext}").exists():
        i += 1
    return f"{base} ({i}){ext}"
