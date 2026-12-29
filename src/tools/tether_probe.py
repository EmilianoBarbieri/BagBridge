#!/usr/bin/env python3
"""BagBridge 3 — prova del tethering con una fotocamera vera (Windows WPD e Mac), scritto da Claude.

Elenca i dispositivi, collega la fotocamera, legge le informazioni e le impostazioni, prova a cambiare un'impostazione
(e la rimette com'era), scatta e scarica, aspetta uno scatto dal pulsante della fotocamera, prova il Live View.
Ogni passo è indipendente: se uno fallisce, il registro annota l'errore completo e la prova continua.

Risultato: una cartella sulla Scrivania, `BagBridge_prova_tethering_<data>`, con `registro.txt` (da inviare a Claude),
i file scaricati e un fotogramma del Live View.

Uso:  python tools/tether_probe.py              (interattivo: chiede prima di scattare)
      python tools/tether_probe.py --auto       (nessuno scatto, nessuna modifica: solo lettura)
      python tools/tether_probe.py --camera 2   (sceglie la seconda fotocamera dell'elenco)
"""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import platform
import sys
import time
import traceback
from pathlib import Path

SRC = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SRC))
os.environ.setdefault("BBC_WPD_TRACE", "1")          # every PTP operation in the log (Windows)

from bbc.engines.ptp import camera as drivers           # noqa: E402

LOG = logging.getLogger("probe")
RESULTS: list[tuple[str, str, str]] = []                # (step, OK/ERRORE/SALTATO, note)


def setup(out: Path):
    out.mkdir(parents=True, exist_ok=True)
    fmt = logging.Formatter("%(asctime)s.%(msecs)03d %(levelname)-5s %(name)s: %(message)s", "%H:%M:%S")
    fh = logging.FileHandler(out / "registro.txt", encoding="utf-8")
    fh.setFormatter(fmt)
    fh.setLevel(logging.DEBUG)
    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(logging.Formatter("%(message)s"))
    sh.setLevel(logging.INFO)
    root = logging.getLogger()
    root.setLevel(logging.DEBUG)
    root.addHandler(fh)
    root.addHandler(sh)


def step(name: str):
    """Decorator: run a step, log its duration and any exception with the full traceback, never stop the probe."""
    def wrap(fn):
        def run(*a, **k):
            LOG.info("")
            LOG.info("=== %s ===", name)
            t0 = time.perf_counter()
            try:
                note = fn(*a, **k)
                status = "SALTATO" if note == "SALTATO" else "OK"
                text = "" if status == "SALTATO" or not isinstance(note, str) else note
                RESULTS.append((name, status, text))
                LOG.info("--- %s: %s (%.1f s) %s", name, status, time.perf_counter() - t0, text)
                return note
            except Exception as e:  # noqa: BLE001
                LOG.error("--- %s: ERRORE dopo %.1f s: %s: %s", name, time.perf_counter() - t0, type(e).__name__, e)
                LOG.debug("%s", traceback.format_exc())
                RESULTS.append((name, "ERRORE", f"{type(e).__name__}: {e}"))
                return None
        return run
    return wrap


def ask(msg: str, auto: bool) -> bool:
    if auto:
        return False
    try:
        return input(f"\n>>> {msg} [Invio = sì, n = salta] ").strip().lower() not in ("n", "no")
    except EOFError:
        return False


class _Sim:
    """Simulated cameras (--sim sony,nikon,canon,fuji): tries the probe itself without hardware."""
    def __init__(self, brands):
        from bbc.engines.ptp import sim
        self.sim, self.brands = sim, brands

    def list_cameras(self):
        return [{"id": f"sim:{b}", "name": f"{b} (simulata)", "brand": b, "transport": "sim"} for b in self.brands]

    def open_camera(self, cam_id, brand="generic"):
        return self.sim.SimTransport(cam_id.split(":", 1)[1])


SIM: list[str] = []


def transport_module():
    if SIM:
        return _Sim(SIM)
    if sys.platform == "win32":
        from bbc.engines.ptp import transport_wpd as t
    elif sys.platform == "darwin":
        from bbc.engines.ptp import transport_mac as t
    else:
        raise RuntimeError("Sistema non supportato: " + sys.platform)
    return t


@step("Ambiente")
def env():
    LOG.info("Sistema: %s %s (%s), %s", platform.system(), platform.release(), platform.version(), platform.machine())
    LOG.info("Python: %s (%s) in %s", sys.version.split()[0], platform.architecture()[0], sys.executable)
    if sys.platform == "win32":
        try:
            import comtypes
            LOG.info("comtypes: %s", getattr(comtypes, "__version__", "?"))
        except ImportError as e:
            raise RuntimeError("comtypes non installato: il tethering su Windows non può funzionare") from e
    else:
        from bbc.engines.ptp import transport_mac
        LOG.info("programma bbc-ptp: %s", transport_mac.helper_path())
    return platform.platform()


