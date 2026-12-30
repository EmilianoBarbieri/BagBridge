#!/usr/bin/env python3
"""BagBridge 3 — builds the three packages and the EXPORT folder on a Mac (phase 8, written by Claude).

    python3 scripts/build_release.py                 # everything
    python3 scripts/build_release.py mac_arm win     # only some targets (EXPORT is refreshed for what exists)
    python3 scripts/build_release.py --no-copy       # build in ~/BAGBRIDGE_C_build/dist only

Every package is self-contained (no Python or download needed on the user's machine):
- CPython 3.12 from python-build-standalone (PSF licence) for aarch64/x86_64 macOS and x86_64 Windows;
- wheels pinned per platform (the Intel Mac set is the last one that runs on macOS 11/12, e.g. a Mac Pro 2013);
- the app (`src/`), the AI models in `src/models`, on macOS the `bbc-ptp` helper in `src/bin`.
Work happens in ~/BAGBRIDGE_C_build/dist (local disk: codesign and hdiutil do not like the Google Drive folder),
downloads are cached in ~/BAGBRIDGE_C_build/dist_cache; results are copied to 01_MAC_ARM/, 02_MAC_INTEL/,
03_WINDOWS/ and EXPORT/ (DMGs, zip, SHA256SUMS.txt, RELEASE text, clean source in EXPORT/repo_source).
"""

from __future__ import annotations

import argparse
import hashlib
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
BUILD = Path.home() / "BAGBRIDGE_C_build"
CACHE = BUILD / "dist_cache"
WORK = BUILD / "dist"
MODELS = BUILD / "models"
PTP_HELPER = BUILD / "bin" / "bbc-ptp"
ICON_PNG = ROOT / "native" / "icon_512.png"
ICON_ICO = ROOT / "native" / "windows" / "BagBridge.ico"
VERSION = re.search(r'VERSION\s*=\s*"([^"]+)"', (SRC / "bbc" / "__init__.py").read_text()).group(1)
HOST_PY = BUILD / "venv" / "bin" / "python"          # CPython 3.12 (same minor as the packaged one)

PBS_TAG = "20261215"
PBS_PY = "3.12.16"
PBS_URL = ("https://github.com/astral-sh/python-build-standalone/releases/download/{tag}/"
           "cpython-{py}%2B{tag}-{triple}-install_only_stripped.tar.gz")

COMMON_DEPS = ["flatbuffers==26.12.11", "packaging==26.4", "protobuf==7.37.1"]
TARGETS = {
    "mac_arm": {
        # same wheels as the development venv (all tests ran on them): numpy and onnxruntime need macOS 14 on arm64
        "folder": "01_MAC_ARM", "triple": "aarch64-apple-darwin", "arch": "arm64", "minos": "14.0",
        "platforms": [f"macosx_{v}_{a}" for v in ("10_9", "10_13", "11_0", "12_0", "13_0", "14_0")
                      for a in ("arm64", "universal2")],
        "wheels": ["numpy==2.5.5", "pillow==13.0.0", "rawpy==0.28.0", "onnxruntime==1.32.0"] + COMMON_DEPS,
        "out": f"BagBridge_Mac_ARM_v{VERSION}.dmg",
    },
    "mac_intel": {
        # onnxruntime 1.19.2 is the last release with an Intel macOS wheel (universal2, macOS 11+)
        "folder": "02_MAC_INTEL", "triple": "x86_64-apple-darwin", "arch": "x86_64", "minos": "11.0",
        "platforms": [f"macosx_{v}_{a}" for v in ("10_9", "10_13", "10_15", "11_0") for a in ("x86_64", "universal2")],
        "wheels": ["numpy==2.5.5", "pillow==13.0.0", "rawpy==0.25.1", "onnxruntime==1.19.2", "coloredlogs==15.0.1",
                   "humanfriendly==10.1"] + COMMON_DEPS,
        "out": f"BagBridge_Mac_INTEL_v{VERSION}.dmg",
    },
    "win": {
        # plain onnxruntime (CPU): onnxruntime-directml ships DirectML.dll, which is not open source
        "folder": "03_WINDOWS", "triple": "x86_64-pc-windows-msvc", "arch": "x64",
        "platforms": ["win_amd64"],
        "wheels": ["numpy==2.5.5", "pillow==13.0.0", "rawpy==0.28.0", "onnxruntime==1.32.0",
                   "comtypes==1.5.1"] + COMMON_DEPS,
        "out": f"BagBridge_Windows_x64_v{VERSION}.zip",
    },
}
# parts of the Python runtime the app never uses
PY_TRIM = ["test", "idlelib", "turtledemo", "tkinter", "ensurepip", "lib2to3", "pydoc_data", "unittest/test"]
SRC_IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store", "models", "bin")


