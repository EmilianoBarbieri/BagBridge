<div align="center">
  <img src="docs/icon_512.png" alt="BagBridge Icon" width="120" height="120" />
  <h1>BagBridge</h1>
  <p><strong>By a photographer, for photographers.</strong></p>
  <p>Catalog-Free RAW Developer, Visual Asset Manager, Offline AI Masking &amp; Native USB PTP Tethering Studio</p>
  <p><em>Da un fotografo per fotografi — Sviluppo RAW GPU non distruttivo, DAM visivo, Maschere AI 100% offline e Tethering USB PTP, 100% Open Source</em></p>

  <p>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Mac_ARM_v2.26.0_beta.dmg"><img src="https://img.shields.io/badge/Download-Mac%20ARM64%20%28Most%20Stable%29-10B981?style=for-the-badge&logo=apple" alt="Download Mac ARM64" /></a>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Mac_INTEL_v2.26.0_beta.dmg"><img src="https://img.shields.io/badge/Download-Mac%20Intel%20%28Early%20Beta%29-F59E0B?style=for-the-badge&logo=apple" alt="Download Mac Intel" /></a>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Windows_11_v2.26.0_Standalone.zip"><img src="https://img.shields.io/badge/Download-Windows%2011%20Standalone%20ZIP-0EA5E9?style=for-the-badge&logo=windows" alt="Download Windows 11 Standalone ZIP" /></a>
  </p>
  <p>
    <a href="https://emilianobarbieri.github.io/BagBridge/"><img src="https://img.shields.io/badge/Website-GitHub%20Pages-0EA5E9?style=for-the-badge" alt="Website" /></a>
    <a href="https://github.com/EmilianoBarbieri/BagBridge/releases"><img src="https://img.shields.io/badge/Releases-v2.26.0--beta-3B82F6?style=for-the-badge" alt="Releases" /></a>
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

| Platform | Status | Direct Download (`v2.26.0-beta`) | Notes |
|---|---|---|---|
| **macOS Apple Silicon (`arm64`)** | **Most Stable (Recommended)** | [**`BagBridge_Mac_ARM_v2.26.0_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Mac_ARM_v2.26.0_beta.dmg) *(448.5 MB)* | Primary development and daily field-testing platform. Self-contained `.dmg` with **Virtual Copies**, **Multi-Step AI Find Object**, **2048×2048 AI/Pen Masks**, **Unified LibRaw 0.22.2** + CoreImage toggle, Tether, bundled CPython 3.11, 827 Lensfun profiles & ONNX models. |
| **macOS Intel (`x86_64`, macOS 12+)** | **Early Beta** | [**`BagBridge_Mac_INTEL_v2.26.0_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Mac_INTEL_v2.26.0_beta.dmg) *(457.3 MB)* | Earlier stage of development with less field testing than Apple Silicon. Self-contained `x86_64` `.dmg` with **Virtual Copies**, **Multi-Step AI Find Object**, **Unified LibRaw 0.21.4** + CoreImage toggle, **2048×2048 AI/Pen Masks** & bundled CPython 3.11 for WebGL 1.0 workstations. |
| **Windows 11 (`x64`)** | **Beta (All-in-One Standalone)** | [**`BagBridge_Windows_11_v2.26.0_Standalone.zip`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Windows_11_v2.26.0_Standalone.zip) *(570.6 MB)* | **Zero setup required!** Fixed startup `127.0.0.1` connection reliability (Edge Startup Boost watchdog + `/api/health`). Native `BagBridge.exe` with bundled CPython 3.11, **Virtual Copies**, **Multi-Step AI Find Object**, **Unified LibRaw 0.22.2**, **2048×2048 AI/Pen Masks**, DirectML GPU AI, 827 Lensfun profiles & all 4 offline ONNX models. |

---

## Key Features

