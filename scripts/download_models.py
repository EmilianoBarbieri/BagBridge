#!/usr/bin/env python3
"""
BagBridge — Open-Source AI Model Downloader (MIT & Apache-2.0 models only)

Downloads the offline ONNX segmentation models used by BagBridge's AI Masking engine:
  - BiRefNet Lite FP32 (~214 MB, MIT License)      -> app/models/birefnet.onnx
  - Meta SAM ViT-B Quant (~112 MB, Apache-2.0)     -> app/models/sam_encoder.onnx & sam_decoder.onnx
  - SkySeg U^2-Net (~168 MB, Apache-2.0)           -> app/models/skyseg.onnx

Usage:
  python3 scripts/download_models.py
"""

from __future__ import annotations

import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "app" / "models"

MODELS = [
    {
        "name": "BiRefNet Lite FP32 (Subject / Background · MIT)",
        "url": "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx",
        "dest": MODELS_DIR / "birefnet.onnx",
    },
    {
        "name": "SkySeg U2-Net (Sky Segmentation · Apache-2.0)",
        "url": "https://huggingface.co/JianyuanWang/skyseg/resolve/main/skyseg.onnx",
        "dest": MODELS_DIR / "skyseg.onnx",
    },
]

SAM_ZIP_URL = "https://huggingface.co/vietanhdev/segment-anything-onnx-models/resolve/main/sam_vit_b_01ec64_quant.zip"


def download_file(url: str, dst: Path, label: str) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    print(f"[Download] {label}")
    req = urllib.request.Request(url, headers={"User-Agent": "BagBridge-ModelDownloader/2.22"})
    with urllib.request.urlopen(req, timeout=60) as resp, tmp.open("wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        while True:
            chunk = resp.read(1024 * 256)
            if not chunk:
                break
            out.write(chunk)
            done += len(chunk)
            if total > 0:
                pct = done * 100.0 / total
                sys.stdout.write(f"\r  {done / (1024 * 1024):6.1f} / {total / (1024 * 1024):.1f} MB ({pct:5.1f}%)")
                sys.stdout.flush()
    print()
    tmp.replace(dst)
    print(f"  -> Saved {dst.name} ({dst.stat().st_size / (1024 * 1024):.1f} MB)")


def main() -> int:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)

    for m in MODELS:
        if m["dest"].is_file() and m["dest"].stat().st_size > 1_000_000:
            print(f"[Skip] {m['dest'].name} already present")
            continue
        download_file(m["url"], m["dest"], m["name"])

    sam_enc = MODELS_DIR / "sam_encoder.onnx"
    sam_dec = MODELS_DIR / "sam_decoder.onnx"
    if sam_enc.is_file() and sam_dec.is_file():
        print("[Skip] sam_encoder.onnx & sam_decoder.onnx already present")
    else:
        with tempfile.TemporaryDirectory(prefix="bb_sam_") as td:
            zpath = Path(td) / "sam.zip"
            download_file(SAM_ZIP_URL, zpath, "Meta SAM ViT-B Quantized (Find Object AI · Apache-2.0)")
            with zipfile.ZipFile(zpath, "r") as zf:
                for member in zf.namelist():
                    low = member.lower()
                    if low.endswith(".onnx") and "encoder" in low:
                        with zf.open(member) as src, sam_enc.open("wb") as dst:
                            shutil.copyfileobj(src, dst)
                        print(f"  -> Extracted {sam_enc.name}")
                    elif low.endswith(".onnx") and "decoder" in low:
                        with zf.open(member) as src, sam_dec.open("wb") as dst:
                            shutil.copyfileobj(src, dst)
                        print(f"  -> Extracted {sam_dec.name}")

    print("\nAll open-source AI models are ready in app/models/!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
