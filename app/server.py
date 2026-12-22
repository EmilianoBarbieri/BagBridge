#!/usr/bin/env python3
"""
BagBridge — Server Locale HTTP + REST API + Streaming Range Video/Audio + Cache NAS.
"""

from __future__ import annotations

import base64
import datetime as dt
import json
import mimetypes
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from ai_engine import MODELS_DIR, get_ai_status, run_native_ai_mask
from batch_rename import (
    DEFAULT_RENAME_PRESETS,
    build_batch_rename_plan,
    execute_two_phase_rename,
)
from develop_engine import (
    DEFAULT_EXPORT_RECIPES,
    DEFAULT_PREVIEW_SIZE,
    DEFAULT_RAW_ENGINE,
    PREVIEW_QUEUE,
    copy_develop_sidecar,
    create_virtual_copy,
    default_develop_settings,
    delete_develop_proxies,
    delete_virtual_copy,
    develop_masks_dir,
    develop_proxy_path,
    develop_settings_dir,
    develop_sidecar_path,
    develop_thumb_path,
    get_develop_edited_thumb_jpeg,
    get_develop_source_jpeg,
    get_raw_engine,
    get_raw_engine_info,
    list_developed_filenames_in_folder,
    list_developed_map_in_folder,
    list_virtual_copies_in_folder,
    make_virtual_path,
    normalize_preview_size,
    normalize_raw_engine,
    read_develop_settings,
    read_layer_mask_png,
    read_virtual_copy_metadata,
    rename_develop_sidecar,
    reset_develop_settings,
    resolve_develop_sidecar_path,
    resolve_session_masks_dir,
    save_develop_thumb,
    save_developed_export,
    save_layer_mask_png,
    set_raw_engine,
    split_virtual_path,
    write_develop_settings,
    write_virtual_copy_metadata,
)
from explorer_extension import (
    get_explorer_extension_status,
    install_explorer_extension,
    uninstall_explorer_extension,
)
from lens_profiles import list_lens_profiles, match_lens_from_exif
from media_engine import (
    classify_path,
    get_folder_preview_mosaic,
    get_gpu_info,
    get_system_icon_png,
    get_thumbnail_jpeg,
    is_hidden_entry,
)
from metadata_engine import (
    LABEL_DEFS,
    invalidate_metadata_cache,
    read_camera_picture_style,
    read_exif_summary,
    read_folder_exif_index,
    read_item_metadata,
    read_item_metadata_cached,
    sidecar_xmp_path,
    write_item_metadata,
)

from pro_formats import discover_external_editors, open_file_in_external_editor
from tether_engine import TETHER

APP_VERSION = "2.26.0"
_META_POOL = ThreadPoolExecutor(max_workers=8, thread_name_prefix="bb_meta")
APP_DIR = Path(__file__).resolve().parent
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    UI_DIR = Path(sys._MEIPASS) / "ui"  # type: ignore[attr-defined]
else:
    UI_DIR = APP_DIR / "ui"


def resolve_data_dirs() -> tuple[Path, Path]:
    sys_name = platform.system()
    if getattr(sys, "frozen", False) or os.environ.get("APP_BUNDLE_MODE") == "1":
        if sys_name == "Windows":
            base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "BagBridge"
            return base.resolve(), (base / "cache").resolve()
        if sys_name == "Darwin":
            cfg = (Path.home() / "Library" / "Application Support" / "BagBridge").resolve()
            cache = (Path.home() / "Library" / "Caches" / "BagBridge").resolve()
            return cfg, cache
        base = (Path.home() / ".config" / "BagBridge").resolve()
        return base, (Path.home() / ".cache" / "BagBridge").resolve()

    cfg = (APP_DIR.parent / "config").resolve()
    if sys_name == "Windows":
        cache = (Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "BagBridge" / "cache").resolve()
    elif sys_name == "Darwin":
        cache = (Path.home() / "Library" / "Caches" / "BagBridge").resolve()
    else:
        cache = (Path(tempfile.gettempdir()) / "BagBridge_cache").resolve()
    return cfg, cache


class BagBridgeState:
    def __init__(self) -> None:
        self.config_dir, self.cache_dir = resolve_data_dirs()
        self.config_dir.mkdir(parents=True, exist_ok=True)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.prefs_file = self.config_dir / "preferences.json"
        self.lock = threading.Lock()
        self.prefs: dict[str, Any] = self._load_prefs()
        self.last_rename_batch: list[dict[str, str]] = []
        self.last_client_ping: float = 0.0
        self.client_closing: bool = False

    def _load_prefs(self) -> dict[str, Any]:
        default = {
            "favorites": [],
            "recentPaths": [],
            "lastPath": "",
            "showHidden": False,
            "embedMetadata": False,
            "syncOsLabels": True,
            "thumbSize": 200,
            "renamePresets": [],
            "exportRecipes": list(DEFAULT_EXPORT_RECIPES),
            "previewSize": DEFAULT_PREVIEW_SIZE,
            "previewDefaultVer": 2,
            "rawEngine": DEFAULT_RAW_ENGINE,
            "workspaces": [],
            "startupWorkspace": None,
        }
        if self.prefs_file.is_file():
            try:
                loaded = json.loads(self.prefs_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    default.update(loaded)
                    # Migrazione automatica v2.19.0: porta il default predefinito da 2560px a Full Resolution (100%)
                    if int(loaded.get("previewDefaultVer", 1) or 1) < 2:
                        default["previewSize"] = DEFAULT_PREVIEW_SIZE
                        default["previewDefaultVer"] = 2
            except Exception:
                pass
        default["rawEngine"] = set_raw_engine(default.get("rawEngine", DEFAULT_RAW_ENGINE))
        return default

    def save_prefs(self) -> None:
        tmp = self.prefs_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.prefs, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.prefs_file)

    def add_recent(self, path_str: str) -> None:
        with self.lock:
            rec = [p for p in self.prefs.get("recentPaths", []) if p.lower() != path_str.lower()]
            rec.insert(0, path_str)
            self.prefs["recentPaths"] = rec[:12]
            self.prefs["lastPath"] = path_str
            self.save_prefs()


# ==============================================================================
# DISCOVERY DRIVES, VOLUMI MACOS & PERCORSI DI RETE (SMB / UNC)
# ==============================================================================

def list_system_roots(favorites: list[dict[str, str]]) -> dict[str, Any]:
    sys_name = platform.system()
    home = Path.home()
    quick: list[dict[str, str]] = []
    drives: list[dict[str, Any]] = []

    std_folders = [
        ("Desktop", home / "Desktop", "desktop"),
        ("Pictures", home / "Pictures", "pictures"),
        ("Movies" if sys_name == "Darwin" else "Videos", home / "Movies" if sys_name == "Darwin" else home / "Videos", "video"),
        ("Documents", home / "Documents", "documents"),
        ("Downloads", home / "Downloads", "downloads"),
        ("Home" if sys_name == "Darwin" else "User", home, "home"),
    ]
    for label, p, icon_key in std_folders:
        if p.exists() and p.is_dir():
            quick.append({"name": label, "path": str(p), "type": "quick", "icon": icon_key})

    if sys_name == "Windows":
        try:
            import ctypes

            bitmask = ctypes.windll.kernel32.GetLogicalDrives()
            GetDriveTypeW = ctypes.windll.kernel32.GetDriveTypeW
            GetVolumeInformationW = ctypes.windll.kernel32.GetVolumeInformationW
            for i in range(26):
                if not (bitmask & (1 << i)):
                    continue
                letter = chr(65 + i)
                root_str = f"{letter}:\\"
                dtype = GetDriveTypeW(root_str)
                # 2=Removable, 3=Fixed, 4=Network, 5=CDROM
                kind = {2: "removable", 3: "disk", 4: "network", 5: "optical"}.get(dtype, "disk")
                vol_buf = ctypes.create_unicode_buffer(261)
                vol_name = ""
                if GetVolumeInformationW(root_str, vol_buf, 261, None, None, None, None, 0):
                    vol_name = vol_buf.value.strip()
                label = f"{vol_name} ({letter}:)" if vol_name else f"Unità ({letter}:)"
                drives.append({"name": label, "path": root_str, "type": kind})
        except Exception:
            for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ":
                p = Path(f"{letter}:\\")
                if p.exists():
                    drives.append({"name": f"Unità ({letter}:)", "path": str(p), "type": "disk"})
    elif sys_name == "Darwin":
        # 1. Volumi reali montati in /Volumes (escludendo snapshot/mount interni di macOS)
        _mac_ignore_vols = {
            "com.apple.TimeMachine.localsnapshots",
            "Preboot",
            "VM",
            "Recovery",
            "Update",
        }
        vol_root = Path("/Volumes")
        mac_vols: list[dict[str, Any]] = []
        if vol_root.is_dir():
            for v in sorted(vol_root.iterdir(), key=lambda x: x.name.lower()):
                if v.name.startswith(".") or v.name in _mac_ignore_vols:
                    continue
                try:
                    if not v.is_dir():
                        continue
                except OSError:
                    continue
                is_boot = v.is_symlink() and os.path.realpath(str(v)) == "/"
                vol_type = "disk" if is_boot else "removable"
                mac_vols.append({
                    "name": v.name,
                    "path": str(v),
                    "type": vol_type,
                    "_boot": is_boot,
                })
        # Ordina: disco di avvio (Macintosh HD) per primo, poi volumi esterni/collegati in ordine alfabetico
        mac_vols.sort(key=lambda item: (0 if item.pop("_boot", False) else 1, item["name"].lower()))
        drives.extend(mac_vols)

        # 2. Volumi CloudStorage macOS attivi (Google Drive, Dropbox, OneDrive, escludendo vecchi archivi datati)
        cs_root = home / "Library" / "CloudStorage"
        if cs_root.is_dir():
            cs_dirs = [
                c for c in sorted(cs_root.iterdir(), key=lambda x: x.name.lower())
                if not c.name.startswith(".") and not re.search(r"\(\d{2}-\d{2}-\d{2}\b", c.name)
            ]
            gdrive_count = sum(1 for c in cs_dirs if c.name.startswith("GoogleDrive-"))
            for cs in cs_dirs:
                try:
                    if not cs.is_dir():
                        continue
                except OSError:
                    continue
                target_cs = cs
                label_cs = cs.name
                if cs.name.startswith("GoogleDrive-"):
                    for sub_name in ("Il mio Drive", "My Drive"):
                        cand = cs / sub_name
                        if cand.is_dir():
                            target_cs = cand
                            break
                    if gdrive_count > 1:
                        acct = cs.name[len("GoogleDrive-"):]
                        label_cs = f"Google Drive ({acct})"
                    else:
                        label_cs = "Google Drive"
                drives.append({"name": label_cs, "path": str(target_cs), "type": "network"})
    else:
        drives.append({"name": "Root /", "path": "/", "type": "disk"})
        for mp in (Path("/mnt"), Path("/media")):
            if mp.is_dir():
                for child in sorted(mp.iterdir()):
                    if child.is_dir():
                        drives.append({"name": child.name, "path": str(child), "type": "disk"})

    return {
        "quick": quick,
        "drives": drives,
        "favorites": favorites,
    }


