# Contributing to BagBridge

Thank you for your interest in contributing to **BagBridge**!

## Core Engineering Principles

Before opening a pull request, please keep these architectural rules in mind:

1. **Strictly Sidecar-Only (Non-Destructive)**
   - BagBridge must **never** modify or autosave over original RAW or raster image files.
   - All adjustments, layer masks, previews, and rendered thumbnails live inside `<shoot_folder>/BagBridge/` (`Settings/`, `Masks/`, `Cache/Proxies/`, `Cache/Thumbs/`).

2. **Three-Platform Compatibility**
   - **macOS Apple Silicon (`arm64`)**: stock `/usr/bin/python3`, native Objective-C++ helpers, WebGL 1.0.
   - **macOS Intel (`x86_64`)**: compatible with older GPUs (strict **WebGL 1.0** shaders — no WebGL2-only GLSL syntax; Objective-C++ rather than Swift).
   - **Windows 11 (`x64`)**: Python 3.11+, `rawpy`, `Pillow`, `onnxruntime-directml`.

3. **100% Open Source & Permissive Licensing**
   - Only contribute original code (MIT) or permissively licensed assets (MIT / Apache-2.0 / BSD / CC0). Do not commit non-commercial (`NC`) models or proprietary ICC profiles.
   - Do not commit large binaries (`> 10 MB`) such as `.onnx` weights, `.dmg`, `.app`, or `.exe` files.

4. **Clean, Brand-Neutral UI**
   - Keep visible UI labels clean and independent without referencing third-party commercial applications.

## Local Testing Checklist

```bash
# Python syntax check
python3 -m py_compile app/*.py

# Launch local studio server & UI
python3 app/app.py
```