### 1. Visual Library, Virtual Copies & Portable Sessions
- **Folder-First DAM (No Database Catalog)**: Browse local drives, external volumes, and NAS/SMB folders instantly with **edge-to-edge full-box Library Grid previews** (`10%–100%` monotonic zoom up to 2–3 large 720px cards per row, `Fill / Fit` toggle, `Ctrl/Cmd + Wheel` icon scaling with UI zoom disabled, high-contrast studio selection frames), filmstrip, list, and side-by-side comparison views.
- **Sidecar-Only Virtual Copies (`Cmd/Ctrl + '`)**: Create unlimited non-destructive Virtual Copies (clone current edits + 2048px masks, or start clean from the original) with **zero duplicate RAW disk space**, independent ratings/color labels/develop adjustments, portable `.vcN.bagdev.json` sidecars across Mac & Windows, and side-by-side comparison against the Master shot.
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
- **Unified Full-Resolution RAW Engine Across Mac & Windows (LibRaw + macOS CoreImage Toggle)**: **LibRaw (`rawpy`)** is now the unified default RAW demosaicing engine across **macOS ARM64, macOS Intel, and Windows 11** — delivering identical color matrices, highlight blend, **Markesteijn 3-pass + median pass** on 6×6 Fuji X-Trans sensors, **DCB** on Bayer sensors, and 1:1 uncorrected sensor geometry for Lensfun profiles on every machine. On macOS, a dedicated **RAW Engine** toggle inside *Base Characteristics* lets you switch anytime between **LibRaw (Unified)** and **macOS CoreImage (Metal GPU)** (with automatic CoreImage fallback for Apple ProRAW).
- **GPU Noise Reduction (Luminance & Chroma Denoise)**: Real-time edge-preserving bilateral YCbCr luminance & color noise reduction (`Luminance`, `Luma Detail`, `Color (Chroma)`, `Color Detail`) running before sharpening on both global edits and local masked layers.
- **Instant Undo / Redo & Collapsible Edit History**: Zero-lag `Cmd/Ctrl+Z` & `Cmd/Ctrl+Shift+Z` / `Ctrl+Y` (native menu + slider-safe shortcuts, skipping full base re-uploads when geometry is unchanged), prominent studio curved Undo/Redo arrows, and a collapsible/resizable **Edit History** drawer right inside the Develop left column.
- **Interactive Zoom Pointer & Library Quick-Preview Zoom/Pan**: Visual Zoom Pointer tool (`Z`, click / Alt+click / scrubby drag) alongside the continuous zoom slider, plus full smooth Zoom & Pan (wheel, slider, scrubby zoom, drag-to-pan, double-click 100%) inside the Library Lightbox preview.
- **Unlimited 2048×2048 Adjustment Layers, Bézier Pen Tool & Saved Vector Paths**:
  - **Interactive Bézier Pen Tool (`P`)**: Draw sharp corners, smooth cubic Bézier curves, `Alt+Drag` broken handles, click-to-insert nodes (De Casteljau subdivision), live **4× precision loupe**, multiple named vector paths saved non-destructively in `.bagdev.json`, and 1-click conversion to **2048×2048** layer masks (`Replace / Add / Subtract / Intersect`, `Invert`, `Feather px`, plus optional **2048px RGB Auto-Refine**).
  - **2048×2048 Ultra-Sharp Masks**: Linear & radial gradients, Luma Range, Color Range mask selection, Mask Brush/Eraser with **2048px Auto-Mask RGB**, right-click brush popover, keyboard shortcuts (`[` / `]`, `Shift + [` / `]`, `Ctrl+Opt+Drag` / `Alt+Right-Drag`), and `M` mask overlay toggle.
- **100% Offline AI Masking + 2048px Fast RGB Guided Matting (MIT / Apache-2.0)**:
  - **Subject / Background** (`BiRefNet FP32` · MIT)
  - **Multi-Step Find Object AI (`+ Add` / `− Subtract` / `∩ Intersect`)** (`Meta SAM ViT-B` · Apache-2.0): Build complex masks step-by-step across multiple parts of an object or scene (hold `Shift` to add, `Alt` to subtract, `Esc` when done) with per-step Undo!
  - **Sky Mask** (`SkySeg U²-Net` · Apache-2.0)
  - **2048×2048 Fast Color Guided Matting (He & Sun)** + native **2048px Apple Vision Neural Engine** on macOS / DirectML GPU acceleration on Windows.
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
  - **827+ Lensfun Optical Profiles** (`lensfun_db.json`, CC-BY-SA-3.0) covering **Nikon (F/Z)**, **Canon (EF/EF-S/EF-M/RF)**, **Sony (FE/E/A)**, **Fujifilm (XF/XC/GF)**, **Sigma**, **Tamron**, **Viltrox**, **Zeiss**, **Samyang**, **Tokina**, and **Voigtländer** — with searchable dropdown, EXIF auto-match, and physically calibrated `poly3` distortion (zero black borders), sub-pixel lateral CA, and smooth optical vignette recovery.
