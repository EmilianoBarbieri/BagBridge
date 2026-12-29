"""BagBridge 3 — merging several pictures (phase 9, block 3; written by Claude), numpy only.

All three work on the linear camera RGB of the sources (develop.decode, full resolution, white balance not applied)
and produce a linear float picture saved as a BagBridge DNG (engines/bbdng.py), developed like any raw.

HDR      exposures of the same scene. Reference = the middle exposure; exposure ratios measured on the mid tones the
         frames share (EXIF is not trusted: auto-ISO, rounding); translation alignment by phase correlation;
         per pixel a weighted mean of value / ratio with a hat weight (no noise, no clipped channels); ghosts
         (moving subjects) follow the reference frame where it is well exposed.
Focus    frames focused at different distances. Alignment: scale (focus breathing) + translation, found by a scale
stack    search with phase correlation; fusion in a Laplacian pyramid weighted by the local sharpness (soft
         selection), processed in tiles so 45 MP stacks fit in memory.
Panorama one row of frames shot by turning the camera. Cylindrical projection with the focal length from EXIF
         (35 mm equivalent), translations between neighbours by phase correlation, gain compensation, feathered
         blending, optional crop to the largest fully covered rectangle.
"""

from __future__ import annotations

import logging
import math
from pathlib import Path

logger = logging.getLogger("bbc.merge")


def _np():
    import numpy
    return numpy


class Cancelled(Exception):
    pass


def _tick(progress, value, text=""):
    if progress and progress(value, text) is False:
        raise Cancelled()


