<div align="center">
  <img src="docs/icon_512.png" alt="BagBridge Icon" width="120" height="120" />
  <h1>BagBridge</h1>
  <p><strong>By a photographer, for photographers.</strong></p>
  <p>Catalog-Free RAW Developer, Visual Asset Manager, Offline AI Masking &amp; Native USB PTP Tethering Studio</p>
  <p><em>Da un fotografo per fotografi — Sviluppo RAW GPU non distruttivo, DAM visivo, Maschere AI 100% offline e Tethering USB PTP, 100% Open Source</em></p>

  <p>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Mac_ARM_v2.22.1_beta.dmg"><img src="https://img.shields.io/badge/Download-Mac%20ARM64%20%28Most%20Stable%29-10B981?style=for-the-badge&logo=apple" alt="Download Mac ARM64" /></a>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Mac_INTEL_v2.22.1_beta.dmg"><img src="https://img.shields.io/badge/Download-Mac%20Intel%20%28Early%20Beta%29-F59E0B?style=for-the-badge&logo=apple" alt="Download Mac Intel" /></a>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Windows_11_v2.22.1_Early_Experimental.zip"><img src="https://img.shields.io/badge/Download-Windows%2011%20ZIP%20%28Experimental%29-F59E0B?style=for-the-badge&logo=windows" alt="Download Windows 11 ZIP" /></a>
  </p>
  <p>
    <a href="https://emilianobarbieri.github.io/BagBridge/"><img src="https://img.shields.io/badge/Website-GitHub%20Pages-0EA5E9?style=for-the-badge" alt="Website" /></a>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases"><img src="https://img.shields.io/badge/Releases-v2.22.1--beta-3B82F6?style=for-the-badge" alt="Releases" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-6366F1?style=for-the-badge" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Workflow-Sidecar--Only-38BDF8?style=for-the-badge" alt="Sidecar-Only" />
  </p>
</div>

---

## Why BagBridge?

**By a photographer, for photographers.** **BagBridge** is a fast, **catalog-free** photography studio suite designed for photographers, retouchers, and 3D/design artists who want full folder ownership, portable non-destructive sessions, GPU-accelerated RAW editing, offline AI masking, and live camera tethering — with **zero cloud lock-in, zero telemetry, and zero subscriptions**.

Every edit, layer mask, high-resolution preview, and rendered library thumbnail lives cleanly inside a portable **`BagBridge/`** subfolder right next to your shoots. Copy a shoot folder from your MacBook Pro to a Mac Pro Intel or Windows 11 workstation and BagBridge immediately reads all adjustments, masks, and edited previews without ever modifying your original RAW files.

---

## Platform Status

> **Important note on development maturity:** BagBridge is primarily developed and tested on **macOS Apple Silicon (`arm64`)**. The **macOS Intel** and **Windows 11** builds are currently at an earlier stage of development and have received less real-world testing.

| Platform | Status | Direct Download (`v2.22.1-beta`) | Notes |
|---|---|---|---|
| **macOS Apple Silicon (`arm64`)** | **Most Stable (Recommended)** | [**`BagBridge_Mac_ARM_v2.22.1_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Mac_ARM_v2.22.1_beta.dmg) *(421.7 MB)* | Primary development and daily field-testing platform. Self-contained `.dmg` with native RAW, Tether & AI engines + bundled models. |
| **macOS Intel (`x86_64`, macOS 12+)** | **Early Beta** | [**`BagBridge_Mac_INTEL_v2.22.1_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Mac_INTEL_v2.22.1_beta.dmg) *(420.4 MB)* | Earlier stage of development with less field testing than Apple Silicon. Built for WebGL 1.0 compatibility; bug reports welcome. |
| **Windows 11 (`x64`)** | **Early / Experimental** | [**`BagBridge_Windows_11_v2.22.1_Early_Experimental.zip`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Windows_11_v2.22.1_Early_Experimental.zip) *(391.7 MB)* | Earliest stage of development — portable ZIP with bundled AI models & 1-click dependency script (`README_WINDOWS.txt` inside). |

---

## Key Features

