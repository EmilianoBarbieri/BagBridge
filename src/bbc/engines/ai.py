"""BagBridge 3 — offline AI masks with ONNX Runtime (phase 6c, written by Claude).

Models (bundled with the app, never downloaded at run time; licences in OPEN_SOURCE_LICENSES.md):
  birefnet_lite.onnx                 BiRefNet lite (MIT)               subject / background, 1024×1024
  depth_anything_v2_small.onnx       Depth Anything V2 Small (Apache)  relative depth, 518 px (multiple of 14)
  vision_encoder.onnx(+_data),       SAM 2.1 hiera tiny (Apache)       object under a click, 1024×1024
  prompt_encoder_mask_decoder.onnx(+_data)
  skyseg_int8.onnx                   sky segmentation, U²-Net (MIT, xiongzhu666), int8      sky, 320×320 (phase 9)
  face_detection_yunet_2023mar.onnx  YuNet (MIT, Shiqi Yu / OpenCV Zoo)                  face boxes + 5 landmarks
  rtdetr_r18vd_quantized.onnx        RT-DETR r18 (Apache 2.0, PekingU; ONNX onnx-community) person boxes (COCO)
Face and person masks: boxes from the detectors, outline from SAM 2.1 prompted with each box, edges refined with a
guided filter on the image (SAM and the sky model work at low resolution).
Every model works on the develop preview (linear camera RGB, long side 2560) turned into a plain sRGB image, so the
masks are in SOURCE coordinates (normalised 0..1, independent of crop / rotation) like the 2.x masks.
Masks are returned as 8-bit PNG of MASK_SIZE × MASK_SIZE (stretched over the source).
Search order of the model folder: $BBC_MODELS_DIR, <src>/models (packaged app), ~/BAGBRIDGE_C_build/models (development).
"""

from __future__ import annotations

import io
import logging
import os
import threading
from collections import OrderedDict
from pathlib import Path

logger = logging.getLogger("bbc.ai")

MASK_SIZE = 2048
MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)
FILES = {
    "subject": ["birefnet_lite.onnx"],
    "depth": ["depth_anything_v2_small.onnx"],
    "object": ["vision_encoder.onnx", "vision_encoder.onnx_data", "prompt_encoder_mask_decoder.onnx",
               "prompt_encoder_mask_decoder.onnx_data"],
    "sky": ["skyseg_int8.onnx"],
    "face": ["face_detection_yunet_2023mar.onnx", "vision_encoder.onnx", "vision_encoder.onnx_data",
             "prompt_encoder_mask_decoder.onnx", "prompt_encoder_mask_decoder.onnx_data"],
    "person": ["rtdetr_r18vd_quantized.onnx", "vision_encoder.onnx", "vision_encoder.onnx_data",
               "prompt_encoder_mask_decoder.onnx", "prompt_encoder_mask_decoder.onnx_data"],
}
REFINE = 1024              # side of the square grid where low-resolution masks get their edges refined
REC2020_TO_SRGB = ((1.660491, -0.587641, -0.072850), (-0.124550, 1.132900, -0.008349), (-0.018151, -0.100579, 1.118730))


def _np():
    import numpy
    return numpy


def models_dir() -> Path | None:
    cands = []
    if os.environ.get("BBC_MODELS_DIR"):
        cands.append(Path(os.environ["BBC_MODELS_DIR"]))
    cands.append(Path(__file__).resolve().parents[2] / "models")
    cands.append(Path.home() / "BAGBRIDGE_C_build" / "models")
    for c in cands:
        if (c / FILES["subject"][0]).is_file() or (c / FILES["depth"][0]).is_file():
            return c
    return None


def status() -> dict:
    d = models_dir()
    try:
        import onnxruntime as ort
        providers = ort.get_available_providers()
    except Exception:  # noqa: BLE001
        providers = []
    avail = {k: bool(d and providers and all((d / f).is_file() for f in fs)) for k, fs in FILES.items()}
    return {"available": avail, "providers": providers, "folder": str(d) if d else ""}