@step("Elenco dispositivi")
def devices(tm):
    if hasattr(tm, "list_devices_raw"):
        raw = tm.list_devices_raw()
        LOG.info("Dispositivi WPD: %d", len(raw))
        for d in raw:
            LOG.info("  - %s | produttore %r | VID %04X PID %04X | %s", d["name"], d["manufacturer"], d["vid"], d["pid"], d["pnp"])
    cams = tm.list_cameras()
    LOG.info("Fotocamere riconosciute: %d", len(cams))
    for i, c in enumerate(cams, 1):
        LOG.info("  %d. %s (marca: %s) id=%s", i, c["name"], c["brand"], c["id"])
    if not cams:
        raise RuntimeError("Nessuna fotocamera trovata. Controlla: cavo USB dati, fotocamera accesa, modalità USB "
                           "(Fuji: «Scatto USB tethering AUTO»; Sony: «PC remoto»; Nikon/Canon: nessuna impostazione), "
                           "nessun altro programma aperto (Foto, Lightroom, EOS Utility...)")
    return cams


@step("Collegamento")
def connect(tm, cam_info):
    t0 = time.perf_counter()
    if sys.platform == "win32" or SIM:
        t = tm.open_camera(cam_info["id"], cam_info["brand"])
    else:
        t = tm.open_camera(cam_info["id"])
    LOG.info("Trasporto aperto in %.2f s", time.perf_counter() - t0)
    cam = drivers.make(cam_info["brand"], t)
    t0 = time.perf_counter()
    cam.connect()
    i = cam.info
    LOG.info("Driver: %s; connect() in %.2f s", type(cam).__name__, time.perf_counter() - t0)
    LOG.info("Modello: %s | produttore: %s | seriale: %s | estensione 0x%08X", i.model, i.manufacturer, i.serial, i.vendor_ext)
    LOG.info("Operazioni (%d): %s", len(i.ops), " ".join(f"{o:04X}" for o in sorted(i.ops)))
    LOG.info("Eventi (%d): %s", len(i.events), " ".join(f"{o:04X}" for o in sorted(i.events)))
    LOG.info("Proprietà (%d): %s", len(i.props), " ".join(f"{o:04X}" for o in sorted(i.props)))
    LOG.info("Oggetti già presenti: %d", len(cam._known))
    return t, cam


@step("Lettura impostazioni")
def read_props(cam):
    t0 = time.perf_counter()
    ps = cam.props()
    LOG.info("props() in %.2f s", time.perf_counter() - t0)
    for p in ps:
        LOG.info("  %-8s = %-10s raw=%-10s scrivibile=%s scelte=%d", p["key"], p["display"], p["value"], p["writable"],
                 len(p["choices"]))
    if not ps:
        raise RuntimeError("Nessuna impostazione letta")
    return f"{len(ps)} impostazioni"


@step("Modifica impostazione (ISO o compensazione, poi ripristino)")
def change_prop(cam, auto):
    ps = {p["key"]: p for p in cam.props()}
    p = next((ps[k] for k in ("iso", "ec") if k in ps and ps[k]["writable"] and len(ps[k]["choices"]) > 1), None)
    if not p:
        return "SALTATO"
    if not ask(f"Cambio {p['key']} da {p['display']} al valore successivo e poi lo rimetto com'era. Procedo?", auto):
        return "SALTATO"
    raws = [c["value"] if isinstance(c, dict) else c for c in p["choices"]]
    old = p["value"]
    idx = raws.index(old) if old in raws else 0
    new = raws[idx + 1] if idx + 1 < len(raws) else raws[idx - 1]
    LOG.info("Valore attuale %s (raw %s), imposto raw %s", p["display"], old, new)
    cam.set_prop(p["key"], new)
    time.sleep(1.0)
    now = {q["key"]: q for q in cam.props()}[p["key"]]
    LOG.info("Letto dopo la modifica: %s (raw %s)", now["display"], now["value"])
    cam.set_prop(p["key"], old)
    time.sleep(1.0)
    back = {q["key"]: q for q in cam.props()}[p["key"]]
    LOG.info("Letto dopo il ripristino: %s (raw %s)", back["display"], back["value"])
    if now["value"] == old:
        raise RuntimeError("La fotocamera non ha accettato il nuovo valore")
    if back["value"] != old:
        raise RuntimeError(f"Ripristino non riuscito: ora {back['display']}, prima {p['display']}. Rimettilo a mano.")
    return f"{p['display']} → {now['display']} → {back['display']}"


def wait_files(cam, out: Path, seconds: float) -> list[str]:
    files, end, last_scan = [], time.time() + seconds, 0.0
    while time.time() < end and not files:
        refs = cam.poll()
        how = "evento"
        if not refs and time.time() - last_scan > 2.0:
            last_scan = time.time()
            refs, how = cam.scan(), "confronto elenco"
        for ref in refs:
            t0 = time.perf_counter()
            name, data = cam.download(ref)
            dt_s = time.perf_counter() - t0
            if not data:
                continue
            f = out / (name or f"file_{ref}")
            f.write_bytes(data)
            LOG.info("Scaricato %s (%s): %.1f MB in %.2f s = %.1f MB/s", f.name, how, len(data) / 1e6, dt_s,
                     len(data) / 1e6 / max(dt_s, 1e-3))
            files.append(f.name)
        if files:
            time.sleep(0.5)                                  # RAW+JPEG: second file of the pair
            for ref in cam.poll():
                name, data = cam.download(ref)
                if data:
                    (out / name).write_bytes(data)
                    LOG.info("Scaricato %s (%.1f MB)", name, len(data) / 1e6)
                    files.append(name)
        time.sleep(0.2)
    return files


