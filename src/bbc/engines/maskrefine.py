"""BagBridge 3 — layer mask refinement (phase 9, written by Claude), numpy only.

Operations on a 2048² 8-bit mask (stretched over the source image, like every BagBridge mask):
  expand / contract  r px   max / min filter, linear time (van Herk / Gil-Werman, separable square)
  feather            r px   ≈ gaussian (three box blurs with cumulative sums)
  smooth             r px   blur then re-sharpened transition: rounds jagged / noisy edges
  contrast           0..100 harder transition around 50 % (sigmoid)
  refine             r px   guided filter on the image's luminance: the edge snaps to the real contours
                            (hair, foliage, soft subjects) — the 2.x "RGB Refine"
Radii are in mask pixels of the 2048 grid.
"""

from __future__ import annotations

import numpy as np


def _sliding(a: np.ndarray, w: int, axis: int, fn) -> np.ndarray:
    """Centred sliding max/min of width w (odd) along an axis, O(n) (van Herk / Gil-Werman)."""
    if w <= 1:
        return a
    a = np.moveaxis(a, axis, -1)
    n = a.shape[-1]
    r = w // 2
    pad_val = 0 if fn is np.maximum else 255
    blocks = -(-(n + 2 * r) // w)
    total = blocks * w
    p = np.full(a.shape[:-1] + (total,), pad_val, dtype=a.dtype)
    p[..., r:r + n] = a
    b = p.reshape(a.shape[:-1] + (blocks, w))
    g = fn.accumulate(b, axis=-1).reshape(p.shape)
    h = np.flip(fn.accumulate(np.flip(b, axis=-1), axis=-1), axis=-1).reshape(p.shape)
    out = fn(h[..., 0:n], g[..., w - 1:w - 1 + n])
    return np.moveaxis(out, -1, axis)


def _box(a: np.ndarray, r: int) -> np.ndarray:
    """Mean over a (2r+1)² box, float32, edges clamped (cumulative sums, separable)."""
    if r <= 0:
        return a.astype(np.float32)
    out = a.astype(np.float32)
    for axis in (0, 1):
        out = np.moveaxis(out, axis, -1)
        n = out.shape[-1]
        c = np.cumsum(np.pad(out, [(0, 0)] * (out.ndim - 1) + [(r + 1, r)], mode="edge"), axis=-1, dtype=np.float64)
        out = ((c[..., 2 * r + 1:2 * r + 1 + n] - c[..., 0:n]) / (2 * r + 1)).astype(np.float32)
        out = np.moveaxis(out, -1, axis)
    return out


def _blur(a: np.ndarray, r: float) -> np.ndarray:
    """≈ gaussian of radius r (sigma ≈ r / 2) with three box blurs."""
    k = max(1, int(round(r / 2)))
    out = a.astype(np.float32)
    for _ in range(3):
        out = _box(out, k)
    return out


def _u8(a) -> np.ndarray:
    return np.clip(np.rint(a), 0, 255).astype(np.uint8)


def refine(mask: np.ndarray, op: str, amount: float, guide: np.ndarray | None = None) -> np.ndarray:
    m = mask.astype(np.uint8)
    r = max(0, int(round(amount)))
    if op == "expand":
        w = 2 * r + 1
        return _sliding(_sliding(m, w, 0, np.maximum), w, 1, np.maximum)
    if op == "contract":
        w = 2 * r + 1
        return _sliding(_sliding(m, w, 0, np.minimum), w, 1, np.minimum)
    if op == "feather":
        return _u8(_blur(m, max(1, r)))
    if op == "smooth":
        b = _blur(m, max(1, r)) / 255.0
        s = 1.0 / (1.0 + np.exp(-(b - 0.5) * 12.0))
        return _u8(s * 255.0)
    if op == "contrast":
        k = 1.0 + max(0.0, min(100.0, amount)) / 100.0 * 14.0
        x = m.astype(np.float32) / 255.0
        s = 1.0 / (1.0 + np.exp(-(x - 0.5) * k * 4.0))
        lo, hi = 1.0 / (1.0 + np.exp(k * 2.0)), 1.0 / (1.0 + np.exp(-k * 2.0))
        return _u8((s - lo) / (hi - lo) * 255.0)
    if op == "refine":
        if guide is None:
            raise ValueError("refine needs the image")
        rr = max(2, r)
        eps = 1e-3
        I = guide.astype(np.float32)
        p = m.astype(np.float32) / 255.0
        mI, mp = _box(I, rr), _box(p, rr)
        cov = _box(I * p, rr) - mI * mp
        var = _box(I * I, rr) - mI * mI
        a = cov / (var + eps)
        b = mp - a * mI
        q = _box(a, rr) * I + _box(b, rr)
        return _u8(q * 255.0)
    raise ValueError(f"unknown operation: {op}")


def guide_from_source(src_data: np.ndarray, size: int) -> np.ndarray:
    """Linear 16-bit source (H×W×3, any camera space) → size² perceptual luminance 0..1 (stretched like masks)."""
    from PIL import Image
    a = src_data.astype(np.float32) / 65535.0
    y = (0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2])
    y = y / max(float(np.percentile(y, 99.5)), 1e-6)
    y = np.clip(y, 0, 1) ** (1 / 2.2)
    im = Image.fromarray((y * 65535).astype(np.uint16).astype(np.int32), mode="I")
    im = im.resize((size, size), Image.BILINEAR)
    return np.asarray(im, dtype=np.float32) / 65535.0