class AIEngine:
    """Lazy ONNX sessions (one lock per model: a model runs one image at a time) and a small SAM embedding cache."""

    def __init__(self):
        self._sessions: dict[str, object] = {}
        self._locks = {k: threading.Lock() for k in ("subject", "depth", "sam_enc", "sam_dec", "sky", "face", "person")}
        self._init_lock = threading.Lock()
        self._emb: OrderedDict[str, tuple] = OrderedDict()

    # ---------------------------------------------------------------- sessions
    def _session(self, name: str, file: str):
        s = self._sessions.get(name)
        if s is not None:
            return s
        with self._init_lock:
            s = self._sessions.get(name)
            if s is None:
                import onnxruntime as ort
                d = models_dir()
                if not d or not (d / file).is_file():
                    raise FileNotFoundError("AI model not available")
                opts = ort.SessionOptions()
                opts.intra_op_num_threads = max(1, (os.cpu_count() or 4) - 1)
                providers = ["CPUExecutionProvider"]
                # CPU everywhere; CUDA / DirectML builds of onnxruntime are picked up if installed
                avail = ort.get_available_providers()
                for p in ("CUDAExecutionProvider", "DmlExecutionProvider"):
                    if p in avail:
                        providers.insert(0, p)
                if "DmlExecutionProvider" in providers:
                    # DirectML (Windows packages) requires these two options, otherwise the session fails
                    opts.enable_mem_pattern = False
                    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                # CoreML is not used: it splits BiRefNet into 111 partitions and compiles for more than 10 minutes
                try:
                    s = ort.InferenceSession(str(d / file), opts, providers=providers)
                except Exception as e:  # noqa: BLE001 - a provider that fails to compile the graph: plain CPU
                    logger.warning("AI provider fallback to CPU for %s: %s", file, e)
                    s = ort.InferenceSession(str(d / file), opts, providers=["CPUExecutionProvider"])
                self._sessions[name] = s
                logger.info("AI model %s loaded (%s)", file, s.get_providers()[0])
        return s

    # ---------------------------------------------------------------- image preparation
    @staticmethod
    def display_image(src) -> "object":
        """Develop preview (Source: uint16 linear camera RGB + meta) → uint8 sRGB (h, w, 3), auto-exposed."""
        np = _np()
        a = src.data.astype(np.float32) * (1.0 / 65535.0)
        wb = np.asarray(src.meta.get("asShot") or [1, 1, 1], dtype=np.float32)
        cam = np.asarray(src.meta.get("camToRec2020"), dtype=np.float32)
        m = np.asarray(REC2020_TO_SRGB, dtype=np.float32) @ cam @ np.diag(wb)
        rgb = a.reshape(-1, 3) @ m.T
        y = rgb @ np.asarray([0.2126, 0.7152, 0.0722], dtype=np.float32)
        k = 0.92 / max(1e-4, float(np.percentile(y, 99.0)))
        rgb = np.clip(rgb * k, 0.0, 1.0)
        rgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(rgb, 1 / 2.4) - 0.055)
        return (rgb.reshape(a.shape) * 255.0 + 0.5).astype(np.uint8)

    @staticmethod
    def _tensor(img, w: int, h: int, resample=None):
        np = _np()
        from PIL import Image
        im = Image.fromarray(img).resize((w, h), resample if resample is not None else Image.BILINEAR)
        x = np.asarray(im, dtype=np.float32) / 255.0
        x = (x - np.asarray(MEAN, dtype=np.float32)) / np.asarray(STD, dtype=np.float32)
        return x.transpose(2, 0, 1)[None].astype(np.float32)

    @staticmethod
    def to_png(mask) -> bytes:
        """float mask 0..1 (any size) → PNG L MASK_SIZE²."""
        np = _np()
        from PIL import Image
        im = Image.fromarray((np.clip(mask, 0, 1) * 255.0 + 0.5).astype(np.uint8), "L")
        if im.size != (MASK_SIZE, MASK_SIZE):
            im = im.resize((MASK_SIZE, MASK_SIZE), Image.BILINEAR)
        buf = io.BytesIO()
        im.save(buf, "PNG", optimize=False, compress_level=3)
        return buf.getvalue()

    # ---------------------------------------------------------------- models
    def subject(self, img):
        """→ float mask (1024², 0..1): the main subject."""
        np = _np()
        s = self._session("subject", FILES["subject"][0])
        with self._locks["subject"]:
            out = s.run(None, {s.get_inputs()[0].name: self._tensor(img, 1024, 1024)})[0]
        return 1.0 / (1.0 + np.exp(-out[0, 0]))

    def depth(self, img):
        """→ float map 0..1, 1 = nearest (relative inverse depth, robustly normalised)."""
        np = _np()
        from PIL import Image
        h, w = img.shape[:2]
        k = 518 / max(w, h)
        tw, th = max(14, int(round(w * k / 14)) * 14), max(14, int(round(h * k / 14)) * 14)
        s = self._session("depth", FILES["depth"][0])
        with self._locks["depth"]:
            d = s.run(None, {s.get_inputs()[0].name: self._tensor(img, tw, th, Image.BICUBIC)})[0][0]
        lo, hi = np.percentile(d, 1.0), np.percentile(d, 99.0)
        return np.clip((d - lo) / max(1e-6, hi - lo), 0.0, 1.0)

    def _embedding(self, key: str, img):
        if key in self._emb:
            self._emb.move_to_end(key)
            return self._emb[key]
        enc = self._session("sam_enc", FILES["object"][0])
        with self._locks["sam_enc"]:
            outs = enc.run(None, {"pixel_values": self._tensor(img, 1024, 1024)})
        self._emb[key] = tuple(outs)
        while len(self._emb) > 3:
            self._emb.popitem(last=False)
        return self._emb[key]

    def object(self, key: str, img, points: list) -> "object":
        """points: [(x, y, label)] normalised 0..1 in the source, label 1 = include, 0 = exclude → float mask 0..1."""
        np = _np()
        emb = self._embedding(key, img)
        dec = self._session("sam_dec", FILES["object"][2])
        pts = np.asarray([[[[float(x) * 1024.0, float(y) * 1024.0] for x, y, _l in points]]], dtype=np.float32)
        lab = np.asarray([[[1 if int(l) else 0 for _x, _y, l in points]]], dtype=np.int64)
        feeds = {"input_points": pts, "input_labels": lab, "input_boxes": np.zeros((1, 0, 4), dtype=np.float32),
                 "image_embeddings.0": emb[0], "image_embeddings.1": emb[1], "image_embeddings.2": emb[2]}
        names = {i.name for i in dec.get_inputs()}
        feeds = {k: v for k, v in feeds.items() if k in names}
        with self._locks["sam_dec"]:
            iou, masks = dec.run(["iou_scores", "pred_masks"], feeds)[:2]
        best = int(np.argmax(iou[0, 0]))        # the proposal with the best predicted quality
        logits = masks[0, 0, best]
        return 1.0 / (1.0 + np.exp(-logits))