def _normalize_input_path(raw: str) -> str:
    s = (raw or "").strip().strip('"').strip("'")
    if not s:
        return ""
    if s.startswith("smb://") and platform.system() == "Windows":
        # Converte smb://server/share/dir -> \\server\share\dir su Windows
        s = "\\\\" + s[6:].replace("/", "\\")
    return s


def build_breadcrumbs(folder: Path) -> list[dict[str, str]]:
    raw = str(folder)
    crumbs: list[dict[str, str]] = []
    # Gestione UNC Windows: \\SERVER\Share\sub1\sub2
    if raw.startswith("\\\\"):
        parts = [p for p in raw.lstrip("\\").split("\\") if p]
        if len(parts) >= 2:
            acc = f"\\\\{parts[0]}\\{parts[1]}"
            crumbs.append({"name": f"\\\\{parts[0]}\\{parts[1]}", "path": acc})
            for part in parts[2:]:
                acc = acc + "\\" + part
                crumbs.append({"name": part, "path": acc})
            return crumbs

    parts = list(folder.parts)
    acc_p = None
    is_mac = platform.system() == "Darwin"
    for part in parts:
        acc_p = Path(part) if acc_p is None else acc_p / part
        label = part.rstrip("\\/") or part
        if is_mac and str(acc_p) == "/Volumes":
            label = "This Mac"
        crumbs.append({"name": label, "path": str(acc_p)})
    return crumbs


def list_directory_items(folder: Path, show_hidden: bool = False) -> dict[str, Any]:
    raw_entries: list[tuple[str, Path, bool, os.stat_result]] = []
    is_mac_volumes = platform.system() == "Darwin" and str(folder) == "/Volumes"
    _mac_sys_vols = {"com.apple.TimeMachine.localsnapshots", "Preboot", "VM", "Recovery", "Update"}
    with os.scandir(folder) as it:
        for entry in it:
            name = entry.name
            if is_hidden_entry(name, show_hidden=show_hidden):
                continue
            if is_mac_volumes and not show_hidden and name in _mac_sys_vols:
                continue
            p = Path(entry.path)
            try:
                is_dir = entry.is_dir(follow_symlinks=True)
                st = entry.stat(follow_symlinks=True)
            except OSError:
                continue
            raw_entries.append((name, p, is_dir, st))

    # Legge PRIMA la sottocartella di sessione (`BagBridge/Settings/`) così spostando la cartella
    # su qualsiasi altro computer BagBridge riconosce e applica subito tutte le modifiche e le copie virtuali!
    dev_map, session_settings_dir = list_developed_map_in_folder(folder)
    vc_map = list_virtual_copies_in_folder(folder)

    def _build_item(rec: tuple[str, Path, bool, os.stat_result]) -> dict[str, Any]:
        name, p, is_dir, st = rec
        meta = read_item_metadata_cached(p, is_dir=is_dir, stat_obj=st)
        kind = "folder" if is_dir else classify_path(p)
        ext = "" if is_dir else p.suffix.lower().lstrip(".")
        dinfo = (None if is_dir else dev_map.get(name.lower())) or {}
        has_dev = bool(dinfo.get("hasDevelop"))
        return {
            "name": name,
            "path": str(p),
            "isDir": is_dir,
            "kind": kind,
            "ext": ext,
            "size": 0 if is_dir else st.st_size,
            "mtime": st.st_mtime,
            "mtimeNs": st.st_mtime_ns,
            "mtimeIso": dt.datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
            "rating": meta.get("rating", 0),
            "label": meta.get("label", ""),
            "tags": meta.get("tags", []),
            "notes": meta.get("notes", ""),
            "storage": meta.get("storage", "none"),
            "hasDevelop": has_dev,
            "devMtime": int(dinfo.get("devMtime", 0) or 0),
            "thumbFresh": bool(dinfo.get("thumbFresh")),
            "needsThumbRender": bool(dinfo.get("needsThumbRender")),
            "isVirtualCopy": False,
        }

    if len(raw_entries) > 24:
        base_items = list(_META_POOL.map(_build_item, raw_entries))
    else:
        base_items = [_build_item(r) for r in raw_entries]

    base_items.sort(key=lambda x: (0 if x["isDir"] else 1, x["name"].lower()))

    # Inserisce ogni Copia Virtuale subito dopo il proprio file Master
    items: list[dict[str, Any]] = []
    for it in base_items:
        items.append(it)
        if not it["isDir"]:
            vcs = vc_map.get(it["name"].lower()) or []
            for vc in vcs:
                vc_id = vc["vcId"]
                vc_lbl = vc["vcLabel"]
                items.append({
                    "name": f"{it['name']} ({vc_lbl})",
                    "masterName": it["name"],
                    "masterPath": it["path"],
                    "path": make_virtual_path(Path(it["path"]), vc_id),
                    "isDir": False,
                    "isVirtualCopy": True,
                    "vcId": vc_id,
                    "vcLabel": vc_lbl,
                    "kind": it["kind"],
                    "ext": it["ext"],
                    "size": it["size"],
                    "mtime": it["mtime"],
                    "mtimeNs": it["mtimeNs"],
                    "mtimeIso": it["mtimeIso"],
                    "rating": vc.get("rating", 0),
                    "label": vc.get("label", ""),
                    "tags": vc.get("tags", []),
                    "notes": vc.get("notes", ""),
                    "storage": "virtual_copy",
                    "hasDevelop": bool(vc.get("hasDevelop")),
                    "devMtime": int(vc.get("devMtime", 0) or 0),
                    "thumbFresh": bool(vc.get("thumbFresh")),
                    "needsThumbRender": bool(vc.get("needsThumbRender")),
                })

    parent_str = ""
    raw = str(folder)
    if raw.startswith("\\\\"):
        parts = [x for x in raw.lstrip("\\").split("\\") if x]
        if len(parts) > 2:
            parent_str = "\\\\" + "\\".join(parts[:-1])
    else:
        par = folder.parent
        if str(par) != str(folder):
            parent_str = str(par)

    return {
        "ok": True,
        "path": str(folder),
        "parent": parent_str,
        "breadcrumbs": build_breadcrumbs(folder),
        "items": items,
        "folderMeta": read_item_metadata_cached(folder, is_dir=True),
        "sessionAdjustmentsCount": len(dev_map),
        "sessionSettingsDir": session_settings_dir,
    }


def _folder_has_subfolders(folder: Path, show_hidden: bool = False) -> bool:
    try:
        with os.scandir(folder) as it:
            for entry in it:
                if is_hidden_entry(entry.name, show_hidden=show_hidden):
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        return True
                except OSError:
                    continue
    except OSError:
        return False
    return False


def list_subfolders_tree(folder: Path, show_hidden: bool = False) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    raw_str = str(folder)
    is_unc = raw_str.startswith("\\\\")
    try:
        entries = []
        with os.scandir(folder) as it:
            for entry in it:
                if is_hidden_entry(entry.name, show_hidden=show_hidden):
                    continue
                try:
                    if not entry.is_dir(follow_symlinks=False):
                        continue
                except OSError:
                    continue
                entries.append(entry)

        check_children = (not is_unc) and (len(entries) <= 80)
        for entry in entries:
            p = Path(entry.path)
            meta = read_item_metadata_cached(p, is_dir=True)
            has_kids = _folder_has_subfolders(p, show_hidden=show_hidden) if check_children else True
            out.append({
                "name": entry.name,
                "path": str(p),
                "label": meta.get("label", ""),
                "rating": meta.get("rating", 0),
                "hasChildren": has_kids,
            })
    except OSError:
        return []
    out.sort(key=lambda x: x["name"].lower())
    return out


# ==============================================================================
# DIALOGHI & AZIONI OS (WINDOWS / MACOS)
# ==============================================================================

