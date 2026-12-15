#!/usr/bin/env python3
"""
BagBridge — Integrazione Menu Contestuale Classico Esplora Risorse Windows 11/10 (HKCU, zero privilegi Admin).
Aggiunge il sottomenu a cascata «Etichetta BagBridge» (tramite ExtendedSubCommandsKey) su:
  - Tutti i file (*)
  - Tutte le cartelle (Directory)
  - Tutti i collegamenti (.lnk / lnkfile)
  - Sfondo cartella aperta (Directory\\Background)
con pallini colorati, multi-selezione (MultiSelectModel=Player) e sync bidirezionale con BagBridge e macOS Finder.
"""

from __future__ import annotations

import os
import platform
import shutil
import sys
from pathlib import Path
from typing import Any

from metadata_engine import LABEL_DEFS, ensure_windows_label_icons, get_windows_icons_dir

SHELL_KEY_NAME = "BagBridgeLabel"
MENU_KEY_ITEMS = "BagBridge.LabelMenu"
MENU_KEY_BG = "BagBridge.LabelMenuBg"

SHELL_TARGETS_ITEM = (
    r"Software\Classes\*\shell",
    r"Software\Classes\Directory\shell",
    r"Software\Classes\lnkfile\shell",
)
SHELL_TARGET_BG = r"Software\Classes\Directory\Background\shell"

ALL_SHELL_TARGETS = SHELL_TARGETS_ITEM + (SHELL_TARGET_BG,)


def _local_data_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "BagBridge"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _locate_helper_exe() -> Path | None:
    app_dir = Path(__file__).resolve().parent
    candidates = [
        app_dir.parent / "explorer_extension" / "BagLabelHelper.exe",
        app_dir / "BagLabelHelper.exe",
        _local_data_dir() / "BagLabelHelper.exe",
    ]
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        if hasattr(sys, "_MEIPASS"):
            candidates.insert(0, Path(sys._MEIPASS) / "BagLabelHelper.exe")  # type: ignore[attr-defined]
        candidates.insert(1, exe_dir / "explorer_extension" / "BagLabelHelper.exe")
        candidates.insert(2, exe_dir / "BagLabelHelper.exe")

    for c in candidates:
        if c.is_file():
            return c
    return None


def _deploy_helper_and_icons() -> tuple[str, Path, str]:
    icons_dir = ensure_windows_label_icons()
    data_dir = _local_data_dir()

    # Copia l'icona principale BagBridge.ico per il menu radice
    main_ico = data_dir / "BagBridge.ico"
    ico_sources = [
        Path(__file__).resolve().parent / "ui" / "favicon.ico",
        Path(__file__).resolve().parent.parent / "BagBridge.ico",
    ]
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        ico_sources.insert(0, Path(sys._MEIPASS) / "ui" / "favicon.ico")  # type: ignore[attr-defined]
    for src in ico_sources:
        if src.is_file():
            try:
                shutil.copy2(src, main_ico)
                break
            except OSError:
                pass

    # Copia BagLabelHelper.exe (~16 KB C# nativo, ~15ms di avvio) in %LOCALAPPDATA%\BagBridge\
    helper_src = _locate_helper_exe()
    helper_dst = data_dir / "BagLabelHelper.exe"
    if helper_src and helper_src.is_file():
        if helper_src.resolve() != helper_dst.resolve():
            try:
                shutil.copy2(helper_src, helper_dst)
            except OSError:
                helper_dst = helper_src
        return str(helper_dst), icons_dir, str(main_ico)

    # Fallback: usa direttamente BagBridge.exe --set-label
    if getattr(sys, "frozen", False):
        return str(Path(sys.executable).resolve()), icons_dir, str(main_ico)

    pyw = Path(sys.executable).with_name("pythonw.exe")
    py_bin = str(pyw if pyw.is_file() else Path(sys.executable))
    app_py = str((Path(__file__).resolve().parent / "app.py").resolve())
    return f'"{py_bin}" "{app_py}"', icons_dir, str(main_ico)


def _notify_shell_assoc_changed() -> None:
    if platform.system() != "Windows":
        return
    try:
        import ctypes

        # SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0x0000) -> forza Esplora Risorse ad aggiornare i menu
        ctypes.windll.shell32.SHChangeNotify(0x08000000, 0x0000, None, None)
    except Exception:
        pass