# ---------------------------------------------------------------- phase 9: sky, faces, people
def _guide(img, size: int = REFINE):
    """uint8 sRGB image → size² luminance 0..1 (stretched like the masks)."""
    np = _np()
    from PIL import Image
    y = Image.fromarray(img).convert("L").resize((size, size), Image.BILINEAR)
    return np.asarray(y, dtype=np.float32) / 255.0


def _refine_edges(mask, img, radius: int = 6):
    """Low-resolution float mask → REFINE² float mask whose edges follow the image (guided filter)."""
    np = _np()
    from PIL import Image
    from bbc.engines import maskrefine
    m = Image.fromarray((np.clip(mask, 0, 1) * 255.0 + 0.5).astype(np.uint8), "L").resize((REFINE, REFINE), Image.BILINEAR)
    out = maskrefine.refine(np.asarray(m, dtype=np.uint8), "refine", radius, _guide(img))
    return out.astype(np.float32) / 255.0


def _nms(boxes, scores, iou: float = 0.35):
    np = _np()
    order = list(np.argsort(-np.asarray(scores)))
    keep = []
    while order:
        i = order.pop(0)
        keep.append(i)
        rest = []
        for j in order:
            a, b = boxes[i], boxes[j]
            ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0])); iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
            inter = ix * iy
            u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
            if u <= 0 or inter / u < iou:
                rest.append(j)
        order = rest
    return keep