@step("Scatto dall'app e scaricamento")
def capture(cam, out, auto):
    if not ask("Scatto una foto adesso (metti a fuoco su qualcosa, o la fotocamera in MF). Procedo?", auto):
        return "SALTATO"
    t0 = time.perf_counter()
    cam.capture()
    LOG.info("capture() terminato in %.2f s", time.perf_counter() - t0)
    files = wait_files(cam, out, 25.0)
    if not files:
        raise RuntimeError("Scatto inviato ma nessun file arrivato entro 25 s")
    return ", ".join(files)


@step("Scatto dal pulsante della fotocamera")
def button(cam, out, auto):
    if not ask("Tra poco premi il pulsante di scatto SULLA fotocamera (hai 20 secondi). Pronto?", auto):
        return "SALTATO"
    LOG.info("In attesa... premi ora il pulsante di scatto")
    files = wait_files(cam, out, 20.0)
    if not files:
        raise RuntimeError("Nessun file arrivato in 20 s")
    return ", ".join(files)


@step("Live View")
def live(cam, out, auto):
    if not cam.supports_live():
        return "SALTATO"
    if not ask("Provo il Live View per 5 secondi. Procedo?", auto):
        return "SALTATO"
    cam.live_start()
    n, size, first, t0 = 0, 0, None, time.perf_counter()
    try:
        while time.perf_counter() - t0 < 5.0:
            f = cam.live_frame()
            if f:
                n += 1
                size = len(f)
                first = first or f
            time.sleep(0.03)
    finally:
        cam.live_stop()
    if not first:
        raise RuntimeError("Nessun fotogramma ricevuto")
    (out / "liveview.jpg").write_bytes(first)
    fps = n / (time.perf_counter() - t0)
    return f"{n} fotogrammi, {fps:.1f} al secondo, ultimo {size / 1024:.0f} KB"


@step("Eventi ricevuti")
def drain(t):
    ev = t.events()
    for e in ev:
        LOG.info("  evento 0x%04X %s", e.code, e.params)
    return f"{len(ev)} in coda"


@step("Chiusura")
def close(t, cam):
    try:
        cam.close()
    finally:
        t.close()


def main():
    ap = argparse.ArgumentParser(description="Prova del tethering BagBridge")
    ap.add_argument("--auto", action="store_true", help="solo lettura: niente scatti né modifiche")
    ap.add_argument("--camera", type=int, default=0, help="numero della fotocamera nell'elenco (1, 2...)")
    ap.add_argument("--out", default="", help="cartella dei risultati (predefinita: Scrivania)")
    ap.add_argument("--sim", default="", help="prova senza hardware con fotocamere simulate: sony,nikon,canon,fuji")
    a = ap.parse_args()
    SIM.extend(b.strip() for b in a.sim.split(",") if b.strip())
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    desk = Path.home() / "Desktop"
    out = Path(a.out) if a.out else (desk if desk.is_dir() else Path.home()) / f"BagBridge_prova_tethering_{stamp}"
    setup(out)
    LOG.info("BagBridge 3 — prova del tethering, %s. Risultati in %s", stamp, out)
    env()
    try:
        tm = transport_module()
    except Exception as e:  # noqa: BLE001
        LOG.error("Trasporto non disponibile: %s\n%s", e, traceback.format_exc())
        return finish(out)
    cams = devices(tm)
    if cams:
        if a.camera:
            cam_info = cams[a.camera - 1]
        elif len(cams) == 1 or a.auto:
            cam_info = cams[0]
        else:
            n = input(f"\n>>> Quale fotocamera provo? (1-{len(cams)}) ").strip() or "1"
            cam_info = cams[int(n) - 1]
        res = connect(tm, cam_info)
        if res:
            t, cam = res
            read_props(cam)
            change_prop(cam, a.auto)
            capture(cam, out, a.auto)
            button(cam, out, a.auto)
            live(cam, out, a.auto)
            drain(t)
            close(t, cam)
    return finish(out)


def finish(out: Path):
    LOG.info("")
    LOG.info("=== RIEPILOGO ===")
    for name, status, note in RESULTS:
        LOG.info("%-8s %s %s", status, name, f"— {note}" if note else "")
    LOG.info("")
    LOG.info("Registro completo: %s", out / "registro.txt")
    LOG.info("Invia a Claude il file registro.txt (le foto scaricate non servono).")
    if sys.platform == "win32" and sys.stdin and sys.stdin.isatty():
        try:
            input("\nPremi Invio per chiudere.")
        except EOFError:
            pass
    return 1 if any(s == "ERRORE" for _n, s, _x in RESULTS) else 0


if __name__ == "__main__":
    sys.exit(main())
