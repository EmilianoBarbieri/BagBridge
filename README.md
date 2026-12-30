# BagBridge 3

**Da un fotografo per fotografi.** Libreria delle foto senza catalogo, sviluppo RAW non distruttivo a 16 bit sulla GPU,
maschere AI offline e tethering USB per Fujifilm, Nikon, Canon e Sony. Mac (Apple Silicon e Intel) e Windows.
100% open source.

*By a photographer, for photographers: catalogue-free photo library, non-destructive 16-bit GPU RAW development,
offline AI masks and USB tethering for Fujifilm, Nikon, Canon and Sony, on Mac and Windows. Fully open source.*

## Download
I pacchetti pronti (Python e modelli AI inclusi, nessuna installazione aggiuntiva) sono nella pagina
[Releases](https://github.com/EmilianoBarbieri/BagBridge/releases):

| File | Sistema |
|---|---|
| `BagBridge_Mac_ARM_v3.0.0.dmg` | Mac Apple Silicon, macOS 14+ |
| `BagBridge_Mac_INTEL_v3.0.0.dmg` | Mac Intel, macOS 11+ (anche Mac Pro 2013) |
| `BagBridge_Setup_x64_v3.0.0.exe` | Windows 10/11, 64 bit (installer) |

Istruzioni per l'uso, il primo avvio e il tethering: [LEGGIMI.md](LEGGIMI.md).

## Sostieni BagBridge · Support
BagBridge è gratuito e open source. Se ti è utile, puoi sostenerne lo sviluppo con una donazione (importo libero):
*BagBridge is free and open source. If you find it useful, you can support its development with a donation (any amount):*

[![Dona con PayPal · Donate with PayPal](https://img.shields.io/badge/PayPal-Dona%20%C2%B7%20Donate-0070ba?logo=paypal&logoColor=white)](https://www.paypal.com/donate/?business=BDAQVYDHMKLU8&no_recurring=0&currency_code=EUR)

Nell'app: il cuore ♥ in alto a destra, oppure Impostazioni → Sostieni BagBridge.

## Dal sorgente
```
python3 -m pip install -r requirements.txt        # Windows: requirements-windows.txt
python3 src/app.py                                # apre l'interfaccia in Chrome/Edge in modalità app
```
I modelli AI non sono nel repository: la cartella `src/models` si ottiene dai pacchetti della release.
Pacchetti: `python3 scripts/build_release.py` su un Mac (vedi l'intestazione dello script).

## Struttura
- `src/app.py`, `src/bbc/` — server locale a moduli (Libreria, Sviluppo, AI, Cattura) e motori
- `src/ui/` — interfaccia web (moduli ES, nessuna compilazione)
- `src/bbc/engines/ptp/` — tethering PTP comune; trasporti macOS (ImageCaptureCore, `native/mac/bbc_ptp.m`) e Windows (WPD)
- `src/tools/tether_probe.py` — prova del tethering con registro dettagliato
- `native/mac/` — finestra macOS (WKWebView) e programma PTP

## Licenza
MIT (vedi [LICENSE](LICENSE)). Componenti di terze parti e relative licenze: [OPEN_SOURCE_LICENSES.md](OPEN_SOURCE_LICENSES.md).
