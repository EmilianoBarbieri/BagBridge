"""BagBridge 3 — automatic sensor-dust detection (phase 9, written by Claude), numpy only.

Sensor dust shows up as soft, round, slightly darker blobs that stay at the same place in every picture and are seen
mostly on smooth areas (sky, studio backgrounds). The detector works on the linear source (any camera space),
reduced to a long side of about WORK px:
  1. log luminance L (dust is a multiplicative shadow: its depth is the same on bright and dark areas);
  2. on several scales s, difference of gaussians D = blur(L, s) − blur(L, 2s): a dark blob of the matching size is a
     clear negative minimum;
  3. a minimum is kept when it is deeper than the threshold of the chosen sensitivity, clearly deeper than the local
     fine texture (so grass, wood, fabric and noise are left alone), round (Hessian eigenvalue ratio: wires and edges
     are elongated), not in the shadows and not at the frame edge;
  4. scales are merged (the strongest response wins, nearby duplicates removed).
Returns spots in SOURCE px (full resolution) with a radius (≈ 3 sigma) that covers the blob and its soft halo.
"""

from __future__ import annotations

import numpy as np

from bbc.engines.maskrefine import _blur, _sliding

WORK = 3000
SCALES = (1.5, 2.5, 4.0, 6.5, 10.0)          # gaussian-ish radii at work resolution
# minimum DoG response (log2 units). The DoG peak of a gaussian shadow is about a third of its depth: medium 0.011
# ≈ a blob 2.5 % darker in its centre. MAX_D: deeper responses are details of the scene (dice pips, wood pores,
# heads against the sky), not dust: medium 0.06 ≈ 13 % darker, high 0.08 for the dense dust of small apertures.
SENS = {"low": 0.018, "medium": 0.011, "high": 0.0075}
MAX_D = {"low": 0.05, "medium": 0.06, "high": 0.08}
NOISE_K = 5.0
CTX_K = 1.3            # context std allowed, relative to the blob response
NEUTRAL_K = 0.3
TEX_MAX = 0.025        # absolute cap of the fine texture term: dust is removed on smooth backgrounds only        # red / blue response may differ from the luminance one by this fraction          # the response must exceed NOISE_K × the noise expected at its scale
MAX_SPOTS = 150


