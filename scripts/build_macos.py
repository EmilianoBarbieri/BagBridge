#!/usr/bin/env python3
"""
BagBridge — Portable macOS .app & .dmg Builder (Apple Silicon arm64 & Intel x86_64)

Compiles all native macOS components with Apple clang/clang++ (zero Xcode IDE required,
only Command Line Tools: `xcode-select --install`):
  - BagBridge       (Cocoa + WKWebView native Full-Black desktop shell)
  - BagBridgeRaw    (CoreImage true 1:1 RAW sensor demosaic engine)
  - BagBridgeTether (ImageCaptureCore native USB PTP Live View & capture engine)
  - BagBridgeAI     (Optional: Apple Vision + ONNX Runtime 64-bit native AI engine)

Usage:
  python3 scripts/build_macos.py --arch arm64
  python3 scripts/build_macos.py --arch x86_64
"""

from __future__ import annotations

import argparse
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_SRC = ROOT / "app"
NATIVE_SRC = APP_SRC / "native"
DIST_DIR = ROOT / "dist"
VERSION = "2.22.0"


def run(cmd: list[str]) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)


def generate_icns(png_src: Path, out_icns: Path) -> None:
    tmp = Path(tempfile.mkdtemp(prefix="bb_iconset_"))
    try:
        iconset = tmp / "BagBridge.iconset"
        iconset.mkdir()
        for sz in (16, 32, 128, 256, 512):
            run(["/usr/bin/sips", "-z", str(sz), str(sz), str(png_src), "--out", str(iconset / f"icon_{sz}x{sz}.png")])
            run(["/usr/bin/sips", "-z", str(sz * 2), str(sz * 2), str(png_src), "--out", str(iconset / f"icon_{sz}x{sz}@2x.png")])
        run(["/usr/bin/iconutil", "-c", "icns", str(iconset), "-o", str(out_icns)])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def build(arch: str, ort_dir: Path | None = None) -> None:
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    app_bundle = DIST_DIR / f"BagBridge_{arch}.app"
    if app_bundle.exists():
        shutil.rmtree(app_bundle)

    macos_dir = app_bundle / "Contents" / "MacOS"
    res_dir = app_bundle / "Contents" / "Resources"
    fw_dir = app_bundle / "Contents" / "Frameworks"
    macos_dir.mkdir(parents=True)
    res_dir.mkdir(parents=True)

    # 1. Copy application resources
    shutil.copytree(
        APP_SRC,
        res_dir / "app",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store", "*.mm", "*.m"),
    )

    # 2. Generate .icns icon
    icns_path = res_dir / "AppIcon.icns"
    generate_icns(APP_SRC / "ui" / "icon_512.png", icns_path)

    # 3. Compile native Cocoa+WKWebView shell
    run([
        "/usr/bin/clang", "-fobjc-arc", "-O2", "-arch", arch, "-mmacosx-version-min=12.0",
        "-framework", "Cocoa", "-framework", "WebKit",
        "-DAPP_TITLE=@\"BagBridge\"",
        "-DDEFAULT_W=1420", "-DDEFAULT_H=900", "-DMIN_W=1020", "-DMIN_H=660",
        str(NATIVE_SRC / "native_shell.m"),
        "-o", str(macos_dir / "BagBridge"),
    ])

    # 4. Compile native CoreImage RAW demosaic helper (BagBridgeRaw)
    run([
        "/usr/bin/clang++", "-std=c++17", "-fobjc-arc", "-O2", "-arch", arch, "-mmacosx-version-min=12.0",
        "-framework", "Foundation", "-framework", "CoreImage", "-framework", "ImageIO", "-framework", "CoreGraphics",
        str(NATIVE_SRC / "bagbridge_raw.mm"),
        "-o", str(macos_dir / "BagBridgeRaw"),
    ])

    # 5. Compile native USB PTP Tethering helper (BagBridgeTether)
    run([
        "/usr/bin/clang++", "-std=c++17", "-fobjc-arc", "-O2", "-arch", arch, "-mmacosx-version-min=12.0",
        "-framework", "Foundation", "-framework", "ImageCaptureCore",
        str(NATIVE_SRC / "bagbridge_tether.mm"),
        "-o", str(macos_dir / "BagBridgeTether"),
    ])

    # 6. Optional: Compile native AI helper (BagBridgeAI) if ONNX Runtime SDK path is supplied
    if ort_dir and (ort_dir / "include").is_dir() and (ort_dir / "lib").is_dir():
        fw_dir.mkdir(parents=True, exist_ok=True)
        dylibs = sorted((ort_dir / "lib").glob("libonnxruntime*.dylib"))
        if dylibs:
            main_dylib = dylibs[-1]
            dst_dylib = fw_dir / main_dylib.name
            shutil.copy2(main_dylib, dst_dylib)
            run([
                "/usr/bin/clang++", "-std=c++17", "-fobjc-arc", "-O2", "-arch", arch, "-mmacosx-version-min=12.0",
                f"-I{ort_dir / 'include'}", f"-L{fw_dir}", f"-Wl,-rpath,@executable_path/../Frameworks",
                "-framework", "Foundation", "-framework", "Vision", "-framework", "CoreImage",
                "-framework", "ImageIO", "-framework", "CoreGraphics", "-framework", "AppKit",
                str(NATIVE_SRC / "bagbridge_ai.mm"), str(dst_dylib),
                "-o", str(macos_dir / "BagBridgeAI"),
            ])

    # 7. Write Info.plist
    plist = {
        "CFBundleName": "BagBridge",
        "CFBundleDisplayName": "BagBridge",
        "CFBundleIdentifier": f"it.bagbridge.studio.{arch}",
        "CFBundleVersion": VERSION,
        "CFBundleShortVersionString": VERSION,
        "CFBundleExecutable": "BagBridge",
        "CFBundleIconFile": "AppIcon",
        "CFBundlePackageType": "APPL",
        "LSMinimumSystemVersion": "12.0",
        "NSHighResolutionCapable": True,
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
    }
    with (app_bundle / "Contents" / "Info.plist").open("wb") as f:
        plistlib.dump(plist, f)

    # 8. Ad-hoc sign & package DMG
    run(["/usr/bin/codesign", "--force", "--deep", "--sign", "-", str(app_bundle)])
    dmg_path = DIST_DIR / f"Installa_BagBridge_Mac_{'ARM' if arch == 'arm64' else 'Intel'}.dmg"
    if dmg_path.exists():
        dmg_path.unlink()
    stage = Path(tempfile.mkdtemp(prefix="bb_dmg_"))
    try:
        shutil.copytree(app_bundle, stage / "BagBridge.app", symlinks=True)
        os.symlink("/Applications", stage / "Applications")
        run([
            "/usr/bin/hdiutil", "create", "-volname", f"Installa BagBridge ({arch})",
            "-srcfolder", str(stage), "-ov", "-format", "UDZO", str(dmg_path),
        ])
    finally:
        shutil.rmtree(stage, ignore_errors=True)
    print(f"\n[OK] Built {dmg_path} ({dmg_path.stat().st_size / (1024 * 1024):.1f} MB)")


def main() -> int:
    ap = argparse.ArgumentParser(description="Build BagBridge macOS .app and .dmg")
    ap.add_argument("--arch", choices=("arm64", "x86_64"), default="arm64")
    ap.add_argument("--ort-dir", type=Path, default=None, help="Path to extracted onnxruntime-osx-universal2 directory")
    args = ap.parse_args()
    build(args.arch, args.ort_dir)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