def run(cmd, **kw):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], check=True, **kw)


def step(msg):
    print(f"\n=== {msg} ===", flush=True)


# ------------------------------------------------------------------ downloads
def fetch(url: str, dest: Path) -> Path:
    if dest.is_file() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"download {url}", flush=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    tmp.rename(dest)
    return dest


def python_runtime(t: dict, dest: Path):
    tgz = fetch(PBS_URL.format(tag=PBS_TAG, py=PBS_PY, triple=t["triple"]),
                CACHE / f"cpython-{PBS_PY}+{PBS_TAG}-{t['triple']}.tar.gz")
    with tarfile.open(tgz) as tf:
        tf.extractall(dest.parent, filter="tar")          # the archive holds a top folder named "python"
    win = t["triple"].endswith("windows-msvc")
    lib = dest / ("Lib" if win else f"lib/python{PBS_PY[:4]}")
    for name in PY_TRIM:
        shutil.rmtree(lib / name, ignore_errors=True)
    for p in (lib / "site-packages").glob("pip*"):
        shutil.rmtree(p, ignore_errors=True)
    if not win:
        for p in (dest / "lib").glob("tcl*"):
            shutil.rmtree(p, ignore_errors=True)
        for p in (dest / "lib").glob("tk*"):
            shutil.rmtree(p, ignore_errors=True)
        for p in (dest / "lib").glob("itcl*"):
            shutil.rmtree(p, ignore_errors=True)
    return lib / "site-packages"


def wheels(t: dict, name: str, site: Path):
    wdir = CACHE / f"wheels_{name}"
    plat = [a for p in t["platforms"] for a in ("--platform", p)]
    common = ["--only-binary=:all:", "--no-deps", "--python-version", "3.12", "--implementation", "cp", *plat]
    run([HOST_PY, "-m", "pip", "download", "-q", "-d", wdir, *common, *t["wheels"]])
    run([HOST_PY, "-m", "pip", "install", "-q", "--no-index", "--find-links", wdir, "--target", site,
         "--no-compile", *common, *t["wheels"]])
    for p in site.glob("*/tests"):
        shutil.rmtree(p, ignore_errors=True)
    shutil.rmtree(site / "bin", ignore_errors=True)


def app_files(dest_src: Path, mac: bool):
    shutil.copytree(SRC, dest_src, ignore=SRC_IGNORE)
    shutil.copytree(MODELS, dest_src / "models", ignore=shutil.ignore_patterns(".DS_Store"))
    if mac:
        (dest_src / "bin").mkdir()
        shutil.copy2(PTP_HELPER, dest_src / "bin" / "bbc-ptp")
        os.chmod(dest_src / "bin" / "bbc-ptp", 0o755)


def compile_pyc(*dirs: Path):
    # .pyc depend on the Python minor version only (3.12 on every platform): faster first start
    for d in dirs:
        run([HOST_PY, "-m", "compileall", "-q", "-j0", "--invalidation-mode", "unchecked-hash", d])


def docs_for_package(dest: Path):
    for f in ("LEGGIMI.md", "OPEN_SOURCE_LICENSES.md"):
        if (ROOT / f).is_file():
            shutil.copy2(ROOT / f, dest / f)


# ------------------------------------------------------------------ macOS
def icns(out: Path):
    tmp = WORK / "icon.iconset"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    for sz in (16, 32, 128, 256, 512):
        for scale, suffix in ((1, ""), (2, "@2x")):
            run(["/usr/bin/sips", "-z", sz * scale, sz * scale, ICON_PNG, "--out", tmp / f"icon_{sz}x{sz}{suffix}.png"],
                stdout=subprocess.DEVNULL)
    run(["/usr/bin/iconutil", "-c", "icns", tmp, "-o", out])
    shutil.rmtree(tmp, ignore_errors=True)