- **Modular Studio Workspace, Bilingual UI (`EN | IT`) & 3 Themes**:
  - **English-first interface** with live top-bar **`EN | IT`** instant language switch (`ui/i18n.js`)
  - **Full Black OLED** (`#000000`), **Cool Studio Gray**, and **Light** themes
  - **Pinned-by-Default Scopes & Layers**: Histogram/Exposure (#1) and Layers & Masks (#2) stay at the top of every tool column and category tab across Develop and Tether by default so exposure and active layer selection are always visible — while remaining 100% freely draggable and reorderable!
  - **Full Workspace Manager (`Workspace ▾`)**: Set any customized layout as your **Startup Workspace**, **Save / Load** named studio workspaces, **Export & Import** portable **`.bagworkspace.json`** files across macOS and Windows workstations, or **Reset to Default Workspace** in 1 click.
  - Always-draggable tool panels via visible 6-dot tactile grip handles (drag directly to reorder across columns with live cyan insertion bar, detach to float on canvas, or redock to original slot), reorderable category tabs, and multi-image **Side-by-Side Compare** view.

### 3. Native USB PTP Tethering & Live View
- **Native USB PTP Engine (`BagBridgeTether`)**: Direct USB camera control via `ImageCaptureCore.framework` on macOS (verified live on Sony Alpha `ILCE-7RM2` with full 42 MP `.ARW` transfer; supports Sony, Nikon, Canon EOS, Fujifilm) + universal **Hot Folder** fallback on macOS & Windows.
- **Live View Studio Monitor**: Wide, drag-resizable Camera & Live View side panels (double-click handle to reset), MJPEG live stream with real-time Exposure Histogram & EV Meter, interactive Camera LCD, searchable remote camera settings, focus stepper, colored vector grid, Live Focus Mask, drag-and-drop **Overlay Reference** alignment, custom shoot destination folder, and global **`Cmd+K` / `Ctrl+K`** remote shutter.
- **Next Capture Adjustments**: Automatically clones adjustments & layer masks from the last shot, active Develop photo, or clipboard onto every incoming tethered frame (strictly Sidecar-Only).

---

## Quick Start

### Prebuilt Installers (Direct Downloads · `v2.26.0-beta`)
Download directly below or browse the **[Releases](https://github.com/EmilianoBarbieri/BagBridge/releases)** page:
- **macOS Apple Silicon (`arm64`) — Most Stable**: [**`BagBridge_Mac_ARM_v2.26.0_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Mac_ARM_v2.26.0_beta.dmg) *(448.5 MB · self-contained `.app` bundle with Virtual Copies, Multi-Step AI Find Object, 2048px AI/Pen masks, Unified LibRaw 0.22.2 + CoreImage toggle, CPython 3.11 & 827 Lensfun profiles)*
- **macOS Intel (`x86_64`, macOS 12+) — Early Beta**: [**`BagBridge_Mac_INTEL_v2.26.0_beta.dmg`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Mac_INTEL_v2.26.0_beta.dmg) *(457.3 MB · self-contained `x86_64` bundle with Virtual Copies, Multi-Step AI Find Object, 2048px AI/Pen masks, Unified LibRaw 0.21.4 + CoreImage toggle & CPython 3.11)*
- **Windows 11 (`x64`) — All-in-One Standalone**: [**`BagBridge_Windows_11_v2.26.0_Standalone.zip`**](https://github.com/EmilianoBarbieri/BagBridge/releases/download/v2.26.0-beta/BagBridge_Windows_11_v2.26.0_Standalone.zip) *(570.6 MB · fixed `127.0.0.1` startup reliability · extract anywhere and double-click `BagBridge.exe`)*

> **Zero-dependency bundles on macOS & Windows:** Both macOS `.dmg` installers and the Windows 11 Standalone ZIP bundle an isolated **CPython 3.11** runtime (PSF-2.0) — no system Python, Homebrew, Xcode Command Line Tools, or `pip` setup required.
> **macOS Gatekeeper first-launch note:** Because this open-source beta is ad-hoc signed (not yet Apple-notarized), if macOS reports that `BagBridge.app` cannot be verified or appears damaged after dragging it to `Applications`, run once in Terminal:
> ```bash
> xattr -cr /Applications/BagBridge.app
> ```

> **Windows 11 Smart App Control note:** Because the GitHub ZIP contains an unsigned `BagBridge.exe`, Windows 11 systems with *Smart App Control* set to Enforced may block `BagBridge.exe`. While the official Microsoft Store release (`9NL5H0NXS5MK`) is in review, you can run BagBridge cleanly under Smart App Control by installing signed Python 3.11+ from the Microsoft Store or python.org and running `python app\app.py` (see *Running from Source* below).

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
- **Lens Optical Database** (`app/lensfun_db.json`): **Lensfun Database (CC-BY-SA-3.0)** (827 laboratory-measured optical lens profiles)
- **ICC Color Profiles** (`app/icc/*.icc`): **CC0 1.0 Public Domain** (generated mathematically from public IEC/ISO/SMPTE specs)
- **AI Models**: **BiRefNet Lite FP32** (MIT), **Meta SAM ViT-B** (Apache-2.0), **SkySeg U²-Net** (Apache-2.0), **ONNX Runtime** (MIT)

See [OPEN_SOURCE_LICENSES.md](OPEN_SOURCE_LICENSES.md) for the complete license audit.

---

## License

Released under the [MIT License](LICENSE). Built by **Emiliano Barbieri**.