WINDOWS_FOLDER_PICKER_PS = r"""
param([string]$Title = "Scegli una cartella", [string]$InitialDir = "")
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class BagBridgeFolderPicker {
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    internal class FileOpenDialog {}

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IFileOpenDialog {
        [PreserveSig] uint Show(IntPtr parent);
        void SetFileTypes();
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise();
        void Unadvise();
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int alignment);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid();
        void ClearClientData();
        void SetFilter([MarshalAs(UnmanagedType.Interface)] IntPtr pFilter);
        void GetResults([MarshalAs(UnmanagedType.Interface)] out IntPtr ppenum);
        void GetSelectedItems([MarshalAs(UnmanagedType.Interface)] out IntPtr ppsai);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellItem {
        void BindToHandler();
        void GetParent();
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes();
        void Compare();
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    internal static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem ppv);

    public static string Pick(string title, string initialDir) {
        var dlg = (IFileOpenDialog)(new FileOpenDialog());
        uint opts;
        dlg.GetOptions(out opts);
        dlg.SetOptions(opts | 0x20u | 0x40u);
        if (!string.IsNullOrEmpty(title)) dlg.SetTitle(title);
        if (!string.IsNullOrEmpty(initialDir)) {
            try {
                IShellItem item;
                SHCreateItemFromParsingName(initialDir, IntPtr.Zero, new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), out item);
                dlg.SetFolder(item);
            } catch {}
        }
        uint hr = dlg.Show(IntPtr.Zero);
        if (hr != 0) return "";
        IShellItem res;
        dlg.GetResult(out res);
        string path;
        res.GetDisplayName(0x80058000u, out path);
        return path ?? "";
    }
}
"@
try {
    Write-Output ([BagBridgeFolderPicker]::Pick($Title, $InitialDir))
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    $f = New-Object System.Windows.Forms.FolderBrowserDialog
    $f.Description = $Title
    if ($InitialDir -and (Test-Path $InitialDir)) { $f.SelectedPath = $InitialDir }
    if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }
}
"""


def native_pick_folder(title: str = "Scegli una cartella", initial_dir: str = "") -> str:
    sys_name = platform.system()
    if sys_name == "Darwin":
        init_clause = ""
        if initial_dir and Path(initial_dir).expanduser().exists():
            esc = str(Path(initial_dir).expanduser()).replace('"', '\\"')
            init_clause = f' default location (POSIX file "{esc}")'
        res = subprocess.run(
            ["osascript", "-e", f'POSIX path of (choose folder with prompt "{title}"{init_clause})'],
            capture_output=True,
            text=True,
            check=False,
        )
        return res.stdout.strip() if res.returncode == 0 else ""

    if sys_name == "Windows":
        ps_file = Path(tempfile.gettempdir()) / f"bagbridge_pick_{os.getpid()}_{uuid.uuid4().hex[:6]}.ps1"
        try:
            ps_file.write_text(WINDOWS_FOLDER_PICKER_PS, encoding="utf-8")
            init_val = initial_dir if initial_dir and Path(initial_dir).exists() else ""
            res = subprocess.run(
                [
                    "powershell.exe", "-NoProfile", "-STA", "-WindowStyle", "Hidden",
                    "-ExecutionPolicy", "Bypass", "-File", str(ps_file),
                    "-Title", title, "-InitialDir", init_val,
                ],
                capture_output=True, text=True, encoding="utf-8", errors="replace",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
            )
            return res.stdout.strip() if res.returncode == 0 else ""
        finally:
            try:
                ps_file.unlink(missing_ok=True)
            except OSError:
                pass
    return ""


def open_in_default_app(target: Path) -> bool:
    try:
        sys_name = platform.system()
        if sys_name == "Darwin":
            subprocess.Popen(["open", str(target)])
        elif sys_name == "Windows":
            os.startfile(str(target))  # type: ignore[attr-defined]
        else:
            subprocess.Popen(["xdg-open", str(target)])
        return True
    except Exception:
        return False


def reveal_in_file_manager(target: Path) -> bool:
    try:
        sys_name = platform.system()
        if sys_name == "Darwin":
            subprocess.Popen(["open", "-R", str(target)])
        elif sys_name == "Windows":
            subprocess.Popen(["explorer.exe", f"/select,{str(target)}"])
        else:
            subprocess.Popen(["xdg-open", str(target.parent)])
        return True
    except Exception:
        return False


def cache_stats(cache_dir: Path) -> dict[str, Any]:
    total = 0
    count = 0
    for root, _dirs, files in os.walk(cache_dir):
        for f in files:
            try:
                total += (Path(root) / f).stat().st_size
                count += 1
            except OSError:
                pass
    return {"files": count, "bytes": total}


# ==============================================================================
# HTTP HANDLER CON STREAMING BYTE-RANGE (VIDEO / AUDIO / PDF)
# ==============================================================================