def macho_files(root: Path):
    for p in root.rglob("*"):
        if p.is_file() and not p.is_symlink():
            with open(p, "rb") as f:
                magic = f.read(4)
            if magic in (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"\xce\xfa\xed\xfe"):
                yield p


PROBE_COMMAND = """#!/bin/bash
# BagBridge — prova del tethering: crea sulla Scrivania la cartella BagBridge_prova_tethering_<data> con registro.txt
APP="/Applications/BagBridge.app"
[ -d "$APP" ] || APP="$(cd "$(dirname "$0")" && pwd)/BagBridge.app"
R="$APP/Contents/Resources"
if [ ! -x "$R/python/bin/python3" ]; then echo "BagBridge non trovato: trascinalo prima in Applicazioni."; read -r; exit 1; fi
PYTHONHOME="$R/python" PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1 "$R/python/bin/python3" -s "$R/app/src/tools/tether_probe.py" "$@"
echo; read -r -p "Premi Invio per chiudere. "
"""


def build_mac(name: str, t: dict) -> Path:
    base = WORK / name
    shutil.rmtree(base, ignore_errors=True)
    app = base / "BagBridge.app"
    macos, res = app / "Contents" / "MacOS", app / "Contents" / "Resources"
    macos.mkdir(parents=True)
    res.mkdir(parents=True)
    step(f"{name}: shell")
    run(["/usr/bin/clang", "-fobjc-arc", "-O2", "-arch", t["arch"], f"-mmacosx-version-min={t['minos']}",
         "-framework", "Cocoa", "-framework", "WebKit", ROOT / "native" / "mac" / "shell.m", "-o", macos / "BagBridge"])
    step(f"{name}: Python {PBS_PY}")
    site = python_runtime(t, res / "python")
    step(f"{name}: librerie")
    wheels(t, name, site)
    step(f"{name}: app e modelli")
    app_files(res / "app" / "src", mac=True)
    compile_pyc(res / "app" / "src", res / "python" / "lib")     # stdlib too: nothing is written after signing
    icns(res / "AppIcon.icns")
    with open(app / "Contents" / "Info.plist", "wb") as f:
        plistlib.dump({
            "CFBundleName": "BagBridge", "CFBundleDisplayName": "BagBridge",
            "CFBundleIdentifier": "io.github.emilianobarbieri.bagbridge", "CFBundleExecutable": "BagBridge",
            "CFBundleIconFile": "AppIcon", "CFBundlePackageType": "APPL",
            "CFBundleShortVersionString": VERSION, "CFBundleVersion": VERSION,
            "LSMinimumSystemVersion": t["minos"], "LSApplicationCategoryType": "public.app-category.photography",
            "NSHighResolutionCapable": True, "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        }, f)
    step(f"{name}: firma ad-hoc")
    for p in macho_files(res):
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", str(p)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", app])
    run(["/usr/bin/codesign", "--verify", "--strict", app])
    step(f"{name}: DMG")
    stage = base / "dmg"
    stage.mkdir()
    run(["/usr/bin/ditto", app, stage / "BagBridge.app"])
    os.symlink("/Applications", stage / "Applications")
    probe = stage / "Prova_Tethering_Mac.command"
    probe.write_text(PROBE_COMMAND)
    probe.chmod(0o755)
    docs_for_package(stage)
    dmg = base / t["out"]
    run(["/usr/bin/hdiutil", "create", "-volname", f"BagBridge {VERSION}", "-srcfolder", stage, "-ov",
         "-format", "UDZO", "-imagekey", "zlib-level=9", dmg])
    shutil.rmtree(stage)
    return dmg