### 1. Visual Library & Portable Sessions
- **Folder-First DAM (No Database Catalog)**: Browse local drives, external volumes, and NAS/SMB folders instantly with grid, list, and side-by-side comparison views.
- **Portable Session Structure** *(cross-computer macOS ↔ Windows)*:
  ```text
  My_Photoshoot/
  ├── DSC00260.ARW                  # Original RAW — NEVER modified!
  ├── DSC00260.xmp                  # Portable XMP ratings & color labels
  └── BagBridge/
      ├── Settings/                 # Non-destructive .bagdev.json edits & perspective guides
      ├── Masks/                    # Portable PNG layer masks
      └── Cache/
          ├── Proxies/              # True Full-Resolution 1:1 RAW demosaic previews (q98 4:4:4)
          └── Thumbs/               # Rendered edited Library/Filmstrip thumbnails
  ```
- **EXIF Metadata Search & Filtering**: Filter by camera model, lens, focal length, aperture, resolution, file format, rating, color label, and date.
- **Batch Rename with Tokens & 1-Click Undo**: Build custom naming formulas (`{job}`, `{counter}`, `{exif_date}`, `{camera}`, `{iso}`, `{focal}`, etc.) with atomic 2-phase rename.
- **Native File Operations**: Drag & drop multi-selection to sidebar folders, Cut/Copy/Paste, and **Edit With…** exporting baked **8/16-bit TIFF, PSD, or PSB** files with ICC profiles (**sRGB**, **Adobe RGB (1998)**, **Display P3**) for seamless external retouching round-trips.

### 2. GPU-Accelerated RAW Develop (`WebGL 1.0`)
- **True Full-Resolution RAW Demosaic**: Native Apple CoreImage `BagBridgeRaw` on macOS (arm64 & x86_64) and LibRaw (`rawpy` full AHD) on Windows — auto-generating crisp 1:1 sensor previews in background, with right-click selective regeneration (`Full Res`, `5K`, `4K`, `2560`, `1440 px`).
- **Unlimited Adjustment Layers & Masks**: Linear & radial gradients, Luma Range, Color Range mask selection, Mask Brush/Eraser with **Auto-Refine RGB**, right-click brush popover, keyboard shortcuts (`[` / `]`, `Shift + [` / `]`, `Ctrl+Opt+Drag` / `Alt+Right-Drag`), and `M` mask overlay toggle.
- **100% Offline AI Masking (MIT / Apache-2.0)**:
  - **Subject / Background** (`BiRefNet FP32` · MIT)
  - **Find Object AI (Box & Click)** (`Meta SAM ViT-B` · Apache-2.0)
  - **Sky Mask** (`SkySeg U²-Net` · Apache-2.0)
  - **AI Auto-Refine** edge refinement + Apple Vision Neural Engine fallback on macOS / DirectML GPU acceleration on Windows.
- **Free Curves (`Luma · RGB · R · G · B`)**: Unconstrained monotone cubic spline curves starting clean with 2 endpoints, up to 16 control points, movable black/white endpoints, live `In/Out` readout, and drag-out / right-click / double-click point removal.
- **Pro Color & Retouching**:
  - 37 Camera Interpretation Profiles + MakerNotes auto-detection (Nikon, Sony, Fujifilm, Canon)
  - Color Editor wheel + Color Picker + **Color Normalize** + 3-Way Color Balance wheels
  - **Skin Tone Refinement** (eyedropper, uniformity, edge-preserving smoothing)
  - **6-Channel Black & White** + Split Toning
  - **32 Film Simulations**, custom **`.cube` 3D LUTs**, **Ultra-Fine 3-Octave Optical Film Grain + `Seed` randomizer**, and Post-Crop Vignette
  - Dust Removal, Heal & Clone retouch tools
  - **Real-Time Scopes**: Histogram, RGB Parade, Waveform, Vectorscope, Focus Mask, and Split Before/After.
- **Guided & Auto Perspective + Optics**:
  - **Interactive Perspective Guides (`2–4 lines`)** with live **4× precision loupe**, exact GPU homography solver, and **Auto Crop Borders**
  - **1-Click Auto Perspective** (`Auto`, `Level`, `Vertical`, `Full`) via Sobel/Hough/PCA line analysis
  - **71+ EXIF Lens Profiles** (Nikkor, Sony FE/E, Fujinon, Sigma, Tamron, Canon, Viltrox) for distortion, vignette, and CA correction.
- **Modular Studio Workspace, Bilingual UI (`EN | IT`) & 3 Themes**:
  - **English-first interface** with live top-bar **`EN | IT`** instant language switch (`ui/i18n.js`)
  - **Full Black OLED** (`#000000`), **Cool Studio Gray**, and **Light** themes
  - Reorderable tool cards & category tabs, floating panels (`❐`), left secondary tool dock (`◧`), and multi-image **Side-by-Side Compare** view.