def _sky(self, img):
    """→ REFINE² float mask: the sky."""
    np = _np()
    s = self._session("sky", FILES["sky"][0])
    with self._locks["sky"]:
        out = s.run(None, {s.get_inputs()[0].name: self._tensor(img, 320, 320)})[0][0, 0]
    if out.min() < -0.01 or out.max() > 1.01:          # logits in some exports
        out = 1.0 / (1.0 + np.exp(-out))
    return _refine_edges(out, img, 8)


def _face_boxes(self, img, thr: float = 0.6):
    """YuNet on the whole picture and on 2×2 overlapping tiles (small faces) → [(x0, y0, x1, y1, score, kps)] normalised."""
    np = _np()
    from PIL import Image
    h, w = img.shape[:2]
    s = self._session("face", FILES["face"][0])
    tiles = [(0, 0, w, h)]
    if max(w, h) > 1000:
        tw, th = int(w * 0.6), int(h * 0.6)
        tiles += [(x, y, x + tw, y + th) for x in (0, w - tw) for y in (0, h - th)]
    found = []
    for (x0, y0, x1, y1) in tiles:
        crop = img[y0:y1, x0:x1]
        ch, cw = crop.shape[:2]
        k = 640.0 / max(cw, ch)
        im = Image.fromarray(crop).resize((max(1, int(cw * k)), max(1, int(ch * k))), Image.BILINEAR)
        canvas = np.zeros((640, 640, 3), dtype=np.float32)
        a = np.asarray(im, dtype=np.float32)
        canvas[:a.shape[0], :a.shape[1]] = a[..., ::-1]       # BGR, 0..255, as OpenCV feeds it
        with self._locks["face"]:
            outs = dict(zip([o.name for o in s.get_outputs()], s.run(None, {s.get_inputs()[0].name: canvas.transpose(2, 0, 1)[None]})))
        for stride in (8, 16, 32):
            cols = 640 // stride
            cls, obj = outs[f"cls_{stride}"][0, :, 0], outs[f"obj_{stride}"][0, :, 0]
            bb, kp = outs[f"bbox_{stride}"][0], outs[f"kps_{stride}"][0]
            score = np.sqrt(np.clip(cls, 0, 1) * np.clip(obj, 0, 1))
            for i in np.nonzero(score > thr)[0]:
                r, c = divmod(int(i), cols)
                cx, cy = (c + bb[i, 0]) * stride, (r + bb[i, 1]) * stride
                bw, bh = np.exp(bb[i, 2]) * stride, np.exp(bb[i, 3]) * stride
                to = lambda px, py: ((px / k + x0) / w, (py / k + y0) / h)
                p0, p1 = to(cx - bw / 2, cy - bh / 2), to(cx + bw / 2, cy + bh / 2)
                kps = [to((c + kp[i, 2 * j]) * stride, (r + kp[i, 2 * j + 1]) * stride) for j in range(5)]
                found.append((p0[0], p0[1], p1[0], p1[1], float(score[i]), kps))
    if not found:
        return []
    keep = _nms([f[:4] for f in found], [f[4] for f in found])
    return [found[i] for i in keep]


def _person_boxes(self, img, thr: float = 0.5):
    """RT-DETR (COCO) → [(x0, y0, x1, y1, score)] normalised, class person."""
    np = _np()
    from PIL import Image
    s = self._session("person", FILES["person"][0])
    x = np.asarray(Image.fromarray(img).resize((640, 640), Image.BILINEAR), dtype=np.float32) / 255.0
    with self._locks["person"]:
        logits, boxes = s.run(None, {"pixel_values": x.transpose(2, 0, 1)[None]})
    prob = 1.0 / (1.0 + np.exp(-logits[0, :, 0]))
    out = []
    for i in np.nonzero(prob > thr)[0]:
        cx, cy, bw, bh = boxes[0, i]
        out.append((float(cx - bw / 2), float(cy - bh / 2), float(cx + bw / 2), float(cy + bh / 2), float(prob[i])))
    if not out:
        return []
    keep = _nms([o[:4] for o in out], [o[4] for o in out], 0.6)
    return [out[i] for i in keep]