# ------------------------------------------------------------------ Windows
WIN_BAT = r"""@echo off
rem BagBridge 3 - avvio (finestra di Edge o Chrome in modalita' app)
set "BB=%~dp0"
set "PYTHONHOME=%BB%python"
set "PYTHONNOUSERSITE=1"
set "PYTHONPATH="
start "" "%BB%python\pythonw.exe" -s "%BB%app\src\app.py" --mode browser
"""
WIN_CONSOLE_BAT = r"""@echo off
rem BagBridge 3 - avvio con la console aperta (per vedere eventuali errori)
set "BB=%~dp0"
set "PYTHONHOME=%BB%python"
set "PYTHONNOUSERSITE=1"
set "PYTHONPATH="
"%BB%python\python.exe" -s "%BB%app\src\app.py" --mode browser
pause
"""
WIN_PROBE_BAT = r"""@echo off
rem BagBridge 3 - prova del tethering: crea sul Desktop la cartella BagBridge_prova_tethering_<data> con registro.txt
set "BB=%~dp0"
set "PYTHONHOME=%BB%python"
set "PYTHONNOUSERSITE=1"
set "PYTHONPATH="
"%BB%python\python.exe" -s "%BB%app\src\tools\tether_probe.py" %*
"""


def build_win(name: str, t: dict) -> Path:
    base = WORK / name
    shutil.rmtree(base, ignore_errors=True)
    top = base / "BagBridge"
    top.mkdir(parents=True)
    step(f"{name}: Python {PBS_PY}")
    site = python_runtime(t, top / "python")
    step(f"{name}: librerie")
    wheels(t, name, site)
    step(f"{name}: app e modelli")
    app_files(top / "app" / "src", mac=False)
    compile_pyc(top / "app" / "src", top / "python" / "Lib")
    for fname, text in (("BagBridge.bat", WIN_BAT), ("BagBridge_con_console.bat", WIN_CONSOLE_BAT),
                        ("Prova_Tethering.bat", WIN_PROBE_BAT)):
        (top / fname).write_bytes(text.replace("\r\n", "\n").replace("\n", "\r\n").encode("ascii"))
    shutil.copy2(ICON_ICO, top / "BagBridge.ico")
    docs_for_package(top)
    step(f"{name}: zip")
    z = base / t["out"]
    with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for p in sorted(top.rglob("*")):
            if p.is_file():
                zf.write(p, p.relative_to(base).as_posix())
    return z


# ------------------------------------------------------------------ checks, EXPORT
def check_package(name: str):
    """Import the native libraries with the packaged Python (Intel through Rosetta); Windows is checked statically."""
    step(f"{name}: verifica")
    if name == "win":
        site = WORK / name / "BagBridge" / "python" / "Lib" / "site-packages"
        for need in ("numpy", "PIL", "rawpy", "onnxruntime", "comtypes"):
            assert (site / need).is_dir(), f"missing {need}"
        assert (WORK / name / "BagBridge" / "python" / "pythonw.exe").is_file()
        print("Windows: librerie presenti (prova reale sullo Z4)")
        return
    res = WORK / name / "BagBridge.app" / "Contents" / "Resources"
    py = res / "python" / "bin" / "python3"
    code = ("import sys, numpy, PIL, rawpy, onnxruntime as o; sys.path.insert(0, sys.argv[1]); "
            "from bbc.engines import ai; d = ai.models_dir(); "
            # every bundled model must load with this onnxruntime (Mac Intel: 1.19.2, int8 models included)
            "fs = sorted({f for v in ai.FILES.values() for f in v if f.endswith('.onnx')}); "
            "[o.InferenceSession(str(d / f), providers=['CPUExecutionProvider']) for f in fs]; print('models', len(fs)); "
            "print('OK', sys.version.split()[0], numpy.__version__, PIL.__version__, rawpy.__version__, o.__version__, "
            "rawpy.libraw_version, d)")
    pre = ["/usr/bin/arch", "-x86_64"] if TARGETS[name]["arch"] == "x86_64" else []
    env = {"PATH": "/usr/bin:/bin", "PYTHONHOME": str(res / "python"), "PYTHONNOUSERSITE": "1", "HOME": str(Path.home()),
           "PYTHONDONTWRITEBYTECODE": "1"}
    run([*pre, py, "-s", "-c", code, res / "app" / "src"], env=env)
    run(["/usr/bin/codesign", "--verify", "--strict", WORK / name / "BagBridge.app"])   # still sealed after running


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def repo_source(dest: Path):
    shutil.rmtree(dest, ignore_errors=True)
    dest.mkdir(parents=True)
    shutil.copytree(SRC, dest / "src", ignore=SRC_IGNORE)
    shutil.copytree(ROOT / "native", dest / "native", ignore=shutil.ignore_patterns(".DS_Store"))
    shutil.copytree(ROOT / "scripts", dest / "scripts", ignore=shutil.ignore_patterns("__pycache__", ".DS_Store"))
    if (ROOT / ".github").is_dir():   # FUNDING.yml: the Sponsor (donation) button of the repository
        shutil.copytree(ROOT / ".github", dest / ".github", ignore=shutil.ignore_patterns(".DS_Store"))
    for f in ("LEGGIMI.md", "OPEN_SOURCE_LICENSES.md", "LICENSE", "README.md", ".gitignore",
              "requirements.txt", "requirements-windows.txt"):
        if (ROOT / f).is_file():
            shutil.copy2(ROOT / f, dest / f)


