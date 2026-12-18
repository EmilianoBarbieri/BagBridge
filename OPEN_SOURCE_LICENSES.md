# Licenze Open Source & Verifica Pubblicazione GitHub — BagBridge

Questo documento certifica la licenza open-source di **tutti i componenti** inclusi in BagBridge per una pubblicazione pulita e conforme su GitHub.

| Componente | Uso in BagBridge | Licenza | Note GitHub |
| :--- | :--- | :--- | :--- |
| **Codice sorgente BagBridge** (`*.py`, `*.js`, `*.html`, `*.css`, `native/*.mm`) | Intera applicazione, motore GPU WebGL, parser RAW/MakerNotes, writer TIFF/PSD/PSB | **Tuo codice** (consigliato **MIT** o **Apache-2.0**) | 100% originale, pronto per repo pubblico |
| **Profili ICC (`app/icc/*.icc`)** | Spazi colore sRGB, Adobe RGB (1998) Compatibile, Display P3 | **CC0 1.0 / Public Domain** | Generati matematicamente da specifiche pubbliche IEC/ISO/SMPTE, zero byte proprietari Apple/Adobe |
| **Database Profili Ottici Lensfun (`app/lensfun_db.json`)** | 827 profili misurati in laboratorio per distorsione, vignettatura e aberrazione cromatica (Nikon, Canon, Sony, Fujifilm, Sigma, Tamron, Viltrox, Zeiss, Samyang, Tokina, Voigtländer) | **CC-BY-SA-3.0** (`github.com/lensfun/lensfun`) | Open source con attribuzione, 100% compatibile con distribuzione pubblica GitHub |
| **Microsoft ONNX Runtime** (`libonnxruntime` / `onnxruntime-directml`) | Motore inferenza AI nativo 64-bit CPU/DirectML | **MIT License** | Commerciale & Open Source friendly |
| **BiRefNet FP32 1024px** (`birefnet.onnx`) | Maschere AI Soggetto / Sfondo alta precisione | **MIT License** | Miglior modello open-source MIT (evitato RMBG-2.0 perché CC-BY-NC non commerciale!) |
| **Meta SAM ViT-B** (`sam_encoder.onnx`, `sam_decoder.onnx`) | `⬚ Trova Oggetto AI` (box & click prompt) | **Apache-2.0 License** | Commerciale & Open Source friendly |
| **SkySeg U²-Net** (`skyseg.onnx`) | Maschera AI Cielo neurale | **Apache-2.0 License** | Commerciale & Open Source friendly |
| **Pillow** *(macOS & Windows)* | Decodifica/encoding immagini & profili ICC | **MIT-CMU License** | Integrato nei bundle standalone (non committato in git) |
| **NumPy** *(macOS & Windows)* | Elaborazione array RAW / AI | **BSD-3-Clause** | Integrato nei bundle standalone |
| **rawpy / LibRaw** *(macOS ARM/Intel & Windows)* | Motore unificato di demosaicizzazione Camera RAW (Markesteijn 3-pass X-Trans + DCB Bayer) | **MIT / LGPL-2.1** | Integrato nei bundle standalone su tutte e 3 le piattaforme |
| **Apple Vision / ColorSync / WebKit** *(macOS)* | API di sistema macOS | Framework di sistema OS | Linkati dinamicamente a runtime (non redistribuiti) |

## Nota tecnica per la pubblicazione su GitHub
- **File > 100 MB**: GitHub non permette file singoli oltre `100 MB` nei commit Git. I modelli `.onnx` (`birefnet.onnx`, `sam_encoder.onnx`, `skyseg.onnx`) e gli installer `.dmg` / `.exe` vanno esclusi via `.gitignore` e caricati comodamente come asset nelle **GitHub Releases** (che supportano fino a `2 GB` per file), insieme a uno script `download_models.py` per chi compila dai sorgenti!

### Bundled Python Runtime (macOS DMG & Windows 11 Standalone / MSIX)
- **CPython 3.11 (`astral-sh/python-build-standalone`)**: **PSF License Version 2.0** (100% open source, commercially permissive) — bundled in isolated mode (`-s`) inside `BagBridge.app/Contents/Resources/python/` on macOS and `python/` on Windows 11 so users need zero system Python, Homebrew, Xcode Command Line Tools, or `pip` setup installed.