def _reduce(src: np.ndarray) -> tuple[np.ndarray, np.ndarray, int]:
    """uint16 H×W×3 → float32 luminance and RGB at about WORK px long side (block mean), and the reduction factor."""
    h, w = src.shape[:2]
    f = max(1, int(np.ceil(max(h, w) / WORK)))
    hh, ww = (h // f) * f, (w // f) * f
    a = src[:hh, :ww].astype(np.float32) * (1.0 / 65535.0)
    if f > 1:
        a = a.reshape(hh // f, f, ww // f, f, 3).mean(axis=(1, 3))
    y = 0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2]
    return y, a, f


def _local_min(a: np.ndarray, r: int) -> np.ndarray:
    """Points equal to the minimum of their (2r+1)² neighbourhood."""
    w = 2 * r + 1
    m = _sliding(_sliding(a, w, 0, np.minimum), w, 1, np.minimum)
    return a <= m


def detect(src: np.ndarray, sensitivity: str = "medium") -> list[dict]:
    thr = SENS.get(sensitivity, SENS["medium"])
    max_d = MAX_D.get(sensitivity, MAX_D["medium"])
    y, rgb, f = _reduce(src)
    h, w = y.shape
    ref = float(np.percentile(y, 99.0)) or 1.0
    L = np.log2(np.maximum(y / ref, 1e-4)).astype(np.float32)
    chan = [np.log2(np.maximum(rgb[..., c] / ref, 1e-4)).astype(np.float32) for c in (0, 2)]   # red, blue
    found: list[tuple[float, float, float, float]] = []      # (score, x, y, radius) at work resolution
    for s in SCALES:
        b1 = _blur(L, s * 2)            # maskrefine._blur takes a radius ≈ 2 sigma
        b2 = _blur(L, s * 4)
        D = b1 - b2
        # fine texture around: local std of the residual below this scale (the blob itself is mostly above it)
        res = L - _blur(L, max(1.0, s))
        tex = np.sqrt(np.maximum(_blur(res * res, s * 6), 0.0))
        # noise of D at scale s ≈ pixel-level residual std averaged over the blob area (∝ 1 / s); textured areas
        # (grass, wood, fabric) have a large residual and are left alone
        cand = (D < -thr) & (D > -max_d) & (-D > NOISE_K * tex / max(1.0, s)) & (NOISE_K * tex / max(1.0, s) < TEX_MAX) & _local_min(D, max(1, int(round(s * 1.5))))
        # context: around a dust shadow the picture is smooth. Local std of the blurred image over a wide window
        # (the blob itself adds about half its response); structure of the scene (dice, grain, windows) adds much more
        if cand.any():
            # (smooth gradients of the background, like a sky, are removed first)
            hp = b1 - _blur(b1, s * 12)
            ctx = np.sqrt(np.maximum(_blur(hp * hp, s * 12), 0.0))
            cand &= ctx < CTX_K * (-D) + 0.004
        cand &= b2 > np.log2(0.04)                           # not in the shadows (dust is invisible there)
        m = int(np.ceil(s * 4)) + 2
        cand[:m, :] = False; cand[-m:, :] = False; cand[:, :m] = False; cand[:, -m:] = False
        ys, xs = np.nonzero(cand)
        if len(ys):
            # neutrality: a dust shadow takes the same fraction of light from every channel; a dark detail of the
            # scene (wood pore, mole, leaf) also changes colour. Compare the red and blue DoG with the luminance one
            ok = np.ones(len(ys), dtype=bool)
            for ch in chan:
                Dc = (_blur(ch, s * 2) - _blur(ch, s * 4))[ys, xs]
                ok &= np.abs(Dc - D[ys, xs]) < NEUTRAL_K * (-D[ys, xs]) + 0.004
            ys, xs = ys[ok], xs[ok]
        for yy, xx in zip(ys.tolist(), xs.tolist()):
            # roundness: Hessian of the blurred log luminance at the blob centre
            k = max(1, int(round(s)))
            if yy - k < 0 or yy + k >= h or xx - k < 0 or xx + k >= w:
                continue
            dxx = b1[yy, xx + k] - 2 * b1[yy, xx] + b1[yy, xx - k]
            dyy = b1[yy + k, xx] - 2 * b1[yy, xx] + b1[yy - k, xx]
            dxy = (b1[yy + k, xx + k] - b1[yy + k, xx - k] - b1[yy - k, xx + k] + b1[yy - k, xx - k]) / 4
            tr, det = dxx + dyy, dxx * dyy - dxy * dxy
            if tr <= 0 or det <= 0:                          # a dark blob is a bowl: both curvatures positive
                continue
            disc = np.sqrt(max(tr * tr / 4 - det, 0.0))
            l1, l2 = tr / 2 + disc, tr / 2 - disc
            if l2 <= 0 or l1 / l2 > 2.2:                     # elongated: wire, edge, crease
                continue
            found.append((float(-D[yy, xx] / thr), float(xx), float(yy), s))
    # merge scales: strongest first, drop anything inside an accepted spot
    found.sort(reverse=True)
    kept: list[tuple[float, float, float, float]] = []
    for sc, xx, yy, s in found:
        r = s * 2.2
        if any((xx - kx) ** 2 + (yy - ky) ** 2 < (max(r, kr * 2.2) * 1.1) ** 2 for _s, kx, ky, kr in kept):
            continue
        kept.append((sc, xx, yy, s))
        if len(kept) >= MAX_SPOTS:
            break
    out = []
    for sc, xx, yy, s in kept:
        out.append({"x": (xx + 0.5) * f, "y": (yy + 0.5) * f, "r": s * 4.2 * f, "score": round(sc, 2)})   # ≈ 3 sigma of the shadow
    return out