def export(built: dict[str, Path], copy: bool, folders: bool = False):
    step("EXPORT")
    exp = ROOT / "EXPORT"
    exp.mkdir(exist_ok=True)
    if copy:
        for name, art in built.items():
            if not folders:                                 # the user wants only the packages in EXPORT (2026-12-28)
                for old in exp.glob(art.name.replace(VERSION, "*")):
                    old.unlink()
                shutil.copy2(art, exp / art.name)
                continue
            dst = ROOT / TARGETS[name]["folder"]
            item = "BagBridge.app" if name.startswith("mac") else "BagBridge"
            dst.mkdir(exist_ok=True)
            for old in dst.iterdir():                       # anything else left by older builds
                if old.name != item:
                    shutil.rmtree(old, ignore_errors=True) if old.is_dir() and not old.is_symlink() else old.unlink(missing_ok=True)
            # rsync instead of delete + copy: Google Drive may still be syncing the old folder (rmtree then fails)
            run(["/usr/bin/rsync", "-a", "--delete", f"{WORK / name / item}/", f"{dst / item}/"])
            for old in exp.glob(art.name.replace(VERSION, "*")):
                old.unlink()
            shutil.copy2(art, exp / art.name)
        repo_source(exp / "repo_source")
        if (ROOT / "_dev" / "release" / f"RELEASE_v{VERSION}.md").is_file():
            shutil.copy2(ROOT / "_dev" / "release" / f"RELEASE_v{VERSION}.md", exp / f"RELEASE_v{VERSION}.md")
    # the Windows installer (.exe, made on the PC by build_windows.ps1) replaces the zip on the release; the zip stays only
    # as its input, so it is listed only when there is no installer
    pkgs = sorted(p for p in exp.iterdir() if p.suffix in (".dmg", ".zip", ".exe") and VERSION in p.name)
    if any(p.suffix == ".exe" for p in pkgs):
        pkgs = [p for p in pkgs if p.suffix != ".zip"]
    (exp / "SHA256SUMS.txt").write_text("".join(f"{sha256(p)}  {p.name}\n" for p in pkgs))
    for p in pkgs:
        print(f"{p.name}: {p.stat().st_size / 1e6:.0f} MB")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("targets", nargs="*", help="mac_arm, mac_intel, win (default: all)")
    ap.add_argument("--no-copy", action="store_true", help="do not copy anything to the project")
    ap.add_argument("--folders", action="store_true", help="also copy the apps to 01_MAC_ARM / 02_MAC_INTEL / 03_WINDOWS")
    a = ap.parse_args()
    names = a.targets or list(TARGETS)
    bad = [n for n in names if n not in TARGETS]
    if bad:
        sys.exit(f"unknown target(s): {bad}")
    for need in (MODELS, PTP_HELPER, ICON_PNG, ICON_ICO, HOST_PY):
        if not need.exists():
            sys.exit(f"missing: {need}")
    WORK.mkdir(parents=True, exist_ok=True)
    built = {}
    for name in names:
        t = TARGETS[name]
        built[name] = build_win(name, t) if name == "win" else build_mac(name, t)
        check_package(name)
    export(built, not a.no_copy, a.folders)
    print(f"\nFatto: BagBridge {VERSION}, {', '.join(names)}")


if __name__ == "__main__":
    main()
