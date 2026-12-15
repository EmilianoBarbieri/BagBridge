"""
BagBridge AI Engine — Motore AI Nativo 64-bit Multi-Thread (100% offline)
- macOS (Apple Silicon arm64 & Mac Pro Intel x86_64):
  binario nativo C++/ObjC BagBridgeAI collegato a libonnxruntime.1.20.1.dylib + Apple Vision Neural Engine
  (esegue BiRefNet FP32 1024px, Meta SAM ViT-B Box/Point con cache embedding, SkySeg U2-Net e Vision)
- Windows 11 (RTX 3070):
  esecuzione nativa 64-bit tramite onnxruntime Python (CUDA / DirectML / CPU multi-thread) sugli stessi 4 modelli ONNX!
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import platform
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from develop_engine import get_develop_source_jpeg

APP_DIR = Path(__file__).resolve().parent
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    _m_cand = Path(sys._MEIPASS) / "models"  # type: ignore[attr-defined]
    MODELS_DIR = _m_cand if _m_cand.is_dir() else (Path(sys.executable).resolve().parent / "app" / "models")
else:
    MODELS_DIR = APP_DIR / "models"


def find_native_ai_binary() -> Path | None:
    if platform.system() != "Darwin":
        return None
    candidates: list[Path] = []
    try:
        macos_dir = APP_DIR.parent.parent / "MacOS"
        candidates.append(macos_dir / "BagBridgeAI")
    except Exception:
        pass
    candidates.append(APP_DIR / "native" / "BagBridgeAI")
    for p in candidates:
        if p.is_file() and os.access(str(p), os.X_OK):
            return p
    return None


def _has_python_ort() -> bool:
    try:
        import onnxruntime  # noqa: F401
        import numpy  # noqa: F401
        from PIL import Image  # noqa: F401
        return True
    except Exception:
        return False


def get_ai_status() -> dict:
    native_bin = find_native_ai_binary()
    py_ort = (platform.system() != "Darwin") and _has_python_ort()
    biref = MODELS_DIR / "birefnet.onnx"
    sam_enc = MODELS_DIR / "sam_encoder.onnx"
    sam_dec = MODELS_DIR / "sam_decoder.onnx"
    sky = MODELS_DIR / "skyseg.onnx"
    biref_mb = round(biref.stat().st_size / (1024 * 1024), 2) if biref.is_file() else 0
    sam_mb = round(((sam_enc.stat().st_size if sam_enc.is_file() else 0) + (sam_dec.stat().st_size if sam_dec.is_file() else 0)) / (1024 * 1024), 2)
    sky_mb = round(sky.stat().st_size / (1024 * 1024), 2) if sky.is_file() else 0
    sam_ok = sam_enc.is_file() and sam_dec.is_file()
    native_ort = (native_bin is not None) or py_ort
    return {
        "ok": True,
        "nativeVision": native_bin is not None,
        "nativeOnnx": native_ort,
        "birefnetBundled": biref.is_file(),
        "birefnetSizeMB": biref_mb,
        "samBundled": sam_ok,
        "samSizeMB": sam_mb,
        "skyBundled": sky.is_file(),
        "skySizeMB": sky_mb,
        "onnxSizeMB": round(biref_mb + sam_mb + sky_mb, 2),
        "platform": platform.system(),
        "machine": platform.machine(),
    }


def _sam_embed_cache_path(image_path: str, cache_dir: Path | None) -> Path:
    base = (cache_dir / "sam_embeddings") if cache_dir else (Path(tempfile.gettempdir()) / "bagbridge_sam_cache")
    base.mkdir(parents=True, exist_ok=True)
    try:
        st = os.stat(image_path)
        sig = f"{os.path.abspath(image_path)}|{st.st_mtime_ns}|{st.st_size}"
    except OSError:
        sig = os.path.abspath(image_path)
    h = hashlib.sha1(sig.encode("utf-8", errors="ignore")).hexdigest()[:16]
    return base / f"sam_{h}.bin"


def _run_python_ort_mask(
    src_bytes: bytes,
    mode: str,
    nx: float,
    ny: float,
    box: dict | None,
    embed_cache: Path,
) -> dict:
    """Motore nativo 64-bit per Windows 11 (CUDA / DirectML / CPU multi-thread) con onnxruntime Python."""
    try:
        import numpy as np
        import onnxruntime as ort
        from PIL import Image
    except Exception as exc:
        return {"ok": False, "fallbackLocal": True, "error": f"onnxruntime Python non disponibile: {exc}"}

    avail = ort.get_available_providers()
    providers = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider") if p in avail] or ["CPUExecutionProvider"]
    img = Image.open(io.BytesIO(src_bytes)).convert("RGB")

    def _to_png_b64(gray_u8: "np.ndarray") -> str:
        pil_m = Image.fromarray(gray_u8, mode="L")
        if pil_m.size != (1024, 1024):
            pil_m = pil_m.resize((1024, 1024), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        pil_m.save(buf, format="PNG")
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

    try:
        if mode in ("birefnet_subject", "birefnet_background", "subject", "background"):
            mpath = MODELS_DIR / "birefnet.onnx"
            if not mpath.is_file():
                return {"ok": False, "error": "birefnet.onnx non trovato"}
            sess = ort.InferenceSession(str(mpath), providers=providers)
            im = img.resize((1024, 1024), Image.Resampling.BILINEAR)
            arr = np.asarray(im, dtype=np.float32) / 255.0
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            x = np.transpose((arr - mean) / std, (2, 0, 1))[None, :, :, :]
            out = sess.run(None, {sess.get_inputs()[0].name: x})[0].squeeze()
            if float(out.min()) < -0.15 or float(out.max()) > 1.15:
                prob = 1.0 / (1.0 + np.exp(-np.clip(out, -40.0, 40.0)))
            else:
                prob = (out - out.min()) / max(1e-5, float(out.max() - out.min()))
            if "background" in mode:
                prob = 1.0 - prob
            prob = np.clip((prob - 0.5) * 1.35 + 0.5, 0.0, 1.0)
            prob[prob < 0.03] = 0.0
            prob[prob > 0.97] = 1.0
            return {"ok": True, "engine": f"birefnet-fp32-{providers[0]}", "mode": mode, "maskDataUrl": _to_png_b64((prob * 255).astype(np.uint8))}

        if mode == "skyseg":
            mpath = MODELS_DIR / "skyseg.onnx"
            if not mpath.is_file():
                return {"ok": False, "fallbackLocal": True, "error": "skyseg.onnx non trovato"}
            sess = ort.InferenceSession(str(mpath), providers=providers)
            im = img.resize((320, 320), Image.Resampling.BILINEAR)
            arr = np.asarray(im, dtype=np.float32) / 255.0
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            x = np.transpose((arr - mean) / std, (2, 0, 1))[None, :, :, :]
            out = sess.run(None, {sess.get_inputs()[0].name: x})[0].squeeze()
            mx, mn = float(out.max()), float(out.min())
            if mx < 0.15:
                gray = np.zeros_like(out, dtype=np.uint8)
            else:
                gray = np.clip(((out - mn) / max(0.25, mx - mn)) * 255.0, 0, 255).astype(np.uint8)
            return {"ok": True, "engine": f"skyseg-{providers[0]}", "mode": mode, "maskDataUrl": _to_png_b64(gray)}

        if mode in ("sam_box", "sam_point"):
            enc_p, dec_p = MODELS_DIR / "sam_encoder.onnx", MODELS_DIR / "sam_decoder.onnx"
            if not (enc_p.is_file() and dec_p.is_file()):
                return {"ok": False, "fallbackLocal": True, "error": "Modelli SAM non trovati"}
            emb_arr = None
            enc_w = enc_h = 0
            cached = False
            if embed_cache.is_file():
                raw = embed_cache.read_bytes()
                if len(raw) == 8 + 256 * 64 * 64 * 4:
                    enc_w, enc_h = struct.unpack("<ii", raw[:8])
                    emb_arr = np.frombuffer(raw[8:], dtype=np.float32).reshape(1, 256, 64, 64).copy()
                    cached = True
            if emb_arr is None:
                sw, sh = img.size
                scale = 1024.0 / max(1, sw, sh)
                enc_w, enc_h = max(16, int(round(sw * scale))), max(16, int(round(sh * scale)))
                im_s = img.resize((enc_w, enc_h), Image.Resampling.BILINEAR)
                rgb = np.asarray(im_s, dtype=np.float32)
                enc_sess = ort.InferenceSession(str(enc_p), providers=providers)
                emb_arr = enc_sess.run(None, {enc_sess.get_inputs()[0].name: rgb})[0].astype(np.float32)
                embed_cache.write_bytes(struct.pack("<ii", enc_w, enc_h) + emb_arr.tobytes())

            dec_sess = ort.InferenceSession(str(dec_p), providers=providers)
            if mode == "sam_box" and box:
                x0, y0 = min(float(box["x0"]), float(box["x1"])) * enc_w, min(float(box["y0"]), float(box["y1"])) * enc_h
                x1, y1 = max(float(box["x0"]), float(box["x1"])) * enc_w, max(float(box["y0"]), float(box["y1"])) * enc_h
                coords = np.array([[[x0, y0], [x1, y1]]], dtype=np.float32)
                labels = np.array([[2.0, 3.0]], dtype=np.float32)
            else:
                coords = np.array([[[nx * enc_w, ny * enc_h], [0.0, 0.0]]], dtype=np.float32)
                labels = np.array([[1.0, -1.0]], dtype=np.float32)

            outs = dec_sess.run(None, {
                "image_embeddings": emb_arr,
                "point_coords": coords,
                "point_labels": labels,
                "mask_input": np.zeros((1, 1, 256, 256), dtype=np.float32),
                "has_mask_input": np.array([0.0], dtype=np.float32),
                "orig_im_size": np.array([float(enc_h), float(enc_w)], dtype=np.float32),
            })
            masks, ious = outs[0], outs[1].squeeze()
            best = int(np.argmax(ious)) if ious.ndim > 0 and ious.size > 1 else 0
            logits = masks[0, best]
            prob = 1.0 / (1.0 + np.exp(-np.clip(logits * 2.4, -40.0, 40.0)))
            prob[prob < 0.04] = 0.0
            prob[prob > 0.96] = 1.0
            return {"ok": True, "engine": f"sam-vit-b-{providers[0]}", "mode": mode, "cached": cached, "maskDataUrl": _to_png_b64((prob * 255).astype(np.uint8))}

        return {"ok": False, "fallbackLocal": True, "error": f"Modalità non gestita su Windows: {mode}"}
    except Exception as exc:
        return {"ok": False, "fallbackLocal": True, "error": str(exc)}


def run_native_ai_mask(
    image_path: str,
    mode: str,
    engine: str = "birefnet",
    nx: float = 0.5,
    ny: float = 0.5,
    box: dict | None = None,
    cache_dir: Path | None = None,
) -> dict:
    """
    Dispatcher AI nativo 64-bit multi-thread (macOS BagBridgeAI C++ / Windows onnxruntime).
    Gestisce RAW (NEF, ARW, RAF, CR2, CR3, DNG) e tutte le immagini tramite get_develop_source_jpeg.
    """
    m = (mode or "subject").strip().lower()
    eng = (engine or "birefnet").strip().lower()

    if not image_path or not os.path.isfile(image_path):
        return {"ok": False, "error": "File sorgente non trovato"}

    # Mappa la modalità UI -> modalità effettiva del motore nativo
    if m == "subject":
        native_mode = "birefnet_subject" if (eng == "birefnet" and (MODELS_DIR / "birefnet.onnx").is_file()) else "vision_subject"
    elif m == "background":
        native_mode = "birefnet_background" if (eng == "birefnet" and (MODELS_DIR / "birefnet.onnx").is_file()) else "vision_background"
    elif m == "sky":
        native_mode = "skyseg"
    elif m == "box":
        native_mode = "sam_box"
    elif m == "click":
        native_mode = "sam_point" if (eng == "birefnet" and (MODELS_DIR / "sam_encoder.onnx").is_file()) else "vision_click"
    elif m in ("person", "face"):
        native_mode = m
    else:
        native_mode = m

    src_bytes = get_develop_source_jpeg(Path(image_path), max_size=2048, cache_dir=cache_dir)
    if not src_bytes:
        return {"ok": False, "error": "Decodifica immagine sorgente non riuscita"}

    embed_cache = _sam_embed_cache_path(image_path, cache_dir)

    # Windows 11 / Linux: onnxruntime Python nativo (CUDA / DirectML / CPU multi-thread)
    native_bin = find_native_ai_binary()
    if not native_bin:
        return _run_python_ort_mask(src_bytes, native_mode, nx, ny, box, embed_cache)

    # macOS (ARM64 & Intel x86_64): BagBridgeAI C++ nativo con libonnxruntime + Apple Vision
    tmp_dir = Path(tempfile.mkdtemp(prefix="bb_ai_"))
    try:
        in_jpg = tmp_dir / "source.jpg"
        out_png = tmp_dir / "mask.png"
        in_jpg.write_bytes(src_bytes)

        cmd = [str(native_bin), native_mode, str(in_jpg), str(out_png)]
        if native_mode in ("birefnet_subject", "birefnet_background", "skyseg"):
            cmd.append(str(MODELS_DIR))
        elif native_mode == "sam_box":
            b = box or {"x0": 0.1, "y0": 0.1, "x1": 0.9, "y1": 0.9}
            cmd.extend([
                str(MODELS_DIR),
                str(embed_cache),
                f"{max(0.0, min(1.0, float(b.get('x0', 0.1)))):.5f}",
                f"{max(0.0, min(1.0, float(b.get('y0', 0.1)))):.5f}",
                f"{max(0.0, min(1.0, float(b.get('x1', 0.9)))):.5f}",
                f"{max(0.0, min(1.0, float(b.get('y1', 0.9)))):.5f}",
            ])
        elif native_mode == "sam_point":
            cmd.extend([
                str(MODELS_DIR),
                str(embed_cache),
                f"{max(0.0, min(1.0, float(nx))):.5f}",
                f"{max(0.0, min(1.0, float(ny))):.5f}",
            ])
        elif native_mode == "vision_click":
            cmd.extend([
                f"{max(0.0, min(1.0, float(nx))):.5f}",
                f"{max(0.0, min(1.0, float(ny))):.5f}",
            ])

        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        raw_out = (proc.stdout or "").strip()
        meta: dict = {}
        if raw_out:
            try:
                meta = json.loads(raw_out.splitlines()[-1])
            except Exception:
                meta = {}

        if proc.returncode == 0 and out_png.is_file() and out_png.stat().st_size > 100:
            b64 = base64.b64encode(out_png.read_bytes()).decode("ascii")
            return {
                "ok": True,
                "engine": meta.get("engine", native_mode),
                "mode": m,
                "cached": bool(meta.get("cached", False)),
                "instances": meta.get("instances", 1),
                "faces": meta.get("faces", 0),
                "maskDataUrl": f"data:image/png;base64,{b64}",
            }

        # Se Vision click fallisce (es. macOS < 14), prova subito SAM Point nativo!
        if native_mode == "vision_click" and (MODELS_DIR / "sam_encoder.onnx").is_file():
            return run_native_ai_mask(image_path, mode="click", engine="birefnet", nx=nx, ny=ny, cache_dir=cache_dir)

        return {
            "ok": False,
            "fallbackLocal": m in ("sky", "click", "box"),
            "error": meta.get("error") or (proc.stderr or "").strip() or "Nessun risultato AI",
        }
    except Exception as exc:
        return {"ok": False, "fallbackLocal": m in ("sky", "click", "box"), "error": str(exc)}
    finally:
        try:
            for f in tmp_dir.iterdir():
                f.unlink(missing_ok=True)
            tmp_dir.rmdir()
        except Exception:
            pass