def make_handler(state: BagBridgeState):
    class BagBridgeHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, payload: Any, status: int = 200) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _send_bytes(self, data: bytes, ctype: str, cache_max_age: int = 0, immutable: bool = False) -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            if cache_max_age > 0:
                cc = f"public, max-age={cache_max_age}" + (", immutable" if immutable else "")
                self.send_header("Cache-Control", cc)
            else:
                self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _stream_media_file(self, path: Path) -> None:
            if not path.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            size = path.stat().st_size
            ctype, _ = mimetypes.guess_type(str(path))
            ext = path.suffix.lower()
            override_types = {
                ".mp4": "video/mp4",
                ".m4v": "video/mp4",
                ".mov": "video/quicktime",
                ".webm": "video/webm",
                ".mkv": "video/x-matroska",
                ".mp3": "audio/mpeg",
                ".wav": "audio/wav",
                ".flac": "audio/flac",
                ".m4a": "audio/mp4",
                ".ogg": "audio/ogg",
                ".pdf": "application/pdf",
                ".svg": "image/svg+xml",
                ".webp": "image/webp",
                ".gif": "image/gif",
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
            }
            ctype = override_types.get(ext, ctype or "application/octet-stream")

            range_hdr = self.headers.get("Range")
            start = 0
            end = size - 1
            status = HTTPStatus.OK

            if range_hdr and size > 0:
                m = re.match(r"bytes=(\d*)-(\d*)", range_hdr.strip())
                if m:
                    if m.group(1):
                        start = int(m.group(1))
                    if m.group(2):
                        end = min(size - 1, int(m.group(2)))
                    if start > end or start >= size:
                        self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    status = HTTPStatus.PARTIAL_CONTENT

            length = max(0, (end - start) + 1) if size > 0 else 0
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

            if length == 0:
                return
            try:
                with path.open("rb") as fh:
                    fh.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = fh.read(min(256 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or "0")
            return json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}

        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/api/health":
                self._send_json({"ok": True, "version": APP_VERSION, "pid": os.getpid()})
                return

            if path == "/api/heartbeat":
                closing = (qs.get("closing") or ["0"])[0] in ("1", "true")
                state.last_client_ping = time.monotonic()
                state.client_closing = closing
                self._send_json({"ok": True})
                return

            if path.startswith("/api/") or path in ("/", "/index.html"):
                state.last_client_ping = time.monotonic()
                state.client_closing = False

            if path == "/api/info":
                self._send_json({
                    "appName": "BagBridge",
                    "version": APP_VERSION,
                    "platform": platform.system(),
                    "arch": platform.machine(),
                    "python": platform.python_version(),
                    "gpu": get_gpu_info(),
                    "labels": LABEL_DEFS,
                    "prefs": state.prefs,
                    "rawEngine": get_raw_engine_info(),
                    "cache": cache_stats(state.cache_dir),
                    "explorerExt": get_explorer_extension_status(),
                    "canUndoRename": len(state.last_rename_batch) > 0,
                    "renamePresets": DEFAULT_RENAME_PRESETS + list(state.prefs.get("renamePresets") or []),
                    "exportRecipes": list(state.prefs.get("exportRecipes") or DEFAULT_EXPORT_RECIPES),
                    "workspaces": list(state.prefs.get("workspaces") or []),
                    "startupWorkspace": state.prefs.get("startupWorkspace"),
                })
                return

            if path == "/api/workspaces/list":
                self._send_json({
                    "ok": True,
                    "workspaces": list(state.prefs.get("workspaces") or []),
                    "startupWorkspace": state.prefs.get("startupWorkspace"),
                })
                return

            if path == "/api/export-recipes":
                self._send_json({"ok": True, "recipes": list(state.prefs.get("exportRecipes") or DEFAULT_EXPORT_RECIPES)})
                return

            if path == "/api/batch-rename/presets":
                self._send_json({
                    "ok": True,
                    "presets": DEFAULT_RENAME_PRESETS + list(state.prefs.get("renamePresets") or []),
                })
                return

            if path == "/api/explorer-ext/status":
                self._send_json(get_explorer_extension_status())
                return

            if path == "/api/tether/cameras":
                self._send_json(TETHER.list_cameras())
                return

            if path == "/api/tether/status":
                self._send_json(TETHER.get_status())
                return

            if path == "/api/previews/status":
                st_p = PREVIEW_QUEUE.get_status()
                st_p["previewSize"] = normalize_preview_size(state.prefs.get("previewSize", DEFAULT_PREVIEW_SIZE))
                self._send_json(st_p)
                return

            if path == "/api/tether/liveview.jpg":
                jpg = TETHER.read_live_view_jpeg()
                if not jpg:
                    self.send_error(HTTPStatus.NO_CONTENT)
                    return
                self._send_bytes(jpg, "image/jpeg", cache_max_age=0)
                return

            if path == "/api/tether/liveview.mjpg":
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
                self.send_header("Pragma", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                last_bytes = None
                try:
                    while TETHER.is_live_view_on():
                        frame = TETHER.read_live_view_jpeg()
                        if frame and frame is not last_bytes:
                            last_bytes = frame
                            hdr = (
                                b"--frame\r\n"
                                b"Content-Type: image/jpeg\r\n"
                                + f"Content-Length: {len(frame)}\r\n\r\n".encode("ascii")
                            )
                            self.wfile.write(hdr)
                            self.wfile.write(frame)
                            self.wfile.write(b"\r\n")
                            self.wfile.flush()
                        time.sleep(0.042)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                return

            if path == "/api/sysicon":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                sz = int((qs.get("size") or ["128"])[0])
                sz = max(32, min(256, sz))
                target = Path(raw) if raw else None
                if not target or not target.exists():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                png = get_system_icon_png(target, size=sz)
                if png:
                    has_v = bool((qs.get("v") or [""])[0])
                    self._send_bytes(png, "image/png", cache_max_age=86400 if has_v else 60, immutable=has_v)
                else:
                    self.send_response(HTTPStatus.NO_CONTENT)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                return

            if path == "/api/roots":
                self._send_json(list_system_roots(state.prefs.get("favorites", [])))
                return

            if path == "/api/browse":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                show_hidden = (qs.get("hidden") or ["0"])[0] == "1"
                no_save_last = (qs.get("noSaveLast") or ["0"])[0] == "1"
                if not raw:
                    default_start = "/" if platform.system() == "Darwin" else ("C:\\" if Path("C:\\").is_dir() else str(Path.home()))
                    raw = default_start
                target = Path(raw)
                if not target.exists() or not target.is_dir():
                    self._send_json({"ok": False, "error": f"Cartella non trovata o disco esterno scollegato: {raw}", "missing": True}, status=404)
                    return
                try:
                    data = list_directory_items(target, show_hidden=show_hidden)
                    if not no_save_last:
                        state.add_recent(str(target))
                    # Genera automaticamente in background le anteprime alta qualità in BagBridge/Cache/Proxies/ per i RAW della cartella!
                    if str(target) not in ("/", "\\"):
                        pref_px = normalize_preview_size(state.prefs.get("previewSize", DEFAULT_PREVIEW_SIZE))
                        enq = PREVIEW_QUEUE.enqueue_folder_raws(target, target_size=pref_px)
                        data["previewsQueued"] = enq
                        data["previewSize"] = pref_px
                    self._send_json(data)
                except PermissionError:
                    self._send_json({"ok": False, "error": f"Permesso negato su: {raw}"}, status=403)
                except Exception as exc:
                    self._send_json({"ok": False, "error": str(exc)}, status=500)
                return

            if path == "/api/folder/exif-index":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                show_hidden = (qs.get("hidden") or ["0"])[0] == "1"
                target = Path(raw) if raw else None
                if not target or not target.is_dir():
                    self._send_json({"ok": False, "error": "Cartella non trovata"}, status=404)
                    return
                recs: list[tuple[Path, int, int, str]] = []
                try:
                    with os.scandir(target) as it:
                        for entry in it:
                            if is_hidden_entry(entry.name, show_hidden=show_hidden):
                                continue
                            try:
                                if entry.is_dir(follow_symlinks=True):
                                    continue
                                p = Path(entry.path)
                                kind = classify_path(p)
                                if kind not in ("image", "raw", "hdr"):
                                    continue
                                st = entry.stat(follow_symlinks=True)
                                m_iso = dt.datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
                                recs.append((p, st.st_mtime_ns, st.st_size, m_iso))
                            except OSError:
                                continue
                except OSError as exc:
                    self._send_json({"ok": False, "error": str(exc)}, status=500)
                    return
                exif_map = read_folder_exif_index(recs)
                self._send_json({"ok": True, "path": str(target), "count": len(exif_map), "exifByPath": exif_map})
                return

            if path == "/api/tree":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                show_hidden = (qs.get("hidden") or ["0"])[0] == "1"
                if not raw or not Path(raw).is_dir():
                    self._send_json({"folders": []})
                    return
                self._send_json({"folders": list_subfolders_tree(Path(raw), show_hidden=show_hidden)})
                return

            if path == "/api/metadata/details":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                target, vc_id = split_virtual_path(raw) if raw else (None, None)
                if not target or not target.exists():
                    self._send_json({"ok": False, "error": "Elemento non trovato"}, status=404)
                    return
                st = target.stat()
                meta = read_virtual_copy_metadata(target, vc_id) if vc_id else read_item_metadata(target)
                exif = read_exif_summary(target)
                self._send_json({
                    "ok": True,
                    "path": make_virtual_path(target, vc_id),
                    "masterPath": str(target),
                    "isVirtualCopy": bool(vc_id),
                    "vcId": vc_id or "",
                    "name": f"{target.name} ({meta.get('vcLabel', f'Copy {vc_id}')})" if vc_id else target.name,
                    "isDir": target.is_dir(),
                    "kind": classify_path(target),
                    "size": 0 if target.is_dir() else st.st_size,
                    "mtimeIso": dt.datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
                    "meta": meta,
                    "exif": exif,
                })
                return

            if path in ("/api/thumb", "/api/preview"):
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                max_size = int((qs.get("size") or ["360" if path == "/api/thumb" else "1800"])[0])
                max_size = max(96, min(2800, max_size))
                target, vc_id = split_virtual_path(raw) if raw else (None, None)
                if not target or not target.exists():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                if target.is_dir():
                    mosaic = get_folder_preview_mosaic(target, state.cache_dir, max_size=min(360, max_size))
                    if mosaic:
                        self._send_bytes(mosaic, "image/jpeg", cache_max_age=30)
                    else:
                        self.send_response(HTTPStatus.NO_CONTENT)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                    return
                if target.suffix.lower() == ".svg":
                    self._stream_media_file(target)
                    return
                raw_only = (qs.get("raw") or ["0"])[0] in ("1", "true")
                jpg = None if raw_only else get_develop_edited_thumb_jpeg(target, max_size=max_size, vc_id=vc_id)
                is_edited_thumb = jpg is not None
                if not jpg:
                    jpg = get_thumbnail_jpeg(target, max_size=max_size, cache_dir=state.cache_dir)
                if jpg:
                    has_mt = bool((qs.get("mt") or [""])[0])
                    has_dv = bool((qs.get("dv") or [""])[0])
                    if is_edited_thumb:
                        self._send_bytes(jpg, "image/jpeg", cache_max_age=86400 if has_dv else 0, immutable=has_dv)
                    else:
                        self._send_bytes(jpg, "image/jpeg", cache_max_age=86400 if (has_mt and not has_dv) else 60, immutable=(has_mt and not has_dv))
                else:
                    self.send_response(HTTPStatus.NO_CONTENT)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                return

            if path == "/api/develop/lens-profiles":
                self._send_json({"ok": True, "profiles": list_lens_profiles()})
                return

            if path == "/api/editors/list":
                custom = state.prefs.get("customEditors") or []
                self._send_json({"ok": True, "editors": discover_external_editors(custom)})
                return

            if path == "/api/ai/status":
                self._send_json(get_ai_status())
                return

            if path.startswith("/api/ai/model/"):
                fname = Path(path.split("/api/ai/model/", 1)[1]).name
                mpath = (MODELS_DIR / fname).resolve()
                try:
                    mpath.relative_to(MODELS_DIR.resolve())
                except ValueError:
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                if not mpath.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                # Streaming a blocchi (evita picchi RAM su modelli da 40–170 MB)
                fsize = mpath.stat().st_size
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(fsize))
                self.send_header("Cache-Control", "public, max-age=86400")
                self.end_headers()
                with mpath.open("rb") as fh:
                    while True:
                        chunk = fh.read(1024 * 1024)
                        if not chunk:
                            break
                        try:
                            self.wfile.write(chunk)
                        except (BrokenPipeError, ConnectionResetError):
                            break
                return

            if path == "/api/develop/settings":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                target, vc_id = split_virtual_path(raw) if raw else (None, None)
                if not target or not target.is_file():
                    self._send_json({"ok": False, "error": "Immagine non trovata"}, status=404)
                    return
                settings, has_dev = read_develop_settings(target, vc_id=vc_id)
                exif = read_exif_summary(target)
                lens_match = match_lens_from_exif(exif)
                cam_match = read_camera_picture_style(target, exif)
                vc_meta = read_virtual_copy_metadata(target, vc_id) if vc_id else None
                self._send_json({
                    "ok": True,
                    "path": make_virtual_path(target, vc_id),
                    "masterPath": str(target),
                    "isVirtualCopy": bool(vc_id),
                    "vcId": vc_id or "",
                    "vcLabel": (vc_meta or {}).get("vcLabel", ""),
                    "name": f"{target.name} ({vc_meta['vcLabel']})" if vc_meta else target.name,
                    "kind": classify_path(target),
                    "settings": settings,
                    "hasDevelop": has_dev,
                    "defaults": default_develop_settings(),
                    "exif": exif,
                    "lensMatch": lens_match,
                    "cameraProfileMatch": cam_match,
                })
                return

            if path == "/api/develop/source":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                req_size = int((qs.get("size") or ["0"])[0])
                if req_size > 0:
                    req_size = max(512, min(16384, req_size))
                target, _vc_id = split_virtual_path(raw) if raw else (None, None)
                if not target or not target.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                pref_px = normalize_preview_size(state.prefs.get("previewSize", DEFAULT_PREVIEW_SIZE))
                jpg = get_develop_source_jpeg(target, max_size=req_size, cache_dir=state.cache_dir, default_preview_size=pref_px)
                if jpg:
                    bust = bool((qs.get("r") or [""])[0] or (qs.get("t") or [""])[0])
                    self._send_bytes(jpg, "image/jpeg", cache_max_age=0 if bust else 120)
                else:
                    self.send_error(HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
                return

            if path == "/api/develop/mask":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                mfile = (qs.get("file") or [""])[0]
                target, _vc_id = split_virtual_path(raw) if raw else (None, None)
                if not target:
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                png = read_layer_mask_png(target, mfile)
                if png:
                    self._send_bytes(png, "image/png")
                else:
                    self.send_error(HTTPStatus.NOT_FOUND)
                return

            if path == "/api/media":
                raw = _normalize_input_path((qs.get("path") or [""])[0])
                target, _vc_id = split_virtual_path(raw) if raw else (None, None)
                if not target or not target.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                self._stream_media_file(target)
                return

            rel_ui = "index.html" if path in ("/", "") else path.lstrip("/")
            ui_file = (UI_DIR / rel_ui).resolve()
            try:
                ui_file.relative_to(UI_DIR.resolve())
            except ValueError:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            if not ui_file.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            ctype, _ = mimetypes.guess_type(str(ui_file))
            sfx = ui_file.suffix.lower()
            if sfx in (".js", ".mjs"):
                ctype = "application/javascript; charset=utf-8"
            elif sfx == ".wasm":
                ctype = "application/wasm"
            elif sfx == ".css":
                ctype = "text/css; charset=utf-8"
            elif sfx == ".html":
                ctype = "text/html; charset=utf-8"
            self._send_bytes(ui_file.read_bytes(), ctype or "application/octet-stream", cache_max_age=86400 if sfx in (".wasm", ".mjs") else 0)

        def do_POST(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/api/heartbeat":
                closing = (qs.get("closing") or ["0"])[0] in ("1", "true")
                state.last_client_ping = time.monotonic()
                state.client_closing = closing
                self._send_json({"ok": True})
                return

            state.last_client_ping = time.monotonic()
            state.client_closing = False
            try:
                body = self._read_json()
            except Exception as exc:
                self._send_json({"ok": False, "error": f"JSON non valido: {exc}"}, status=400)
                return

            try:
                if path == "/api/metadata/set":
                    paths_raw = body.get("paths") or []
                    if isinstance(paths_raw, str):
                        paths_raw = [paths_raw]
                    # Salva metadati SEMPRE e SOLO nei sidecar .xmp (mai scrittura sui file immagine originali!)
                    embed = False
                    sync_os = bool(state.prefs.get("syncOsLabels", True))
                    updated_map: dict[str, Any] = {}
                    errors: list[str] = []

                    for p_str in paths_raw:
                        norm_p = _normalize_input_path(p_str)
                        target, vc_id = split_virtual_path(norm_p)
                        if not target.exists():
                            errors.append(f"Non trovato: {p_str}")
                            continue
                        cur = read_virtual_copy_metadata(target, vc_id) if vc_id else read_item_metadata(target)
                        upd: dict[str, Any] = {}
                        if "rating" in body:
                            upd["rating"] = int(body["rating"])
                        if "label" in body:
                            upd["label"] = str(body["label"] or "")
                        if "notes" in body:
                            upd["notes"] = str(body["notes"] or "")
                        if "tags" in body:
                            upd["tags"] = body["tags"] or []
                        else:
                            tags_list = list(cur.get("tags") or [])
                            if body.get("addTags"):
                                lower_set = {x.lower() for x in tags_list}
                                for nt in body["addTags"]:
                                    nt_s = str(nt).strip()
                                    if nt_s and nt_s.lower() not in lower_set:
                                        tags_list.append(nt_s)
                                        lower_set.add(nt_s.lower())
                                upd["tags"] = tags_list
                            if body.get("removeTags"):
                                rem = {str(x).strip().lower() for x in body["removeTags"]}
                                tags_list = [x for x in tags_list if x.lower() not in rem]
                                upd["tags"] = tags_list
                        try:
                            if vc_id:
                                saved = write_virtual_copy_metadata(target, vc_id, upd)
                                updated_map[make_virtual_path(target, vc_id)] = saved
                            else:
                                saved = write_item_metadata(target, upd, embed_supported=embed, sync_os_labels=sync_os)
                                updated_map[str(target)] = saved
                        except Exception as exc:
                            errors.append(f"{target.name}: {exc}")

                    self._send_json({"ok": len(errors) == 0, "updated": updated_map, "errors": errors})
                    return

                if path == "/api/dialog/pick-folder":
                    folder = native_pick_folder(
                        title=body.get("title") or "Seleziona una cartella",
                        initial_dir=body.get("initialDir") or "",
                    )
                    self._send_json({"ok": True, "canceled": not bool(folder), "folder": folder})
                    return

                if path == "/api/favorites/add":
                    raw = _normalize_input_path(body.get("path") or "")
                    if not raw or not Path(raw).is_dir():
                        self._send_json({"ok": False, "error": f"Cartella o percorso di rete non valido: {raw}"}, status=400)
                        return
                    name = (body.get("name") or Path(raw).name or raw).strip()
                    with state.lock:
                        favs = [f for f in state.prefs.get("favorites", []) if f.get("path", "").lower() != raw.lower()]
                        favs.append({"name": name, "path": raw, "type": "network" if raw.startswith("\\\\") else "fav"})
                        state.prefs["favorites"] = favs
                        state.save_prefs()
                    self._send_json({"ok": True, "favorites": state.prefs["favorites"]})
                    return

                if path == "/api/favorites/remove":
                    raw = _normalize_input_path(body.get("path") or "")
                    with state.lock:
                        state.prefs["favorites"] = [
                            f for f in state.prefs.get("favorites", []) if f.get("path", "").lower() != raw.lower()
                        ]
                        state.save_prefs()
                    self._send_json({"ok": True, "favorites": state.prefs["favorites"]})
                    return

                if path == "/api/prefs/save":
                    with state.lock:
                        for key in ("showHidden", "syncOsLabels", "thumbSize"):
                            if key in body:
                                state.prefs[key] = body[key]
                        if "rawEngine" in body:
                            state.prefs["rawEngine"] = set_raw_engine(body["rawEngine"])
                        state.prefs["embedMetadata"] = False  # Sidecar-only: mai scrivere nei file originali
                        state.save_prefs()
                    self._send_json({"ok": True, "prefs": state.prefs, "rawEngine": get_raw_engine_info()})
                    return

                if path == "/api/explorer-ext/install":
                    self._send_json(install_explorer_extension())
                    return

                if path == "/api/explorer-ext/uninstall":
                    self._send_json(uninstall_explorer_extension())
                    return

                if path == "/api/open-default":
                    target, _vc = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    self._send_json({"ok": target.exists() and open_in_default_app(target)})
                    return

                if path == "/api/editors/pick":
                    picked_path = ""
                    sys_name = platform.system()
                    try:
                        if sys_name == "Darwin":
                            scpt = 'POSIX path of (choose file of type {"com.apple.application-bundle"} with prompt "Scegli programma di editing esterno" default location (POSIX file "/Applications"))'
                            res = subprocess.run(["/usr/bin/osascript", "-e", scpt], capture_output=True, text=True, timeout=120, check=False)
                            if res.returncode == 0 and res.stdout.strip():
                                picked_path = res.stdout.strip().rstrip("/")
                        elif sys_name == "Windows":
                            ps = (
                                "Add-Type -AssemblyName System.Windows.Forms; "
                                "$d = New-Object System.Windows.Forms.OpenFileDialog; "
                                "$d.Filter = 'Programmi (*.exe)|*.exe'; "
                                "$d.Title = 'Scegli programma di editing esterno'; "
                                "if ($d.ShowDialog() -eq 'OK') { [Console]::WriteLine($d.FileName) }"
                            )
                            res = subprocess.run(
                                ["powershell.exe", "-NoProfile", "-STA", "-Command", ps],
                                capture_output=True, text=True, timeout=120,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
                            )
                            if res.returncode == 0 and res.stdout.strip():
                                picked_path = res.stdout.strip().splitlines()[-1].strip()
                    except Exception:
                        picked_path = ""

                    if not picked_path or not Path(picked_path).exists():
                        self._send_json({"ok": False, "canceled": True})
                        return
                    ed_name = Path(picked_path).stem
                    with state.lock:
                        cur = list(state.prefs.get("customEditors") or [])
                        if not any(str(x.get("path", "")).lower() == picked_path.lower() for x in cur):
                            cur.append({"name": ed_name, "path": picked_path})
                            state.prefs["customEditors"] = cur
                            state.save_prefs()
                    self._send_json({
                        "ok": True,
                        "picked": {"name": ed_name, "path": picked_path},
                        "editors": discover_external_editors(state.prefs.get("customEditors") or []),
                    })
                    return

                if path == "/api/editors/open":
                    target, _vc = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    ed_path = str(body.get("editorPath") or "").strip()
                    ok_open, err_msg = open_file_in_external_editor(target, ed_path)
                    self._send_json({"ok": ok_open, "error": err_msg}, status=200 if ok_open else 400)
                    return

                if path == "/api/reveal":
                    target, _vc = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    self._send_json({"ok": target.exists() and reveal_in_file_manager(target)})
                    return

                if path == "/api/virtual-copy/create":
                    raw_list = body.get("paths")
                    if isinstance(raw_list, str):
                        raw_list = [raw_list]
                    if not isinstance(raw_list, list) or not raw_list:
                        single = _normalize_input_path(body.get("path") or "")
                        raw_list = [single] if single else []
                    clone_edits = bool(body.get("cloneEdits", True))
                    custom_label = str(body.get("label") or "").strip()
                    created = []
                    errors = []
                    for p_str in raw_list:
                        norm_p = _normalize_input_path(str(p_str))
                        real_p, src_vc = split_virtual_path(norm_p)
                        if not real_p.is_file():
                            errors.append(f"File non trovato: {p_str}")
                            continue
                        init_meta = read_virtual_copy_metadata(real_p, src_vc) if src_vc else read_item_metadata(real_p)
                        res = create_virtual_copy(norm_p, clone_edits=clone_edits, label=custom_label, initial_meta=init_meta)
                        if res.get("ok"):
                            created.append(res)
                        else:
                            errors.append(res.get("error") or str(p_str))
                    self._send_json({"ok": len(created) > 0, "created": created, "errors": errors})
                    return

                if path == "/api/virtual-copy/delete":
                    raw_list = body.get("paths")
                    if isinstance(raw_list, str):
                        raw_list = [raw_list]
                    if not isinstance(raw_list, list) or not raw_list:
                        single = _normalize_input_path(body.get("path") or "")
                        raw_list = [single] if single else []
                    deleted = []
                    errors = []
                    for p_str in raw_list:
                        res = delete_virtual_copy(_normalize_input_path(str(p_str)))
                        if res.get("ok"):
                            deleted.append(res["deleted"])
                        else:
                            errors.append(res.get("error") or str(p_str))
                    self._send_json({"ok": len(deleted) > 0, "deleted": deleted, "errors": errors})
                    return

                if path == "/api/virtual-copy/rename":
                    norm_p = _normalize_input_path(body.get("path") or "")
                    real_p, vc_id = split_virtual_path(norm_p)
                    new_lbl = str(body.get("label") or "").strip()
                    if not vc_id or not real_p.is_file() or not new_lbl:
                        self._send_json({"ok": False, "error": "Parametri copia virtuale non validi"}, status=400)
                        return
                    saved = write_virtual_copy_metadata(real_p, vc_id, {"vcLabel": new_lbl})
                    self._send_json({"ok": True, "path": norm_p, "vcLabel": saved.get("vcLabel", new_lbl)})
                    return

                if path == "/api/rename":
                    src = Path(_normalize_input_path(body.get("path") or ""))
                    new_name = str(body.get("newName") or "").strip()
                    if not src.exists() or not new_name or "/" in new_name or "\\" in new_name:
                        self._send_json({"ok": False, "error": "Nome non valido"}, status=400)
                        return
                    dst = src.parent / new_name
                    if dst.exists():
                        self._send_json({"ok": False, "error": "Esiste già un elemento con questo nome"}, status=409)
                        return
                    old_sc = sidecar_xmp_path(src) if src.is_file() else None
                    src.rename(dst)
                    if old_sc and old_sc.is_file() and old_sc != src:
                        try:
                            old_sc.rename(sidecar_xmp_path(dst))
                        except OSError:
                            pass
                    invalidate_metadata_cache(src)
                    invalidate_metadata_cache(dst)
                    rename_develop_sidecar(src, dst)
                    self._send_json({"ok": True, "newPath": str(dst)})
                    return

                if path == "/api/develop/save":
                    target, vc_id = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    if not target.is_file():
                        self._send_json({"ok": False, "error": "File non trovato"}, status=404)
                        return
                    res = write_develop_settings(target, body.get("settings") or {}, vc_id=vc_id)
                    self._send_json(res)
                    return

                if path == "/api/develop/thumb":
                    target, vc_id = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    if not target.is_file():
                        self._send_json({"ok": False, "error": "File non trovato"}, status=404)
                        return
                    b64 = str(body.get("jpegBase64") or "")
                    if "," in b64:
                        b64 = b64.split(",", 1)[1]
                    try:
                        raw_jpg = base64.b64decode(b64)
                    except Exception:
                        self._send_json({"ok": False, "error": "JPEG base64 non valido"}, status=400)
                        return
                    self._send_json(save_develop_thumb(target, raw_jpg, vc_id=vc_id))
                    return

                if path == "/api/develop/reset":
                    raw_list = body.get("paths")
                    if isinstance(raw_list, list) and raw_list:
                        reset_ok = []
                        for p_str in raw_list:
                            t, vid = split_virtual_path(_normalize_input_path(str(p_str)))
                            if t.is_file():
                                reset_develop_settings(t, vc_id=vid)
                                reset_ok.append(make_virtual_path(t, vid))
                        self._send_json({"ok": True, "reset": reset_ok, "hasDevelop": False})
                        return
                    target, vc_id = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    if not target.is_file():
                        self._send_json({"ok": False, "error": "File non trovato"}, status=404)
                        return
                    self._send_json(reset_develop_settings(target, vc_id=vc_id))
                    return

                if path == "/api/develop/copy-sidecar":
                    target, t_vc = split_virtual_path(_normalize_input_path(body.get("targetPath") or ""))
                    if not target.is_file():
                        self._send_json({"ok": False, "error": "File destinazione non trovato"}, status=404)
                        return
                    src_raw = _normalize_input_path(body.get("sourcePath") or "")
                    source, s_vc = split_virtual_path(src_raw) if src_raw else (None, None)
                    override = body.get("overrideSettings") if isinstance(body.get("overrideSettings"), dict) else None
                    res = copy_develop_sidecar(
                        target_path=target,
                        source_path=source,
                        include_crop=bool(body.get("includeCrop", False)),
                        include_layers=bool(body.get("includeLayers", True)),
                        override_settings=override,
                        target_vc_id=t_vc,
                        source_vc_id=s_vc,
                    )
                    self._send_json(res)
                    return

                if path == "/api/develop/apply-batch":
                    paths_raw = body.get("paths") or []
                    settings = body.get("settings") or {}
                    applied = []
                    errors = []
                    for p_str in paths_raw:
                        target, vid = split_virtual_path(_normalize_input_path(p_str))
                        if not target.is_file():
                            errors.append(f"Non trovato: {p_str}")
                            continue
                        try:
                            res = write_develop_settings(target, settings, vc_id=vid)
                            applied.append({"path": make_virtual_path(target, vid), "hasDevelop": res.get("hasDevelop", True)})
                        except Exception as exc:
                            errors.append(f"{target.name}: {exc}")
                    self._send_json({"ok": len(errors) == 0, "applied": applied, "errors": errors})
                    return

                if path == "/api/develop/mask/save":
                    target, vc_id = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    if not target.is_file():
                        self._send_json({"ok": False, "error": "File non trovato"}, status=404)
                        return
                    res = save_layer_mask_png(
                        target,
                        str(body.get("layerId") or "layer"),
                        str(body.get("maskDataUrl") or ""),
                        vc_id=vc_id,
                    )
                    self._send_json(res, status=200 if res.get("ok") else 400)
                    return

                if path == "/api/export-recipes/save":
                    recs = body.get("recipes")
                    if not isinstance(recs, list):
                        self._send_json({"ok": False, "error": "Lista formule non valida"}, status=400)
                        return
                    with state.lock:
                        state.prefs["exportRecipes"] = recs
                        state.save_prefs()
                    self._send_json({"ok": True, "recipes": recs})
                    return

                if path == "/api/ai/mask":
                    target, _vc = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    mode = str(body.get("mode") or "subject")
                    engine = str(body.get("engine") or "birefnet")
                    nx = float(body.get("x") if body.get("x") is not None else 0.5)
                    ny = float(body.get("y") if body.get("y") is not None else 0.5)
                    box = body.get("box") if isinstance(body.get("box"), dict) else None
                    res = run_native_ai_mask(str(target), mode=mode, engine=engine, nx=nx, ny=ny, box=box, cache_dir=state.cache_dir)
                    self._send_json(res, status=200)
                    return

                if path == "/api/develop/export":
                    target, vc_id = split_virtual_path(_normalize_input_path(body.get("path") or ""))
                    if not target.is_file():
                        self._send_json({"ok": False, "error": "File sorgente non trovato"}, status=404)
                        return
                    res = save_developed_export(
                        source_path=target,
                        image_data_url=str(body.get("imageDataUrl") or ""),
                        fmt=str(body.get("format") or "jpg"),
                        quality=int(body.get("quality") or 92),
                        output_dir=_normalize_input_path(body.get("outputDir") or ""),
                        suffix=str(body.get("suffix") if "suffix" in body else ""),
                        subfolder=str(body.get("subfolder") or ""),
                        name_format=str(body.get("nameFormat") or ""),
                        recipe_name=str(body.get("recipeName") or ""),
                        icc_profile=str(body.get("iccProfile") or "srgb"),
                        dpi=int(body.get("dpi") or 300),
                        counter=int(body.get("counter") or 1),
                        bit_depth=int(body.get("bitDepth") or 8),
                        same_folder=bool(body.get("sameFolder", False)),
                        vc_id=vc_id,
                    )
                    open_ed = str(body.get("openWithEditor") or "").strip()
                    if res.get("ok") and open_ed:
                        ok_open, err_open = open_file_in_external_editor(Path(res["outputPath"]), open_ed)
                        res["openedExternal"] = ok_open
                        if not ok_open:
                            res["openError"] = err_open
                    self._send_json(res, status=200 if res.get("ok") else 400)
                    return

                if path == "/api/batch-rename/preview":
                    raw_paths = [_normalize_input_path(p) for p in (body.get("paths") or [])]
                    plan = build_batch_rename_plan(raw_paths, body.get("options") or body)
                    self._send_json(plan)
                    return

                if path == "/api/batch-rename/apply":
                    raw_paths = [_normalize_input_path(p) for p in (body.get("paths") or [])]
                    plan = build_batch_rename_plan(raw_paths, body.get("options") or body)
                    if not plan.get("canApply"):
                        self._send_json({
                            "ok": False,
                            "error": "Risolvi i conflitti o scegli un formato che modifichi almeno un nome.",
                            "plan": plan,
                        }, status=409)
                        return
                    pairs = [
                        (Path(it["oldPath"]), Path(it["newPath"]))
                        for it in plan["items"]
                        if not it["unchanged"] and not it["conflict"]
                    ]
                    applied, errors = execute_two_phase_rename(pairs)
                    if applied:
                        with state.lock:
                            state.last_rename_batch = applied
                    self._send_json({
                        "ok": len(errors) == 0,
                        "renamedCount": len(applied),
                        "applied": applied,
                        "errors": errors,
                        "canUndo": len(state.last_rename_batch) > 0,
                    })
                    return

                if path == "/api/batch-rename/undo":
                    with state.lock:
                        batch = list(state.last_rename_batch)
                    if not batch:
                        self._send_json({"ok": False, "error": "Nessuna rinomina batch da annullare."}, status=400)
                        return
                    reverse_pairs = [(Path(rec["newPath"]), Path(rec["oldPath"])) for rec in reversed(batch)]
                    reverted, errors = execute_two_phase_rename(reverse_pairs)
                    with state.lock:
                        state.last_rename_batch = []
                    self._send_json({
                        "ok": len(errors) == 0,
                        "revertedCount": len(reverted),
                        "errors": errors,
                        "canUndo": False,
                    })
                    return

                if path == "/api/batch-rename/presets/save":
                    preset = body.get("preset") or {}
                    pname = str(preset.get("name") or "").strip()
                    if not pname:
                        self._send_json({"ok": False, "error": "Inserisci un nome per il preset."}, status=400)
                        return
                    clean = {
                        "id": str(preset.get("id") or f"usr_{uuid.uuid4().hex[:8]}"),
                        "name": pname,
                        "builtin": False,
                        "method": str(preset.get("method") or "tokens"),
                        "format": str(preset.get("format") or "{name}"),
                        "jobName": str(preset.get("jobName") or ""),
                        "findText": str(preset.get("findText") or ""),
                        "replaceText": str(preset.get("replaceText") or ""),
                        "caseSensitive": bool(preset.get("caseSensitive", False)),
                        "useRegex": bool(preset.get("useRegex", False)),
                        "counterStart": int(preset.get("counterStart", 1) or 0),
                        "counterStep": max(1, int(preset.get("counterStep", 1) or 1)),
                        "counterDigits": max(1, min(6, int(preset.get("counterDigits", 4) or 4))),
                        "caseMode": str(preset.get("caseMode") or "keep"),
                        "spaceMode": str(preset.get("spaceMode") or "keep"),
                        "extCase": str(preset.get("extCase") or "keep"),
                        "sortOrder": str(preset.get("sortOrder") or "current"),
                    }
                    with state.lock:
                        cur = [p for p in (state.prefs.get("renamePresets") or []) if p.get("name", "").lower() != pname.lower()]
                        cur.append(clean)
                        state.prefs["renamePresets"] = cur
                        state.save_prefs()
                    self._send_json({
                        "ok": True,
                        "preset": clean,
                        "presets": DEFAULT_RENAME_PRESETS + list(state.prefs.get("renamePresets") or []),
                    })
                    return

                if path == "/api/batch-rename/presets/delete":
                    pid = str(body.get("id") or "").strip()
                    with state.lock:
                        state.prefs["renamePresets"] = [
                            p for p in (state.prefs.get("renamePresets") or []) if p.get("id") != pid
                        ]
                        state.save_prefs()
                    self._send_json({
                        "ok": True,
                        "presets": DEFAULT_RENAME_PRESETS + list(state.prefs.get("renamePresets") or []),
                    })
                    return

                if path == "/api/workspaces/save":
                    ws_in = body.get("workspace") or body
                    wname = str(ws_in.get("name") or "").strip()
                    layout = ws_in.get("layout")
                    if not wname or not isinstance(layout, dict):
                        self._send_json({"ok": False, "error": "Invalid workspace name or layout."}, status=400)
                        return
                    wid = str(ws_in.get("id") or f"ws_{uuid.uuid4().hex[:8]}").strip()
                    rec = {
                        "id": wid,
                        "name": wname,
                        "updatedAt": dt.datetime.now().isoformat(timespec="seconds"),
                        "layout": layout,
                    }
                    set_startup = bool(body.get("setStartup", False))
                    with state.lock:
                        cur = [
                            w for w in (state.prefs.get("workspaces") or [])
                            if w.get("id") != wid and str(w.get("name", "")).lower() != wname.lower()
                        ]
                        cur.append(rec)
                        state.prefs["workspaces"] = cur
                        if set_startup:
                            state.prefs["startupWorkspace"] = {"id": wid, "name": wname, "layout": layout}
                        state.save_prefs()
                    self._send_json({
                        "ok": True,
                        "workspace": rec,
                        "workspaces": list(state.prefs.get("workspaces") or []),
                        "startupWorkspace": state.prefs.get("startupWorkspace"),
                    })
                    return

                if path == "/api/workspaces/delete":
                    wid = str(body.get("id") or "").strip()
                    wname = str(body.get("name") or "").strip().lower()
                    with state.lock:
                        def _matches(w: dict) -> bool:
                            if wid and str(w.get("id") or "").strip() == wid:
                                return True
                            if wname and str(w.get("name") or "").strip().lower() == wname:
                                return True
                            return False
                        state.prefs["workspaces"] = [
                            w for w in (state.prefs.get("workspaces") or []) if not _matches(w)
                        ]
                        cur_st = state.prefs.get("startupWorkspace")
                        if isinstance(cur_st, dict) and _matches(cur_st):
                            state.prefs["startupWorkspace"] = None
                        state.save_prefs()
                    self._send_json({
                        "ok": True,
                        "workspaces": list(state.prefs.get("workspaces") or []),
                        "startupWorkspace": state.prefs.get("startupWorkspace"),
                    })
                    return

                if path == "/api/workspaces/set-startup":
                    startup = body.get("startupWorkspace")
                    with state.lock:
                        if startup is None:
                            state.prefs["startupWorkspace"] = None
                        elif isinstance(startup, dict) and isinstance(startup.get("layout"), dict):
                            state.prefs["startupWorkspace"] = {
                                "id": str(startup.get("id") or "__custom_startup__"),
                                "name": str(startup.get("name") or "Custom Startup"),
                                "updatedAt": dt.datetime.now().isoformat(timespec="seconds"),
                                "layout": startup["layout"],
                            }
                        else:
                            self._send_json({"ok": False, "error": "Invalid startup workspace payload."}, status=400)
                            return
                        state.save_prefs()
                    self._send_json({
                        "ok": True,
                        "startupWorkspace": state.prefs.get("startupWorkspace"),
                    })
                    return

                if path == "/api/mkdir":
                    parent = Path(_normalize_input_path(body.get("parent") or ""))
                    name = str(body.get("name") or "").strip()
                    if not parent.is_dir() or not name or "/" in name or "\\" in name:
                        self._send_json({"ok": False, "error": "Nome cartella non valido"}, status=400)
                        return
                    new_dir = parent / name
                    new_dir.mkdir(parents=False, exist_ok=False)
                    self._send_json({"ok": True, "path": str(new_dir)})
                    return

                if path == "/api/tether/prepare-folder":
                    raw_base = _normalize_input_path(body.get("baseDir") or "")
                    sub = str(body.get("subfolder") or "").strip()
                    if not raw_base:
                        self._send_json({"ok": False, "error": "Cartella base non specificata"}, status=400)
                        return
                    target = Path(raw_base)
                    if sub:
                        parts = [
                            p.strip() for p in re.split(r"[\\/]+", sub)
                            if p.strip() and p.strip() not in (".", "..")
                        ]
                        for part in parts:
                            clean = re.sub(r'[<>:"|?*\x00-\x1f]', "_", part).strip()
                            if clean:
                                target = target / clean
                    existed = target.is_dir()
                    try:
                        target.mkdir(parents=True, exist_ok=True)
                    except Exception as exc:
                        self._send_json({"ok": False, "error": f"Impossibile creare la cartella: {exc}"}, status=400)
                        return
                    self._send_json({"ok": True, "path": str(target), "created": not existed})
                    return

                if path == "/api/tether/connect":
                    idx = int(body.get("index") or 0)
                    dest = _normalize_input_path(body.get("destDir") or "")
                    prefix = str(body.get("namePrefix") or "").strip()
                    cnt = int(body.get("counter") or 1)
                    self._send_json(TETHER.connect(idx, dest_dir=dest, name_prefix=prefix, counter=cnt))
                    return

                if path == "/api/tether/disconnect":
                    self._send_json(TETHER.disconnect())
                    return

                if path == "/api/tether/config":
                    dest = _normalize_input_path(body.get("destDir") or "")
                    prefix = str(body.get("namePrefix") or "").strip()
                    cnt = int(body.get("counter") or 1)
                    self._send_json(TETHER.configure(dest_dir=dest, name_prefix=prefix, counter=cnt))
                    return

                if path == "/api/tether/liveview":
                    en = bool(body.get("enable"))
                    self._send_json(TETHER.set_live_view(en))
                    return

                if path == "/api/tether/step":
                    code = int(body.get("code") or 0)
                    delta = int(body.get("delta") or 0)
                    self._send_json(TETHER.step_prop(code, delta))
                    return

                if path == "/api/tether/set":
                    code = int(body.get("code") or 0)
                    val = int(body.get("value") or 0)
                    self._send_json(TETHER.set_prop(code, val))
                    return

                if path == "/api/tether/focus":
                    act = str(body.get("action") or "af")
                    delta = int(body.get("delta") or 0)
                    self._send_json(TETHER.focus(act, delta))
                    return

                if path == "/api/tether/capture":
                    dest = _normalize_input_path(body.get("destDir") or "")
                    prefix = str(body.get("namePrefix") or "").strip()
                    cnt = int(body.get("counter") or 1)
                    res = TETHER.capture(dest_dir=dest, name_prefix=prefix, counter=cnt)
                    if res.get("ok") and res.get("path"):
                        pref_px = normalize_preview_size(state.prefs.get("previewSize", DEFAULT_PREVIEW_SIZE))
                        PREVIEW_QUEUE.enqueue_files([Path(res["path"])], target_size=pref_px, force=False, high_priority=True)
                    self._send_json(res)
                    return

                if path == "/api/previews/regenerate":
                    req_sz = normalize_preview_size(body.get("size", state.prefs.get("previewSize", DEFAULT_PREVIEW_SIZE)))
                    force = bool(body.get("force", True))
                    if body.get("setDefault"):
                        with state.lock:
                            state.prefs["previewSize"] = req_sz
                            state.save_prefs()
                    raw_paths = body.get("paths") or []
                    folder_raw = _normalize_input_path(body.get("folder") or "")
                    targets: list[Path] = []
                    seen_t: set[str] = set()
                    for rp in raw_paths:
                        p, _vid = split_virtual_path(_normalize_input_path(str(rp)))
                        if p.is_file() and str(p) not in seen_t:
                            seen_t.add(str(p))
                            targets.append(p)
                    if not targets and folder_raw and Path(folder_raw).is_dir():
                        try:
                            for entry in os.scandir(folder_raw):
                                if entry.is_file():
                                    p = Path(entry.path)
                                    if classify_path(p) in ("raw", "image", "hdr"):
                                        targets.append(p)
                        except OSError:
                            pass
                    res = PREVIEW_QUEUE.enqueue_files(targets, target_size=req_sz, force=force, high_priority=True)
                    res["previewSize"] = normalize_preview_size(state.prefs.get("previewSize", DEFAULT_PREVIEW_SIZE))
                    self._send_json(res)
                    return

                if path == "/api/previews/delete":
                    raw_paths = body.get("paths") or []
                    targets = [split_virtual_path(_normalize_input_path(str(rp)))[0] for rp in raw_paths if rp]
                    self._send_json(delete_develop_proxies(targets))
                    return

                if path == "/api/files/transfer":
                    action = str(body.get("action") or "move").lower()
                    if action not in ("move", "copy"):
                        self._send_json({"ok": False, "error": "Azione non valida (move/copy)"}, status=400)
                        return
                    dest_dir = Path(_normalize_input_path(body.get("destDir") or ""))
                    raw_paths = body.get("paths") or []
                    if not dest_dir.is_dir():
                        self._send_json({"ok": False, "error": "Cartella di destinazione non valida"}, status=400)
                        return
                    if not isinstance(raw_paths, list) or not raw_paths:
                        self._send_json({"ok": False, "error": "Nessun file selezionato"}, status=400)
                        return

                    dest_res = dest_dir.resolve()
                    transferred: list[dict[str, str]] = []
                    skipped: list[str] = []
                    errors: list[str] = []

                    def _unique_dest(folder: Path, base_name: str, is_copy: bool, is_dir: bool) -> Path:
                        cand = folder / base_name
                        if not cand.exists():
                            return cand
                        stem = base_name if is_dir else Path(base_name).stem
                        suf = "" if is_dir else Path(base_name).suffix
                        if is_copy:
                            first = folder / f"{stem}_copia{suf}"
                            if not first.exists():
                                return first
                            for idx in range(2, 1000):
                                nxt = folder / f"{stem}_copia_{idx}{suf}"
                                if not nxt.exists():
                                    return nxt
                        for idx in range(1, 1000):
                            nxt = folder / f"{stem}_{idx}{suf}"
                            if not nxt.exists():
                                return nxt
                        return folder / f"{stem}_{uuid.uuid4().hex[:6]}{suf}"

                    def _transfer_sidecars(src_file: Path, dst_file: Path, is_move: bool) -> None:
                        # 1. Sidecar XMP (<stem>.xmp oppure <name>.xmp)
                        xmp_candidates = []
                        p1 = src_file.with_suffix(".xmp")
                        if p1 != src_file and p1.is_file():
                            xmp_candidates.append((p1, dst_file.with_suffix(".xmp")))
                        p2 = Path(str(src_file) + ".xmp")
                        if p2.is_file():
                            xmp_candidates.append((p2, Path(str(dst_file) + ".xmp")))
                        for sx, dx in xmp_candidates:
                            try:
                                if sx.resolve() != dx.resolve():
                                    if is_move:
                                        shutil.move(str(sx), str(dx))
                                    else:
                                        shutil.copy2(str(sx), str(dx))
                            except Exception:
                                pass

                        # 2. Sidecar Sviluppo BagBridge/Settings/<name>.bagdev.json + Maschere BagBridge/Masks/
                        src_dev = resolve_develop_sidecar_path(src_file) or develop_sidecar_path(src_file)
                        if src_dev.is_file():
                            try:
                                raw_dev = json.loads(src_dev.read_text(encoding="utf-8"))
                            except Exception:
                                raw_dev = None
                            dst_sdir = develop_settings_dir(dst_file.parent)
                            dst_sdir.mkdir(parents=True, exist_ok=True)
                            dst_dev = develop_sidecar_path(dst_file)
                            try:
                                if src_dev.resolve() != dst_dev.resolve():
                                    if is_move:
                                        shutil.move(str(src_dev), str(dst_dev))
                                    else:
                                        shutil.copy2(str(src_dev), str(dst_dev))
                            except Exception:
                                pass
                            if isinstance(raw_dev, dict):
                                settings_obj = raw_dev.get("settings") if isinstance(raw_dev.get("settings"), dict) else raw_dev
                                layers = settings_obj.get("layers") if isinstance(settings_obj, dict) else None
                                if isinstance(layers, list):
                                    src_mdir = resolve_session_masks_dir(src_file.parent) or develop_masks_dir(src_file.parent)
                                    dst_mdir = develop_masks_dir(dst_file.parent)
                                    for lyr in layers:
                                        mf = lyr.get("maskFile") if isinstance(lyr, dict) else ""
                                        if not mf:
                                            continue
                                        sm = src_mdir / Path(str(mf)).name
                                        if sm.is_file():
                                            dst_mdir.mkdir(parents=True, exist_ok=True)
                                            dm = dst_mdir / sm.name
                                            try:
                                                if sm.resolve() != dm.resolve():
                                                    if is_move:
                                                        shutil.move(str(sm), str(dm))
                                                    else:
                                                        shutil.copy2(str(sm), str(dm))
                                            except Exception:
                                                pass
                        # 3. Anteprima alta risoluzione BagBridge/Cache/Proxies/ + Miniatura sviluppata Cache/Thumbs/
                        src_px = develop_proxy_path(src_file)
                        if src_px.is_file():
                            dst_px = develop_proxy_path(dst_file)
                            try:
                                dst_px.parent.mkdir(parents=True, exist_ok=True)
                                if src_px.resolve() != dst_px.resolve():
                                    if is_move:
                                        shutil.move(str(src_px), str(dst_px))
                                    else:
                                        shutil.copy2(str(src_px), str(dst_px))
                            except Exception:
                                pass
                        src_th = develop_thumb_path(src_file)
                        if src_th.is_file():
                            dst_th = develop_thumb_path(dst_file)
                            try:
                                dst_th.parent.mkdir(parents=True, exist_ok=True)
                                if src_th.resolve() != dst_th.resolve():
                                    if is_move:
                                        shutil.move(str(src_th), str(dst_th))
                                    else:
                                        shutil.copy2(str(src_th), str(dst_th))
                            except Exception:
                                pass

                    for rp in raw_paths:
                        src, vid = split_virtual_path(_normalize_input_path(str(rp)))
                        if vid:
                            skipped.append(f"{src.name} (Copy {vid})")
                            continue
                        if not src.exists():
                            errors.append(f"{src.name}: non trovato")
                            continue
                        src_res = src.resolve()
                        is_dir = src.is_dir()
                        # Impedisci di spostare/copiare una cartella dentro sé stessa
                        if is_dir and (dest_res == src_res or str(dest_res).startswith(str(src_res) + os.sep)):
                            errors.append(f"{src.name}: impossibile spostare una cartella dentro sé stessa")
                            continue
                        if action == "move" and src.parent.resolve() == dest_res:
                            skipped.append(src.name)
                            continue
                        dst = _unique_dest(dest_dir, src.name, is_copy=(action == "copy"), is_dir=is_dir)
                        try:
                            if action == "move":
                                shutil.move(str(src), str(dst))
                            else:
                                if is_dir:
                                    shutil.copytree(str(src), str(dst))
                                else:
                                    shutil.copy2(str(src), str(dst))
                            if not is_dir:
                                _transfer_sidecars(src, dst, is_move=(action == "move"))
                            invalidate_metadata_cache(src)
                            invalidate_metadata_cache(dst)
                            transferred.append({"src": str(src), "dst": str(dst), "name": dst.name})
                        except Exception as exc:
                            errors.append(f"{src.name}: {exc}")

                    self._send_json({
                        "ok": len(transferred) > 0 or (len(skipped) > 0 and not errors),
                        "action": action,
                        "destDir": str(dest_dir),
                        "transferred": transferred,
                        "skipped": skipped,
                        "errors": errors,
                    })
                    return

                if path == "/api/cache/clear":
                    invalidate_metadata_cache(None)
                    for item in list(state.cache_dir.iterdir()):
                        try:
                            if item.is_dir():
                                shutil.rmtree(item, ignore_errors=True)
                            else:
                                item.unlink(missing_ok=True)
                        except OSError:
                            pass
                    self._send_json({"ok": True, "cache": cache_stats(state.cache_dir)})
                    return

                self.send_error(HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=500)

    return BagBridgeHandler


class BagBridgeHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def find_free_port(preferred: int = 8788) -> int:
    for port in (preferred, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    raise RuntimeError("Nessuna porta locale disponibile")


def start_server(preferred_port: int = 8788) -> tuple[ThreadingHTTPServer, BagBridgeState, int]:
    state = BagBridgeState()
    port = find_free_port(preferred_port)
    try:
        server = BagBridgeHTTPServer(("127.0.0.1", port), make_handler(state))
    except OSError:
        port = find_free_port(0)
        server = BagBridgeHTTPServer(("127.0.0.1", port), make_handler(state))
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.15}, daemon=True).start()
    # Verifica sincrona che il socket accetti davvero HTTP prima di restituire la URL
    import http.client
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        conn = None
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1.0)
            conn.request("GET", "/api/health")
            resp = conn.getresponse()
            resp.read()
            if resp.status == 200:
                break
        except Exception:
            time.sleep(0.04)
        finally:
            if conn:
                try:
                    conn.close()
                except Exception:
                    pass
    return server, state, port
