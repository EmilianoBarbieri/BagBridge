# BagBridge 3 — componenti open source

BagBridge è distribuito con licenza MIT (vedi `LICENSE`). Questo elenco riporta i componenti di terze parti inclusi
nei pacchetti della versione 3.0.0 (DMG Mac Apple Silicon, DMG Mac Intel, zip Windows) o usati come riferimento.
Ogni componente ha una licenza open che ne permette uso, modifica e ridistribuzione, anche commerciale.
I testi completi delle licenze sono inclusi nei pacchetti, accanto a ciascun componente (cartelle `*.dist-info`,
`LICENSE.txt` di Python, `README_*.md` dei modelli in `src/models`).

Controllato il 2026-12-23 (fase 8).

## Programma e librerie

| Componente | Versione | Uso | Licenza | Note |
|---|---|---|---|---|
| CPython | 3.12.16 | interprete incluso nei pacchetti | PSF License 2.0 | Python Software Foundation; `python/lib/python3.12/LICENSE.txt` (Mac), `python/LICENSE.txt` (Windows) |
| python-build-standalone | 20261215 | distribuzione di CPython autonoma e spostabile | MPL 2.0 (script di build); le librerie incluse hanno le loro licenze (OpenSSL Apache 2.0, SQLite pubblico dominio, zlib, libffi MIT, mpdecimal BSD, expat MIT, bzip2, xz) | Astral / Gregory Szorc |
| NumPy | 2.5.5 | calcolo sulle immagini | BSD 3-Clause | su Windows e Mac Intel include OpenBLAS (BSD 3-Clause) e il runtime gfortran (GPL 3 con GCC Runtime Library Exception) |
| Pillow | 13.0.0 | lettura e scrittura immagini | MIT-CMU (HPND) | include libjpeg-turbo, libpng, libtiff, libwebp, openjpeg, LittleCMS, FreeType, HarfBuzz, zlib, con le rispettive licenze open in `pillow-*.dist-info/licenses` |
| WebView2 SDK (`Microsoft.Web.WebView2.*.dll`, `WebView2Loader.dll`) | 1.0.4443.33 | finestra dell'app su Windows | BSD 3-Clause | Microsoft; `LICENSE_WebView2.txt`. Il motore (WebView2 Runtime) fa parte di Windows e non è incluso nei pacchetti |
| rawpy | 0.28.0 (Mac Intel: 0.25.1) | lettura RAW | MIT | |
| LibRaw (dentro rawpy) | 0.22 (Mac Intel: 0.21) | decodifica dei file RAW | LGPL 2.1 oppure CDDL 1.0 (a scelta) | `rawpy-*.dist-info/licenses/LICENSE.LibRaw`; libreria non modificata |
| ONNX Runtime (`onnxruntime`) | 1.32.0 (Mac Intel: 1.19.2) | esecuzione dei modelli AI su CPU | MIT | Microsoft. Su Windows si usa la versione CPU: quella DirectML includerebbe `DirectML.dll`, che non è open source |
| protobuf | 7.37.1 | dipendenza di ONNX Runtime | BSD 3-Clause | Google |
| FlatBuffers | 26.12.11 | dipendenza di ONNX Runtime | Apache 2.0 | Google |
| packaging | 26.4 | dipendenza di ONNX Runtime | Apache 2.0 oppure BSD 2-Clause | PyPA |
| coloredlogs, humanfriendly | 15.0.1, 10.1 | dipendenze di ONNX Runtime 1.19 (solo Mac Intel) | MIT | Peter Odding |
| comtypes | 1.5.1 | tethering su Windows (Windows Portable Devices) | MIT | solo pacchetto Windows |

## Modelli AI (inclusi, funzionano offline)

| Modello | File | Uso | Licenza | Note |
|---|---|---|---|---|
| BiRefNet lite, export ONNX `onnx-community/BiRefNet_lite-ONNX` | `birefnet_lite.onnx` | maschera soggetto/sfondo | MIT | modello di ZhengPeng7/BiRefNet |
| Depth Anything V2 Small, export ONNX `onnx-community/depth-anything-v2-small` | `depth_anything_v2_small.onnx` | maschera per profondità | Apache 2.0 | solo la versione Small è Apache (Base e Large non sono commerciali: non usarle) |
| SAM 2.1 hiera tiny, export ONNX `onnx-community/sam2.1-hiera-tiny-ONNX` | `vision_encoder.onnx`, `prompt_encoder_mask_decoder.onnx` | selezione oggetto con un clic | Apache 2.0 | Meta Segment Anything 2 |
| Sky segmentation (U²-Net), export ONNX `JianyuanWang/skyseg` | `skyseg_int8.onnx` | maschera cielo | MIT | quantizzato int8 (pesi dinamici) per BagBridge; pesi di xiongzhu666 (Sky-Segmentation-and-Post-processing), architettura U²-Net di Qin et al. |
| YuNet (OpenCV Zoo `opencv/face_detection_yunet`) | `face_detection_yunet_2023mar.onnx` | rilevamento dei volti (maschera volti, con SAM 2.1) | MIT | Shiqi Yu |
| RT-DETR r18vd, export ONNX quantizzato `onnx-community/rtdetr_r18vd` | `rtdetr_r18vd_quantized.onnx` | rilevamento delle persone (maschera persone, con SAM 2.1) | Apache 2.0 | pesi `PekingU/rtdetr_r18vd` (dataset COCO, annotazioni CC-BY 4.0) |

## Dati

| Componente | Uso | Licenza | Note |
|---|---|---|---|
| Database Lensfun (dati derivati, `src/bbc/data/lensfun_db.json`) | profili di correzione obiettivo | CC-BY-SA 3.0 | attribuzione in `src/bbc/data/LENSFUN_NOTICE.md`; il file derivato resta CC-BY-SA |
| Simulazioni pellicola e profili | look di sviluppo | MIT (parte di BagBridge) | nomi propri, nessun marchio registrato |

## Riferimenti (nessun codice copiato)

| Progetto | Uso | Licenza | Note |
|---|---|---|---|
| Sony-PMCA-RE | sequenza dei comandi WPD del trasporto Windows, codice riscritto | MIT | © ma1co; citato in `src/bbc/engines/ptp/transport_wpd.py` |
| libgphoto2 | documentazione dei codici PTP dei produttori | LGPL 2.1 | solo consultazione; nessun codice copiato in `src/bbc/engines/ptp/` |

## Componenti di sistema (non ridistribuiti)

Su macOS l'app usa i framework di Apple WebKit (finestra) e ImageCaptureCore (tethering, tramite `bbc-ptp`); su Windows
usa Windows Portable Devices e Microsoft Edge o Google Chrome già installati. Fanno parte del sistema operativo o dei
browser e non sono inclusi nei pacchetti.