### 3. Native USB PTP Tethering & Live View
- **Native USB PTP Engine (`BagBridgeTether`)**: Direct USB camera control via `ImageCaptureCore.framework` on macOS (verified live on Sony Alpha `ILCE-7RM2` with full 42 MP `.ARW` transfer; supports Sony, Nikon, Canon EOS, Fujifilm) + universal **Hot Folder** fallback on macOS & Windows.
- **Live View Studio Monitor**: Wide, drag-resizable Camera & Live View side panels (double-click handle to reset), MJPEG live stream with real-time Exposure Histogram & EV Meter, interactive Camera LCD, searchable remote camera settings, focus stepper, colored vector grid, Live Focus Mask, drag-and-drop **Overlay Reference** alignment, custom shoot destination folder, and global **`Cmd+K` / `Ctrl+K`** remote shutter.
- **Next Capture Adjustments**: Automatically clones adjustments & layer masks from the last shot, active Develop photo, or clipboard onto every incoming tethered frame (strictly Sidecar-Only).

---

## Quick Start

### Prebuilt Installers (Direct Downloads · `v2.22.1-beta`)
Download directly below or browse the **[Releases](https://github.com/EmilianoBarbieri/BagBridge/releases)** page:
- **macOS Apple Silicon (`arm64`) — Most Stable**: [**`BagBridge_Mac_ARM_v2.22.1_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Mac_ARM_v2.22.1_beta.dmg) *(self-contained `.app` bundle including native engines & AI models)*
- **macOS Intel (`x86_64`, macOS 12+) — Early Beta**: [**`BagBridge_Mac_INTEL_v2.22.1_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Mac_INTEL_v2.22.1_beta.dmg) *(less tested than Apple Silicon)*
- **Windows 11 (`x64`) — Early / Experimental**: [**`BagBridge_Windows_11_v2.22.1_Early_Experimental.zip`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.22.1-beta/BagBridge_Windows_11_v2.22.1_Early_Experimental.zip) *(extract, run `1_Install_Dependencies.bat` once, then double-click `Avvia_BagBridge_Windows.bat`)*.

> **Zero-dependency macOS bundles:** Starting with `v2.22.1`, both macOS `.dmg` installers bundle a standalone **CPython 3.11** runtime (PSF-2.0) — no Python, Homebrew, or Xcode Command Line Tools required.
> **macOS Gatekeeper first-launch note:** Because this open-source beta is ad-hoc signed (not yet Apple-notarized), if macOS reports that `BagBridge.app` cannot be verified or appears damaged after dragging it to `Applications`, run once in Terminal:
> ```bash
> xattr -cr /Applications/BagBridge.app
> ```

### Running from Source

#### 1. Clone the repository
```bash
git clone https://github.com/EmilianoBarbieri/BagBridge.git
cd BagBridge
```

#### 2. Download the open-source AI models *(optional, for offline AI masking)*
```bash
python3 scripts/download_models.py
```

#### 3. Launch BagBridge
- **macOS** *(zero pip dependencies required — runs on stock `/usr/bin/python3`)*:
  ```bash
  python3 app/app.py
  ```
  To compile the native macOS helpers (`BagBridgeRaw`, `BagBridgeTether`, `BagBridgeAI`) and `.app`/`.dmg` bundles, see `app/native/` and `scripts/build_macos.py`.

- **Windows 11** *(Python 3.11+ 64-bit)*:
  ```powershell
  pip install -r scripts/requirements-windows.txt
  python app\app.py
  ```
  Or double-click `windows\Avvia_BagBridge_Windows.bat`.

---

## Open Source & Licenses

Every component in BagBridge is 100% open source and commercially permissive:
- **BagBridge source code**: [MIT License](LICENSE)
- **ICC Color Profiles** (`app/icc/*.icc`): **CC0 1.0 Public Domain** (generated mathematically from public IEC/ISO/SMPTE specs)
- **AI Models**: **BiRefNet Lite FP32** (MIT), **Meta SAM ViT-B** (Apache-2.0), **SkySeg U²-Net** (Apache-2.0), **ONNX Runtime** (MIT)

See [OPEN_SOURCE_LICENSES.md](OPEN_SOURCE_LICENSES.md) for the complete license audit.

---

## License

Released under the [MIT License](LICENSE). Built by **Emiliano Barbieri**.