def _sam_box(self, key, img, box, points=()):
    """SAM 2.1 prompted with a box (normalised xyxy) and optional include points → float mask (low resolution)."""
    np = _np()
    emb = self._embedding(key, img)
    dec = self._session("sam_dec", FILES["object"][2])
    b = np.asarray([[[box[0] * 1024.0, box[1] * 1024.0, box[2] * 1024.0, box[3] * 1024.0]]], dtype=np.float32)
    pts = np.asarray([[[[x * 1024.0, y * 1024.0] for x, y in points]]], dtype=np.float32).reshape(1, 1, len(points), 2)
    lab = np.ones((1, 1, len(points)), dtype=np.int64)
    feeds = {"input_points": pts, "input_labels": lab, "input_boxes": b,
             "image_embeddings.0": emb[0], "image_embeddings.1": emb[1], "image_embeddings.2": emb[2]}
    with self._locks["sam_dec"]:
        iou, masks = dec.run(["iou_scores", "pred_masks"], feeds)[:2]
    best = int(np.argmax(iou[0, 0]))
    return 1.0 / (1.0 + np.exp(-masks[0, 0, best]))


def _union(self, key, img, boxes, pad: float, points_of=None, clip_ellipse: float = 0.0):
    np = _np()
    from PIL import Image
    acc = np.zeros((REFINE, REFINE), dtype=np.float32)
    yy, xx = np.mgrid[0:REFINE, 0:REFINE].astype(np.float32) / REFINE
    for bx in boxes:
        x0, y0, x1, y1 = bx[:4]
        cx, cy, hw, hh = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2 * pad, (y1 - y0) / 2 * pad
        box = (max(0.0, cx - hw), max(0.0, cy - hh), min(1.0, cx + hw), min(1.0, cy + hh))
        m = self._sam_box(key, img, box, points_of(bx) if points_of else ())
        m = np.asarray(Image.fromarray((m * 255).astype(np.uint8), "L").resize((REFINE, REFINE), Image.BILINEAR), dtype=np.float32) / 255.0
        if clip_ellipse:
            # keep the face itself: a soft ellipse around the detection (no neck, shoulders or background)
            d = ((xx - cx) / max(hw * clip_ellipse, 1e-4)) ** 2 + ((yy - cy) / max(hh * clip_ellipse, 1e-4)) ** 2
            m *= np.clip((1.25 - d) / 0.5, 0, 1)
        else:
            m *= ((xx >= box[0] - 0.02) & (xx <= box[2] + 0.02) & (yy >= box[1] - 0.02) & (yy <= box[3] + 0.02))
        acc = np.maximum(acc, m)
    return acc


def _faces(self, key, img):
    """→ (REFINE² float mask, number of faces)."""
    boxes = self._face_boxes(img)
    if not boxes:
        return None, 0
    m = self._union(key, img, boxes, 1.1, points_of=lambda b: b[5][:3], clip_ellipse=0.95)
    return _refine_edges(m, img, 4), len(boxes)


def _people(self, key, img):
    """→ (REFINE² float mask, number of people)."""
    boxes = self._person_boxes(img)
    if not boxes:
        return None, 0
    m = self._union(key, img, boxes, 1.04)
    return _refine_edges(m, img, 5), len(boxes)


AIEngine.sky = _sky
AIEngine._face_boxes = _face_boxes
AIEngine._person_boxes = _person_boxes
AIEngine._sam_box = _sam_box
AIEngine._union = _union
AIEngine.faces = _faces
AIEngine.people = _people


_engine: AIEngine | None = None
_elock = threading.Lock()


def engine() -> AIEngine:
    global _engine
    if _engine is None:
        with _elock:
            if _engine is None:
                _engine = AIEngine()
    return _engine