def get_explorer_extension_status() -> dict[str, Any]:
    if platform.system() != "Windows":
        return {
            "supported": False,
            "installed": False,
            "platform": platform.system(),
            "message": "Su macOS i Tag colore si sincronizzano già nativamente con il Finder.",
        }
    try:
        import winreg  # type: ignore

        installed = False
        has_lnk = False
        uses_extended = False
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\Directory\shell\{SHELL_KEY_NAME}") as k:
                installed = True
                try:
                    val, _ = winreg.QueryValueEx(k, "ExtendedSubCommandsKey")
                    uses_extended = bool(val)
                except FileNotFoundError:
                    uses_extended = False
        except FileNotFoundError:
            installed = False
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\lnkfile\shell\{SHELL_KEY_NAME}"):
                has_lnk = True
        except FileNotFoundError:
            has_lnk = False

        return {
            "supported": True,
            "installed": installed and has_lnk and uses_extended,
            "legacyInstalled": installed and not (has_lnk and uses_extended),
            "platform": "Windows",
            "iconsDir": str(get_windows_icons_dir()),
            "helperAvailable": _locate_helper_exe() is not None,
        }
    except Exception as exc:
        return {"supported": True, "installed": False, "error": str(exc)}


def _delete_reg_tree(winreg_mod: Any, root: Any, subkey: str) -> None:
    try:
        with winreg_mod.OpenKey(root, subkey, 0, winreg_mod.KEY_ALL_ACCESS) as key:
            while True:
                try:
                    child = winreg_mod.EnumKey(key, 0)
                    _delete_reg_tree(winreg_mod, root, f"{subkey}\\{child}")
                except OSError:
                    break
        winreg_mod.DeleteKey(root, subkey)
    except FileNotFoundError:
        pass


def _write_cascading_submenu(
    winreg_mod: Any,
    menu_class_name: str,
    icons_dir: Path,
    make_cmd_fn: Any,
    placeholder: str,
) -> None:
    base_reg = rf"Software\Classes\{menu_class_name}"
    _delete_reg_tree(winreg_mod, winreg_mod.HKEY_CURRENT_USER, base_reg)
    shell_sub = f"{base_reg}\\shell"

    for idx, ld in enumerate(LABEL_DEFS, start=1):
        item_key = f"{shell_sub}\\{idx:02d}_{ld['id']}"
        dot_ico = icons_dir / f"dot_{ld['id'].lower()}.ico"
        with winreg_mod.CreateKey(winreg_mod.HKEY_CURRENT_USER, item_key) as ik:
            winreg_mod.SetValueEx(ik, "", 0, winreg_mod.REG_SZ, ld["name"])
            winreg_mod.SetValueEx(ik, "MUIVerb", 0, winreg_mod.REG_SZ, ld["name"])
            winreg_mod.SetValueEx(ik, "MultiSelectModel", 0, winreg_mod.REG_SZ, "Player")
            if dot_ico.is_file():
                winreg_mod.SetValueEx(ik, "Icon", 0, winreg_mod.REG_SZ, str(dot_ico))
        with winreg_mod.CreateKey(winreg_mod.HKEY_CURRENT_USER, f"{item_key}\\command") as ck:
            winreg_mod.SetValueEx(ck, "", 0, winreg_mod.REG_SZ, make_cmd_fn(ld["id"], placeholder))

    # Voce Rimuovi etichetta con separatore sopra (ECF_SEPARATORBEFORE = 0x20)
    clear_key = f"{shell_sub}\\90_Clear"
    with winreg_mod.CreateKey(winreg_mod.HKEY_CURRENT_USER, clear_key) as ik:
        winreg_mod.SetValueEx(ik, "", 0, winreg_mod.REG_SZ, "Rimuovi etichetta")
        winreg_mod.SetValueEx(ik, "MUIVerb", 0, winreg_mod.REG_SZ, "Rimuovi etichetta")
        winreg_mod.SetValueEx(ik, "MultiSelectModel", 0, winreg_mod.REG_SZ, "Player")
        winreg_mod.SetValueEx(ik, "CommandFlags", 0, winreg_mod.REG_DWORD, 0x20)
    with winreg_mod.CreateKey(winreg_mod.HKEY_CURRENT_USER, f"{clear_key}\\command") as ck:
        winreg_mod.SetValueEx(ck, "", 0, winreg_mod.REG_SZ, make_cmd_fn("", placeholder))