# ------------------------------------------------------------------ shared helpers
def _lum_small(data16, target: int = 1200):
    """uint16 H×W×3 → float32 luminance reduced by an integer block mean to about `target` px, and the factor."""
    np = _np()
    h, w = data16.shape[:2]
    f = max(1, int(math.ceil(max(h, w) / target)))
    hh, ww = (h // f) * f, (w // f) * f
    a = data16[:hh, :ww]
    y = (0.2126 * a[..., 0].astype(np.float32) + 0.7152 * a[..., 1] + 0.0722 * a[..., 2]) / 65535.0
    if f > 1:
        y = y.reshape(hh // f, f, ww // f, f).mean(axis=(1, 3))
    return y.astype(np.float32), f


def _phase(a, b, pad: bool = False):
    """Shift (dy, dx) that moves b onto a, i.e. a(p) = b(p − d) (sub-pixel, parabolic peak), and the peak strength.
    pad: zero-padding to twice the size, so shifts up to the full size are not wrapped (panoramas)."""
    np = _np()
    h0, w0 = a.shape
    win = np.outer(np.hanning(h0), np.hanning(w0)).astype(np.float32)
    A, B = (a - a.mean()) * win, (b - b.mean()) * win
    if pad:
        A2 = np.zeros((2 * h0, 2 * w0), dtype=np.float32); A2[:h0, :w0] = A
        B2 = np.zeros((2 * h0, 2 * w0), dtype=np.float32); B2[:h0, :w0] = B
        A, B = A2, B2
    h, w = A.shape
    fa = np.fft.rfft2(A)
    fb = np.fft.rfft2(B)
    r = fa * np.conj(fb)
    r /= np.maximum(np.abs(r), 1e-9)
    c = np.fft.irfft2(r, s=(h, w))
    iy, ix = np.unravel_index(int(np.argmax(c)), c.shape)
    peak = float(c[iy, ix])

    def refine(cm, c0, cp):
        d = cm - 2 * c0 + cp
        return 0.0 if abs(d) < 1e-12 else 0.5 * (cm - cp) / d
    dy = iy + refine(c[(iy - 1) % h, ix], c[iy, ix], c[(iy + 1) % h, ix])
    dx = ix + refine(c[iy, (ix - 1) % w], c[iy, ix], c[iy, (ix + 1) % w])
    if dy > h / 2:
        dy -= h
    if dx > w / 2:
        dx -= w
    return float(dy), float(dx), peak


def _sample(data16, ys, xs, cubic: bool = True):
    """Sample a uint16 H×W×3 image at float coordinates (arrays of the same shape) → float32 0..1 and a validity mask.
    Bicubic (Catmull-Rom) by default: bilinear interpolation at fractional offsets visibly softens fine detail."""
    np = _np()
    h, w = data16.shape[:2]
    valid = (xs >= -0.5) & (ys >= -0.5) & (xs <= w - 0.5) & (ys <= h - 0.5)
    xs = np.clip(xs, 0, w - 1.001)
    ys = np.clip(ys, 0, h - 1.001)
    x0 = np.floor(xs).astype(np.int32)
    y0 = np.floor(ys).astype(np.int32)
    fx = (xs - x0).astype(np.float32)
    fy = (ys - y0).astype(np.float32)
    if not cubic:
        fx3, fy3 = fx[..., None], fy[..., None]
        a = data16[y0, x0].astype(np.float32)
        b = data16[y0, np.minimum(x0 + 1, w - 1)].astype(np.float32)
        c = data16[np.minimum(y0 + 1, h - 1), x0].astype(np.float32)
        d = data16[np.minimum(y0 + 1, h - 1), np.minimum(x0 + 1, w - 1)].astype(np.float32)
        return ((a * (1 - fx3) + b * fx3) * (1 - fy3) + (c * (1 - fx3) + d * fx3) * fy3) * (1.0 / 65535.0), valid

    def weights(t):                       # Catmull-Rom (Keys, a = −0.5)
        t2, t3 = t * t, t * t * t
        return (-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2)
    wx, wy = weights(fx), weights(fy)
    out = np.zeros(xs.shape + (3,), dtype=np.float32)
    for j in range(4):
        yy = np.clip(y0 + j - 1, 0, h - 1)
        row = np.zeros(xs.shape + (3,), dtype=np.float32)
        for i in range(4):
            xx = np.clip(x0 + i - 1, 0, w - 1)
            row += data16[yy, xx].astype(np.float32) * wx[i][..., None]
        out += row * wy[j][..., None]
    return np.maximum(out, 0.0) * (1.0 / 65535.0), valid


def _load(paths, progress, p0, p1):
    from bbc.engines import develop
    srcs = []
    for i, p in enumerate(paths):
        _tick(progress, p0 + (p1 - p0) * i / len(paths), Path(p).name)
        srcs.append(develop.decode(Path(p), full=True))
    sizes = {s.data.shape for s in srcs}
    return srcs, sizes


def _base_meta(src, kind: str, paths) -> dict:
    keep = {k: src.meta[k] for k in ("camToRec2020", "xyzToCam", "asShot", "daylight") if k in src.meta}
    return {**keep, "kind": "raw", "merge": kind, "sources": [Path(p).name for p in paths]}


# ------------------------------------------------------------------ HDR
def hdr(paths, align: bool = True, deghost: bool = True, progress=None):
    """→ (float32 H×W×3 in units of the reference exposure, meta, info)."""
    np = _np()
    srcs, sizes = _load(paths, progress, 0.0, 0.35)
    if len(sizes) != 1:
        raise ValueError("the pictures have different sizes")
    n = len(srcs)
    small = [_lum_small(s.data)[0] for s in srcs]
    f = _lum_small(srcs[0].data)[1]
    order = list(np.argsort([float(np.median(y)) for y in small]))      # darkest → brightest
    ref = int(order[n // 2])
    # exposure ratio of each frame to the reference, on pixels both expose well
    ratio = [1.0] * n
    for i in range(n):
        if i == ref:
            continue
        a, b = small[i], small[ref]
        ok = (a > 0.03) & (a < 0.7) & (b > 0.03) & (b < 0.7)
        if ok.sum() < 200:
            ok = (a > 0.005) & (a < 0.9) & (b > 0.005) & (b < 0.9)
        ratio[i] = float(np.median(a[ok] / np.maximum(b[ok], 1e-6))) if ok.sum() else 1.0
    shifts = [(0.0, 0.0)] * n
    if align:
        lr = np.log(np.maximum(small[ref], 1e-4))
        for i in range(n):
            if i == ref:
                continue
            li = np.log(np.maximum(small[i] / ratio[i], 1e-4))
            dy, dx, _pk = _phase(lr, li)
            shifts[i] = (dy * f, dx * f)
    _tick(progress, 0.45, "merge")
    h, w = srcs[0].data.shape[:2]
    out = np.empty((h, w, 3), dtype=np.float32)
    darkest = int(order[0])
    band = 256
    for y0 in range(0, h, band):
        y1 = min(h, y0 + band)
        frames = []
        for i in range(n):
            dy, dx = int(round(shifts[i][0])), int(round(shifts[i][1]))
            if dy or dx:
                # whole-pixel shift (an HDR does not need sub-pixel alignment; no resampling, no softening)
                ry = np.clip(np.arange(y0, y1) - dy, 0, h - 1)
                rx = np.clip(np.arange(w) - dx, 0, w - 1)
                v = srcs[i].data[ry][:, rx].astype(np.float32) * (1.0 / 65535.0)
                valid = (((np.arange(y0, y1) - dy) >= 0) & ((np.arange(y0, y1) - dy) < h))[:, None] & \
                        (((np.arange(w) - dx) >= 0) & ((np.arange(w) - dx) < w))[None, :]
            else:
                v = srcs[i].data[y0:y1].astype(np.float32) * (1.0 / 65535.0)
                valid = np.ones(v.shape[:2], dtype=bool)
            frames.append((v, valid))
        num = np.zeros((y1 - y0, w, 3), dtype=np.float32)
        den = np.zeros((y1 - y0, w, 1), dtype=np.float32)
        vr = frames[ref][0]
        rad_ref = vr / ratio[ref]
        ref_ok = ((vr.max(axis=2) < 0.9) & (vr.max(axis=2) > 0.01))[..., None]
        for i, (v, valid) in enumerate(frames):
            mx = v.max(axis=2, keepdims=True)
            mn = v.min(axis=2, keepdims=True)
            wgt = np.clip((mn - 0.002) / 0.03, 0, 1) * np.clip((0.95 - mx) / 0.12, 0, 1)
            if i == darkest:                   # highlights clipped everywhere else: the darkest frame always counts
                wgt = np.maximum(wgt, 1e-3 * (mx < 0.995))
            wgt = wgt * valid[..., None]
            rad = v / ratio[i]
            if deghost and i != ref:
                yi = rad @ np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float32)
                yr = rad_ref @ np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float32)
                ghost = (np.abs(np.log(np.maximum(yi, 1e-5)) - np.log(np.maximum(yr, 1e-5))) > 0.4)[..., None] & ref_ok
                wgt = np.where(ghost, wgt * 0.01, wgt)
            num += wgt * rad
            den += wgt
        res = num / np.maximum(den, 1e-12)
        empty = den[..., 0] < 1e-9
        if empty.any():
            res[empty] = frames[darkest][0][empty] / ratio[darkest]
        out[y0:y1] = res
        _tick(progress, 0.45 + 0.5 * y1 / h, "merge")
    info = {"reference": Path(paths[ref]).name, "ratios": [round(r, 4) for r in ratio],
            "shifts": [[round(a, 1), round(b, 1)] for a, b in shifts], "stops": round(math.log2(max(ratio) / min(ratio)), 2)}
    return out, _base_meta(srcs[ref], "hdr", paths), info


# ------------------------------------------------------------------ focus stack
def _resize_bilinear(img, s, center):
    """Scale a float image by s about `center` (dy, dx) — output same size (sampling at (p − c) / s + c)."""
    np = _np()
    h, w = img.shape
    cy, cx = center
    yy, xx = np.meshgrid(np.arange(h, dtype=np.float32), np.arange(w, dtype=np.float32), indexing="ij")
    sy = np.clip((yy - cy) / s + cy, 0, h - 1.001)
    sx = np.clip((xx - cx) / s + cx, 0, w - 1.001)
    y0, x0 = sy.astype(np.int32), sx.astype(np.int32)
    fy, fx = sy - y0, sx - x0
    return ((img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx) * (1 - fy) + (img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx) * fy)


def _align_scale(ref_small, img_small):
    """Scale + translation of img onto ref (small luminance images) → (s, dy, dx) in small px.

    Local shifts are measured on a grid of patches (phase correlation, each with its peak strength); the model
    "sampling img at (p − t − c) / s + c" moves each point by d(p) = (1 − 1/s)(p − c) + t/s, a straight line in
    p − c, fitted by weighted least squares. Patches that are sharp in only one frame have weak peaks and count little
    (the height of a global correlation peak is too flat to measure a 1 % scale change)."""
    np = _np()
    h, w = ref_small.shape
    cy, cx = (h - 1) / 2, (w - 1) / 2
    ref = np.log(np.maximum(_box(ref_small, 1), 1e-4))
    img = np.log(np.maximum(_box(img_small, 1), 1e-4))
    P = 128 if min(h, w) >= 384 else max(32, min(h, w) // 3)
    rows = []
    for py in range(P // 2 + 4, h - P // 2 - 4, P * 3 // 4):
        for px in range(P // 2 + 4, w - P // 2 - 4, P * 3 // 4):
            a = ref[py - P // 2:py + P // 2, px - P // 2:px + P // 2]
            b = img[py - P // 2:py + P // 2, px - P // 2:px + P // 2]
            if a.std() < 0.02 or b.std() < 0.02:
                continue                                 # flat patch: no information
            dy, dx, pk = _phase(a, b)
            if abs(dy) > P / 4 or abs(dx) > P / 4:
                continue
            rows.append((py - cy, px - cx, dy, dx, pk))
    if len(rows) < 4:
        dy, dx, _pk = _phase(ref, img)
        return 1.0, dy, dx
    R = np.asarray(rows, dtype=np.float64)
    wgt = np.maximum(R[:, 4] - np.median(R[:, 4]) * 0.5, 0) ** 2
    for _ in range(3):                                   # least squares, then drop outliers (moving parts, mismatches)
        # unknowns: a, by, bx with dy = a·y + by, dx = a·x + bx
        A = np.zeros((2 * len(R), 3))
        A[0::2, 0], A[0::2, 1] = R[:, 0], 1
        A[1::2, 0], A[1::2, 2] = R[:, 1], 1
        y = np.empty(2 * len(R))
        y[0::2], y[1::2] = R[:, 2], R[:, 3]
        W = np.repeat(wgt, 2)
        sol, *_ = np.linalg.lstsq(A * W[:, None] ** 0.5, y * W ** 0.5, rcond=None)
        res = np.hypot(R[:, 2] - (sol[0] * R[:, 0] + sol[1]), R[:, 3] - (sol[0] * R[:, 1] + sol[2]))
        wgt = np.where(res > max(0.75, 3 * np.median(res)), 0.0, wgt)
    a, by, bx = sol
    s = 1.0 / (1.0 - a)
    return float(s), float(by * s), float(bx * s)


def _down(a):
    """5-tap binomial blur + decimation (Gaussian pyramid step) on H×W(×C) float."""
    np = _np()
    k = np.asarray([1, 4, 6, 4, 1], dtype=np.float32) / 16
    p = np.pad(a, [(2, 2), (2, 2)] + [(0, 0)] * (a.ndim - 2), mode="reflect")
    t = sum(k[i] * p[i:i + p.shape[0] - 4] for i in range(5))
    t = sum(k[i] * t[:, i:i + t.shape[1] - 4] for i in range(5))
    return t[::2, ::2]


def _up(a, shape):
    np = _np()
    out = np.zeros(shape[:2] + a.shape[2:], dtype=np.float32)
    out[::2, ::2] = a[: (shape[0] + 1) // 2, : (shape[1] + 1) // 2]
    k = np.asarray([1, 4, 6, 4, 1], dtype=np.float32) / 8
    p = np.pad(out, [(2, 2), (2, 2)] + [(0, 0)] * (a.ndim - 2), mode="reflect")
    t = sum(k[i] * p[i:i + p.shape[0] - 4] for i in range(5))
    t = sum(k[i] * t[:, i:i + t.shape[1] - 4] for i in range(5))
    return t


def _box(a, r):
    np = _np()
    if r <= 0:
        return a
    out = a
    for axis in (0, 1):
        c = np.cumsum(np.pad(out, [(r + 1, r) if ax == axis else (0, 0) for ax in range(out.ndim)], mode="edge"), axis=axis, dtype=np.float64)
        n = out.shape[axis]
        sl_hi = [slice(None)] * out.ndim
        sl_lo = [slice(None)] * out.ndim
        sl_hi[axis] = slice(2 * r + 1, 2 * r + 1 + n)
        sl_lo[axis] = slice(0, n)
        out = ((c[tuple(sl_hi)] - c[tuple(sl_lo)]) / (2 * r + 1)).astype(np.float32)
    return out


def focus_stack(paths, align: bool = True, progress=None, tile: int = 1024, levels: int = 6):
    """→ (float32 H×W×3, meta, info)."""
    np = _np()
    srcs, sizes = _load(paths, progress, 0.0, 0.3)
    if len(sizes) != 1:
        raise ValueError("the pictures have different sizes")
    n = len(srcs)
    h, w = srcs[0].data.shape[:2]
    ref = n // 2
    smalls = [_lum_small(s.data, 900) for s in srcs]
    f = smalls[0][1]
    xf = [(1.0, 0.0, 0.0)] * n                    # scale, dy, dx (full px) mapping frame onto the reference
    if align:
        for i in range(n):
            if i == ref:
                continue
            _tick(progress, 0.3 + 0.1 * i / n, "align")
            s, dy, dx = _align_scale(smalls[ref][0], smalls[i][0])
            xf[i] = (s, dy * f, dx * f)
    cy, cx = (h - 1) / 2, (w - 1) / 2
    out = np.empty((h, w, 3), dtype=np.float32)
    m = 2 ** levels * 2
    tiles = [(y, x) for y in range(0, h, tile) for x in range(0, w, tile)]
    lw = np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float32)
    for ti, (ty, tx) in enumerate(tiles):
        y0, x0 = max(0, ty - m), max(0, tx - m)
        y1, x1 = min(h, ty + tile + m), min(w, tx + tile + m)
        yy, xx = np.meshgrid(np.arange(y0, y1, dtype=np.float32), np.arange(x0, x1, dtype=np.float32), indexing="ij")
        imgs, sharp = [], []
        for i in range(n):
            s, dy, dx = xf[i]
            if s != 1.0 or dy or dx:
                v, _valid = _sample(srcs[i].data, (yy - dy - cy) / s + cy, (xx - dx - cx) / s + cx)
            else:
                v = srcs[i].data[y0:y1, x0:x1].astype(np.float32) * (1.0 / 65535.0)
            imgs.append(v)
            g = np.sqrt(np.maximum(v @ lw, 0))                 # perceptual-ish luminance: sharpness in shadows too
            lap = np.abs(4 * g - np.roll(g, 1, 0) - np.roll(g, -1, 0) - np.roll(g, 1, 1) - np.roll(g, -1, 1))
            sharp.append(_box(_box(lap * lap, 3), 3))
        S = np.stack(sharp)
        S = S / np.maximum(S.max(axis=0, keepdims=True), 1e-12)
        W8 = S ** 8                                          # soft selection of the sharpest frame
        W8 /= np.maximum(W8.sum(axis=0, keepdims=True), 1e-12)
        acc = None
        for i in range(n):
            # Laplacian pyramid of the image, Gaussian pyramid of its weight
            g = imgs[i]
            wg = W8[i]
            gp, wp = [g], [wg]
            for _ in range(levels):
                gp.append(_down(gp[-1]))
                wp.append(_down(wp[-1]))
            lp = [gp[k] - _up(gp[k + 1], gp[k].shape) for k in range(levels)] + [gp[levels]]
            contrib = [lp[k] * wp[k][..., None] for k in range(levels + 1)]
            acc = contrib if acc is None else [a + c for a, c in zip(acc, contrib)]
        res = acc[levels]
        for k in range(levels - 1, -1, -1):
            res = _up(res, acc[k].shape) + acc[k]
        out[ty:min(h, ty + tile), tx:min(w, tx + tile)] = np.maximum(res[ty - y0:ty - y0 + min(tile, h - ty), tx - x0:tx - x0 + min(tile, w - tx)], 0)
        _tick(progress, 0.4 + 0.58 * (ti + 1) / len(tiles), "stack")
    info = {"reference": Path(paths[ref]).name, "transforms": [[round(s, 4), round(a, 1), round(b, 1)] for s, a, b in xf]}
    return out, _base_meta(srcs[ref], "focus", paths), info


# ------------------------------------------------------------------ panorama
def _focal_px(path, w, h) -> float:
    from bbc.engines import exif
    ex = exif.read_exif(Path(path))
    f35 = ex.get("focal35")
    long_side = max(w, h)
    if f35:
        return float(f35) / 36.0 * long_side
    fl = ex.get("focal")
    if fl:
        return float(fl) / 36.0 * long_side            # unknown crop factor: assume full frame
    return 50.0 / 36.0 * long_side


def _to_cyl_small(img, f):
    """Cylindrical projection of a small luminance image (focal f in its px) → (image, valid)."""
    np = _np()
    h, w = img.shape
    cy, cx = (h - 1) / 2, (w - 1) / 2
    th_max = math.atan((w / 2) / f)
    W = int(round(2 * th_max * f))
    yy, xx = np.meshgrid(np.arange(h, dtype=np.float32), np.arange(W, dtype=np.float32), indexing="ij")
    th = (xx - (W - 1) / 2) / f
    hh = (yy - cy) / f
    sx = f * np.tan(th) + cx
    sy = hh * f / np.cos(th) + cy
    valid = (sx >= 0) & (sx <= w - 1.001) & (sy >= 0) & (sy <= h - 1.001)
    sx, sy = np.clip(sx, 0, w - 1.001), np.clip(sy, 0, h - 1.001)
    x0, y0 = sx.astype(np.int32), sy.astype(np.int32)
    fx, fy = sx - x0, sy - y0
    out = (img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx) * (1 - fy) + (img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx) * fy
    return out * valid, valid


def panorama(paths, autocrop: bool = True, progress=None):
    """→ (float32 H×W×3, meta, info). Frames in shooting order (left → right or right → left)."""
    np = _np()
    srcs, sizes = _load(paths, progress, 0.0, 0.3)
    if len(sizes) != 1:
        raise ValueError("the pictures have different sizes")
    n = len(srcs)
    if n < 2:
        raise ValueError("at least two pictures are needed")
    h, w = srcs[0].data.shape[:2]
    F = _focal_px(paths[0], w, h)
    smalls = [_lum_small(s.data, 1000) for s in srcs]
    k = smalls[0][1]
    fs = F / k
    cyl = [_to_cyl_small(y, fs) for y, _ in smalls]
    # translation between neighbours on the cylinder: the overlap is searched on the whole width (phase correlation
    # wraps, so both directions are found); the sign of the first step gives the shooting direction
    pos = [(0.0, 0.0)]
    peaks = []
    for i in range(n - 1):
        a, b = cyl[i][0], cyl[i + 1][0]
        la = np.log(np.maximum(a, 1e-4)) * cyl[i][1]
        lb = np.log(np.maximum(b, 1e-4)) * cyl[i + 1][1]
        dy, dx, pk = _phase(la, lb, pad=True)
        peaks.append(round(pk, 3))
        pos.append((pos[-1][0] + dy, pos[-1][1] + dx))
        _tick(progress, 0.3 + 0.1 * (i + 1) / n, "align")
    # gains: median ratio of the overlaps, chained, geometric mean 1
    gains = [1.0]
    for i in range(n - 1):
        a, va = cyl[i]
        b, vb = cyl[i + 1]
        dy, dx = pos[i + 1][0] - pos[i][0], pos[i + 1][1] - pos[i][1]
        hh, ww = a.shape
        ys, xs = np.meshgrid(np.arange(hh), np.arange(ww), indexing="ij")
        yb, xb = (ys - dy).round().astype(int), (xs - dx).round().astype(int)
        ok = va & (yb >= 0) & (yb < hh) & (xb >= 0) & (xb < ww)
        r = 1.0
        if ok.sum() > 100:
            vb2 = np.zeros_like(ok)
            vb2[ok] = vb[yb[ok], xb[ok]]
            ok &= vb2
            av, bv = a[ok], b[yb[ok], xb[ok]]
            mid = (av > 0.02) & (av < 0.8) & (bv > 0.02) & (bv < 0.8)
            if mid.sum() > 50:
                r = float(np.median(av[mid] / np.maximum(bv[mid], 1e-6)))
        gains.append(gains[-1] * r)
    gm = math.exp(sum(math.log(g) for g in gains) / n)
    gains = [g / gm for g in gains]
    # full-resolution canvas on the cylinder
    th_max = math.atan((w / 2) / F)
    Wc = int(round(2 * th_max * F))
    offs = [(py * k, px * k) for py, px in pos]
    min_x = min(o[1] for o in offs)
    min_y = min(o[0] for o in offs)
    max_x = max(o[1] for o in offs) + Wc
    max_y = max(o[0] for o in offs) + h
    CW, CH = int(math.ceil(max_x - min_x)), int(math.ceil(max_y - min_y))
    out = np.zeros((CH, CW, 3), dtype=np.float32)
    cover = np.zeros((CH, CW), dtype=np.float32)
    cy, cx = (h - 1) / 2, (w - 1) / 2
    band = 256
    for i, s in enumerate(srcs):
        oy, ox = offs[i][0] - min_y, offs[i][1] - min_x
        X0, X1 = int(math.floor(ox)), int(math.ceil(ox + Wc))
        Y0, Y1 = int(math.floor(oy)), int(math.ceil(oy + h))
        X0, X1, Y0, Y1 = max(0, X0), min(CW, X1), max(0, Y0), min(CH, Y1)
        xs = np.arange(X0, X1, dtype=np.float32)
        th = (xs - ox - (Wc - 1) / 2) / F
        sx_row = F * np.tan(th) + cx
        for y0 in range(Y0, Y1, band):
            y1 = min(Y1, y0 + band)
            ys = np.arange(y0, y1, dtype=np.float32)
            hh = (ys - oy - cy) / F
            sy = hh[:, None] * F / np.cos(th)[None, :] + cy
            sx = np.broadcast_to(sx_row[None, :], sy.shape)
            v, valid = _sample(s.data, sy, sx)
            # feather: distance to the frame border (in its own pixels), squared → smooth seams
            dx_edge = np.minimum(sx, w - 1 - sx) / (w / 2)
            dy_edge = np.minimum(sy, h - 1 - sy) / (h / 2)
            wgt = (np.clip(np.minimum(dx_edge, dy_edge), 0, 1) ** 2) * valid
            out[y0:y1, X0:X1] += v * gains[i] * wgt[..., None]
            cover[y0:y1, X0:X1] += wgt
        _tick(progress, 0.4 + 0.5 * (i + 1) / n, "blend")
    full = cover > 1e-6
    out[full] /= cover[full][:, None]
    info = {"focalPx": round(F, 1), "peaks": peaks, "gains": [round(g, 3) for g in gains], "size": [CW, CH]}
    if autocrop:
        y0, y1, x0, x1 = _largest_rect(full)
        out = out[y0:y1, x0:x1]
        info["crop"] = [int(x0), int(y0), int(x1), int(y1)]
    _tick(progress, 0.97, "crop")
    meta = _base_meta(srcs[0], "panorama", paths)
    return np.ascontiguousarray(out), meta, info


def _largest_rect(mask, step: int = 4):
    """Largest axis-aligned rectangle of True in a mask (on a reduced grid; histogram method) → y0, y1, x0, x1."""
    np = _np()
    m = mask[::step, ::step]
    H, W = m.shape
    heights = np.zeros(W, dtype=np.int32)
    best = (0, 0, 0, 0, 0)
    for y in range(H):
        heights = np.where(m[y], heights + 1, 0)
        stack = []
        for x in range(W + 1):
            cur = heights[x] if x < W else 0
            start = x
            while stack and stack[-1][1] >= cur:
                sx, sh = stack.pop()
                area = sh * (x - sx)
                if area > best[0]:
                    best = (area, y - sh + 1, y + 1, sx, x)
                start = sx
            stack.append((start, cur))
    _a, y0, y1, x0, x1 = best
    # step back one cell on each side: the reduced grid may include a partly covered cell
    return (min(mask.shape[0], (y0 + 1) * step), max(0, (y1 - 1) * step), min(mask.shape[1], (x0 + 1) * step), max(0, (x1 - 1) * step))