def install_explorer_extension() -> dict[str, Any]:
    if platform.system() != "Windows":
        return {"ok": False, "error": "Estensione Esplora Risorse disponibile solo su Windows."}
    try:
        import winreg  # type: ignore

        helper_cmd, icons_dir, main_ico = _deploy_helper_and_icons()
        use_native_helper = helper_cmd.lower().endswith("baglabelhelper.exe")

        def make_cmd(label_id: str, placeholder: str) -> str:
            if use_native_helper:
                if not label_id:
                    return f'"{helper_cmd}" --clear "{placeholder}"'
                return f'"{helper_cmd}" --label "{label_id}" "{placeholder}"'
            if helper_cmd.startswith('"'):
                return f'{helper_cmd} --set-label "{label_id}" "{placeholder}"'
            return f'"{helper_cmd}" --set-label "{label_id}" "{placeholder}"'

        # 1. Crea i due sottomenu condivisi (uno per "%1" file/cartelle/collegamenti, uno per "%V" sfondo cartella)
        _write_cascading_submenu(winreg, MENU_KEY_ITEMS, icons_dir, make_cmd, "%1")
        _write_cascading_submenu(winreg, MENU_KEY_BG, icons_dir, make_cmd, "%V")

        # 2. Collega il sottomenu a File (*), Cartelle (Directory), Collegamenti (lnkfile) e Sfondo cartella
        for base_path in SHELL_TARGETS_ITEM:
            root_sub = f"{base_path}\\{SHELL_KEY_NAME}"
            _delete_reg_tree(winreg, winreg.HKEY_CURRENT_USER, root_sub)
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, root_sub) as k:
                winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "Etichetta BagBridge")
                winreg.SetValueEx(k, "MUIVerb", 0, winreg.REG_SZ, "Etichetta BagBridge")
                winreg.SetValueEx(k, "ExtendedSubCommandsKey", 0, winreg.REG_SZ, MENU_KEY_ITEMS)
                winreg.SetValueEx(k, "MultiSelectModel", 0, winreg.REG_SZ, "Player")
                if Path(main_ico).is_file():
                    winreg.SetValueEx(k, "Icon", 0, winreg.REG_SZ, main_ico)

        bg_root = f"{SHELL_TARGET_BG}\\{SHELL_KEY_NAME}"
        _delete_reg_tree(winreg, winreg.HKEY_CURRENT_USER, bg_root)
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, bg_root) as k:
            winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "Etichetta cartella BagBridge")
            winreg.SetValueEx(k, "MUIVerb", 0, winreg.REG_SZ, "Etichetta cartella BagBridge")
            winreg.SetValueEx(k, "ExtendedSubCommandsKey", 0, winreg.REG_SZ, MENU_KEY_BG)
            if Path(main_ico).is_file():
                winreg.SetValueEx(k, "Icon", 0, winreg.REG_SZ, main_ico)

        _notify_shell_assoc_changed()
        return {"ok": True, "status": get_explorer_extension_status()}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def uninstall_explorer_extension() -> dict[str, Any]:
    if platform.system() != "Windows":
        return {"ok": True, "status": get_explorer_extension_status()}
    try:
        import winreg  # type: ignore

        for base_path in ALL_SHELL_TARGETS:
            _delete_reg_tree(winreg, winreg.HKEY_CURRENT_USER, f"{base_path}\\{SHELL_KEY_NAME}")
        _delete_reg_tree(winreg, winreg.HKEY_CURRENT_USER, rf"Software\Classes\{MENU_KEY_ITEMS}")
        _delete_reg_tree(winreg, winreg.HKEY_CURRENT_USER, rf"Software\Classes\{MENU_KEY_BG}")
        _notify_shell_assoc_changed()
        return {"ok": True, "status": get_explorer_extension_status()}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
