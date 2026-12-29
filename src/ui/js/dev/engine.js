// BagBridge 3 — GPU develop engine (WebGL2, floating point) — phase 5, multi-pass since phase 6b. Written by Claude.
//
// Passes (all in "work" pixels: the canvas, an export tile with its margin, or a snapshot):
//  1. BASE   work px → output px (crop) → source px through the inverse geometry (geom.js: straighten, keystone,
//            90° rotation, Lensfun distortion), lateral CA, lens vignetting, white balance (camera space) with
//            clipped-sensel handling, camera → linear Rec.2020, exposure.                       → A (RGBA32F, a = inside the crop and on image data)
//  2. NR     joint-bilateral noise reduction, separable (H then V), luminance and colour separately, on a
//            perceptual YCbCr of the linear data.                                                → N (RGBA32F)
//  3. BLUR   log-luminance blurs: sharpening radius and structure radius (full rate, separable), clarity radius
//            (quarter rate, separable).                                                         → B (RG16F), Q (R16F)
//  4. FINAL  detail (sharpening with threshold/halo control, structure, clarity on log luminance) →
//            saturation/vibrance (OKLab) → highlights/shadows → contrast → filmic shoulder → blacks → brightness →
//            creative stage (colour editor, B&W, colour balance, curves, film, LUT, split toning, vignette, grain) →
//            output primaries → transfer function → dither.
// Detail radii are given in output pixels and scaled to work pixels, so the 100 % view equals the export; the export
// renders tiles with a margin wide enough for the largest blur, so tiles join without seams.

const VS = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform vec2 uWork;          // work size (px)
uniform vec2 uOrigin;        // output px of the work pixel (0,0) (top-left)
uniform float uStep;         // output px per work px
out vec4 frag;
vec2 workPx() { return vec2(gl_FragCoord.x, uWork.y - gl_FragCoord.y); }       // top-left origin, pixel centres
vec2 outPx() { return uOrigin + workPx() * uStep; }
float gw(float x, float s) { return exp(-x * x / (2.0 * s * s)); }
`;

// ------------------------------------------------------------------ pass 1: geometry + linear develop
// geometry shared by the base and mask passes: output px → source px (identical to geom.js outToSrc)
const GEO = `
uniform vec4 uG0, uG1, uG2, uG3, uG4;   // geometry (geom.js shaderGeo)
uniform vec2 uOut;           // output size (px)
vec2 frameToSrc(vec2 p) {
  p = p / uG1.x - uG1.yz;
  vec2 n = p / uG2.w;
  float w = max(1.0 - (uG2.y * n.y + uG2.z * n.x), 0.05);
  n = n / w * uG3.xy;
  p = n * uG2.w;
  int rot = int(uG3.z + 0.5);
  for (int i = 0; i < 3; i++) { if (i < rot) p = vec2(p.y, -p.x); }
  if (uG3.w != 0.0) {
    float r2 = dot(p, p) / (uG4.z * uG4.z);
    p *= 1.0 - uG3.w + uG3.w * r2;
  }
  return p + uG4.xy * 0.5;
}
vec2 mapToSrc(vec2 o) {
  vec2 q = uG0.xy + o - uG0.zw * 0.5;
  float c = uG1.w, s = uG2.x;
  return frameToSrc(vec2(c * q.x + s * q.y, -s * q.x + c * q.y));
}
`;

const FS_BASE = HEAD + GEO + `
uniform sampler2D uSrc;      // preview (whole image) or export region
uniform vec4 uSrcRect;       // region of uSrc in source px: x0, y0, x1, y1
uniform sampler2D uDetail;   // full-resolution region (100 % view)
uniform vec4 uDetailRect;
uniform bool uHasDetail;
uniform float uLensVig;
uniform vec2 uCamVig;       // "As the camera": radial gain in EV (a·r² + b·r⁴) of the camera JPEG's vignetting correction
uniform vec3 uWB;
uniform float uMinWB;
uniform mat3 uCam;
uniform float uExposure;
// retouch (phase 9, 2.x "retouch"): spots in source px, 8 texels per spot (see retouchTexture)
uniform sampler2D uRt;
uniform int uRtN;

vec3 sampleAt(vec2 sp) {
  sp = clamp(sp, vec2(0.5), uG4.xy - 0.5);
  if (uHasDetail && sp.x >= uDetailRect.x + 1.0 && sp.y >= uDetailRect.y + 1.0 && sp.x <= uDetailRect.z - 1.0 && sp.y <= uDetailRect.w - 1.0)
    return texture(uDetail, (sp - uDetailRect.xy) / (uDetailRect.zw - uDetailRect.xy)).rgb;
  return texture(uSrc, (sp - uSrcRect.xy) / (uSrcRect.zw - uSrcRect.xy)).rgb;
}
// dust / heal / clone: the spot takes the source patch; heal multiplies it by the ratio of two planes fitted on the
// rings around destination and source, so the patch takes the light and colour of its new place
vec3 sampleRt(vec2 sp) {
  vec3 c = sampleAt(sp);
  for (int i = 0; i < 256; i++) {
    if (i >= uRtN) break;
    vec4 a = texelFetch(uRt, ivec2(0, i), 0);
    vec2 d = sp - a.xy;
    if (abs(d.x) >= a.z || abs(d.y) >= a.z) continue;
    float dist = length(d) / a.z;
    if (dist >= 1.0) continue;
    vec4 b = texelFetch(uRt, ivec2(1, i), 0);
    vec3 s = sampleAt(b.xy + d);
    if (b.w > 0.5) {
      vec2 u = d / a.z;
      vec3 df = texelFetch(uRt, ivec2(2, i), 0).rgb + texelFetch(uRt, ivec2(3, i), 0).rgb * u.x + texelFetch(uRt, ivec2(4, i), 0).rgb * u.y;
      vec3 sf = texelFetch(uRt, ivec2(5, i), 0).rgb + texelFetch(uRt, ivec2(6, i), 0).rgb * u.x + texelFetch(uRt, ivec2(7, i), 0).rgb * u.y;
      s *= clamp(max(df, vec3(1e-5)) / max(sf, vec3(1e-5)), 0.0, 8.0);
    }
    float w = (1.0 - smoothstep(1.0 - a.w, 1.0, dist)) * b.z;
    c = mix(c, s, w);
  }
  return c;
}
vec3 src3(vec2 sp) { return uRtN > 0 ? sampleRt(sp) : sampleAt(sp); }
void main() {
  vec2 o = outPx();
  float inside = (o.x >= 0.0 && o.y >= 0.0 && o.x <= uOut.x && o.y <= uOut.y) ? 1.0 : 0.0;
  o = clamp(o, vec2(0.5), uOut - 0.5);                   // outside the crop: extend the edge (no dark halos in blurs)
  vec2 sp = mapToSrc(o);
  if (any(lessThan(sp, vec2(-0.5))) || any(greaterThan(sp, uG4.xy + 0.5))) inside = 0.0;   // no image data here
  vec3 cam;
  vec2 ctr = uG4.xy * 0.5;
  if (uG4.w != 0.0) {
    vec2 d = sp - ctr;
    cam = vec3(src3(ctr + d * (1.0 + uG4.w)).r, src3(sp).g, src3(ctr + d * (1.0 - uG4.w)).b);
  } else {
    cam = src3(sp);
  }
  if (uLensVig > 0.0) {
    float r = length(sp - ctr) / (0.5 * length(uG4.xy));
    float r2 = r * r;
    cam /= max(0.25, 1.0 - uLensVig * (0.6 * r2 + 0.4 * r2 * r2));
  }
  float clipAmt = smoothstep(0.94, 1.0, max(cam.r, max(cam.g, cam.b)));
  vec3 wb = cam * uWB;
  wb = mix(wb, min(wb, vec3(uMinWB)), clipAmt);
  vec3 rec = max(uCam * wb, vec3(0.0)) * uExposure;
  if (uLensVig <= 0.0 && (uCamVig.x != 0.0 || uCamVig.y != 0.0)) {
    float r = length(sp - ctr) / (0.5 * length(uG4.xy));
    float r2 = r * r;
    rec *= exp2(uCamVig.x * r2 + uCamVig.y * r2 * r2);
  }
  frag = vec4(rec, inside);
}`;

// ------------------------------------------------------------------ pass 1b: layer masks (phase 6c)
// Masks live in source coordinates: raster masks (brush, AI; 2048² per layer in a texture array, stretched over the
// source) and vector gradients (linear / radial, source px). Output: weight of layers 0-3 (uHalf 0) or 4-7 (uHalf 1).
// ------------------------------------------------------------------ focus mask (2.x "Focus Mask", F; 2026-12-29)
// Sharpness measured on the preview source (2560 px) at its own pixel pitch, not on the screen image: zoomed out, the
// downscaled view would look sharp everywhere. Several samples per screen pixel (max), so thin sharp detail is kept.
const FS_FOCUS = HEAD + GEO + `
uniform sampler2D uSrc;
uniform vec4 uSrcRect;
uniform vec2 uTexel;          // source px per preview texel
uniform float uFExp;          // exposure × white balance level, so the threshold does not depend on the brightness
float lumAt(vec2 sp) {
  vec3 c = texture(uSrc, (sp - uSrcRect.xy) / (uSrcRect.zw - uSrcRect.xy)).rgb;
  return sqrt(clamp(dot(c, vec3(0.3, 0.5, 0.2)) * uFExp, 0.0, 1.0));
}
float sharpAt(vec2 sp) {
  vec2 t = uTexel * 1.15;
  float c0 = lumAt(sp);
  float nL = lumAt(sp - vec2(t.x, 0.0)), nR = lumAt(sp + vec2(t.x, 0.0)), nU = lumAt(sp - vec2(0.0, t.y)), nD = lumAt(sp + vec2(0.0, t.y));
  float nUL = lumAt(sp + vec2(-t.x, -t.y)), nUR = lumAt(sp + vec2(t.x, -t.y)), nDL = lumAt(sp + vec2(-t.x, t.y)), nDR = lumAt(sp + vec2(t.x, t.y));
  float lap = abs(8.0 * c0 - (nL + nR + nU + nD + nUL + nUR + nDL + nDR));
  float gx = abs((nUR + 2.0 * nR + nDR) - (nUL + 2.0 * nL + nDL));
  float gy = abs((nDL + 2.0 * nD + nDR) - (nUL + 2.0 * nU + nUR));
  return lap * 1.35 + (gx + gy) * 0.42;
}
void main() {
  vec2 o = outPx();
  vec2 sp = mapToSrc(o);
  float fp = length(mapToSrc(o + vec2(uStep, 0.0)) - sp);   // source px per screen px
  float s = sharpAt(sp);
  if (fp > uTexel.x * 1.5) {
    vec2 d = vec2(uStep / 3.0);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) continue;
      s = max(s, sharpAt(mapToSrc(o + vec2(float(i), float(j)) * d)));
    }
  }
  frag = vec4(s, 0.0, 0.0, 1.0);
}`;

const FS_MASK = HEAD + GEO + `
precision highp sampler2DArray;
uniform sampler2DArray uMasks;
uniform int uHalf;
uniform int uLN;
uniform vec4 uLM[8];         // raster on, fill, inverted, opacity × visible
uniform vec4 uGA[16];        // gradient: type (1 linear, 2 radial), layer, feather, angle
uniform vec4 uGB[16];        // linear: x0, y0, x1, y1 — radial: cx, cy, rx, ry (source px)
uniform int uGN;
float layerW(int i, vec2 sp) {
  vec4 lm = uLM[i];
  float m = 0.0;
  if (lm.y > 0.5) m = 1.0;
  else {
    if (lm.x > 0.5) m = texture(uMasks, vec3(sp / uG4.xy, float(i))).r;
    for (int g = 0; g < 16; g++) {
      if (g >= uGN) break;
      if (int(uGA[g].y + 0.5) != i) continue;
      vec4 b = uGB[g];
      float v;
      if (uGA[g].x < 1.5) {
        vec2 d = b.zw - b.xy;
        float t = dot(sp - b.xy, d) / max(dot(d, d), 1e-6);
        v = 1.0 - smoothstep(0.0, 1.0, t);
      } else {
        float c = cos(uGA[g].w), s = sin(uGA[g].w);
        vec2 q = sp - b.xy;
        q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y) / max(b.zw, vec2(1e-3));
        v = 1.0 - smoothstep(1.0 - max(uGA[g].z, 0.01), 1.0, length(q));
      }
      m = max(m, v);
    }
  }
  if (lm.z > 0.5) m = 1.0 - m;
  return clamp(m * lm.w, 0.0, 1.0);
}
void main() {
  vec2 sp = mapToSrc(clamp(outPx(), vec2(0.5), uOut - 0.5));
  vec4 w = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    int i = uHalf * 4 + k;
    if (i < uLN) w[k] = layerW(i, sp);
  }
  frag = w;
}`;

// ------------------------------------------------------------------ pass 2: noise reduction (separable, H then V)
const FS_NR = HEAD + `
uniform sampler2D uIn;       // H: linear rec (A) — V: YCbCr from the H pass
uniform sampler2D uOrig;     // V: A (original luminance for the blend)
uniform bool uVert;
uniform vec4 uNR;            // luma sigma (work px), luma range, chroma sigma (work px), chroma range on luma
uniform float uLumaAmt;
const vec3 KY = vec3(0.2627, 0.6780, 0.0593);
vec3 toYCC(vec3 rec) {
  vec3 e = pow(max(rec, vec3(0.0)), vec3(1.0 / 2.4));
  float y = dot(e, KY);
  return vec3(y, e.b - y, e.r - y);
}
vec3 fetchYCC(ivec2 p) {
  ivec2 sz = textureSize(uIn, 0);
  p = clamp(p, ivec2(0), sz - 1);
  vec3 v = texelFetch(uIn, p, 0).rgb;
  return uVert ? v : toYCC(v);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 dir = uVert ? ivec2(0, 1) : ivec2(1, 0);
  vec3 c0 = fetchYCC(p);
  // luminance
  float yl = c0.x;
  if (uNR.x > 0.2) {
    float sw = 0.0, sy = 0.0, ir = 1.0 / (2.0 * uNR.y * uNR.y);
    int K = min(int(ceil(uNR.x * 3.0)), 12);
    for (int i = -12; i <= 12; i++) {
      if (i < -K || i > K) continue;
      float y = fetchYCC(p + dir * i).x;
      float d = y - c0.x;
      float w = gw(float(i), uNR.x) * exp(-d * d * ir);
      sw += w; sy += w * y;
    }
    yl = sy / sw;
  }
  // colour
  vec2 cc = c0.yz;
  if (uNR.z > 0.2) {
    float st = max(1.0, uNR.z * 3.0 / 16.0);
    float sw = 0.0, ir = 1.0 / (2.0 * uNR.w * uNR.w);
    vec2 sc = vec2(0.0);
    int K = min(int(ceil(uNR.z * 3.0 / st)), 16);
    for (int i = -16; i <= 16; i++) {
      if (i < -K || i > K) continue;
      int off = int(floor(float(i) * st + 0.5));
      vec3 v = fetchYCC(p + dir * off);
      float d = v.x - c0.x;
      float w = gw(float(off), uNR.z) * exp(-d * d * ir);
      sw += w; sc += w * v.yz;
    }
    cc = sc / sw;
  }
  if (!uVert) { frag = vec4(yl, cc, 1.0); return; }
  float y0 = toYCC(texelFetch(uOrig, p, 0).rgb).x;
  float y = mix(y0, yl, uLumaAmt);
  float r = cc.y + y, b = cc.x + y;
  float g = (y - KY.r * r - KY.b * b) / KY.g;
  vec3 e = max(vec3(r, g, b), vec3(0.0));
  frag = vec4(pow(e, vec3(2.4)), 1.0);
}`;

// ------------------------------------------------------------------ pass 3: log-luminance blurs
const LOGL = `
float logL(vec3 rec) { return log2(dot(rec, vec3(0.2627, 0.6780, 0.0593)) + 0.004); }`;

const FS_BLUR = HEAD + LOGL + `
uniform sampler2D uIn;       // H: linear rec — V: H result (r = sharpen blur, g = structure blur)
uniform bool uVert;
uniform vec2 uSig;           // sharpening sigma, structure sigma (work px)
float val(ivec2 p, int ch) {
  ivec2 sz = textureSize(uIn, 0);
  p = clamp(p, ivec2(0), sz - 1);
  vec4 v = texelFetch(uIn, p, 0);
  return uVert ? (ch == 0 ? v.r : v.g) : logL(v.rgb);
}
float blur1(ivec2 p, ivec2 dir, int ch, float sig) {
  if (sig < 0.25) return val(p, ch);
  float st = max(1.0, sig * 3.0 / 24.0);
  int K = min(int(ceil(sig * 3.0 / st)), 24);
  float sw = 0.0, s = 0.0;
  for (int i = -24; i <= 24; i++) {
    if (i < -K || i > K) continue;
    int off = int(floor(float(i) * st + 0.5));
    float w = gw(float(off), sig);
    sw += w; s += w * val(p + dir * off, ch);
  }
  return s / sw;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 dir = uVert ? ivec2(0, 1) : ivec2(1, 0);
  frag = vec4(blur1(p, dir, 0, uSig.x), blur1(p, dir, 1, uSig.y), 0.0, 1.0);
}`;

const FS_DOWN = HEAD + LOGL + `
uniform sampler2D uIn;       // linear rec at work rate → log luminance at quarter rate (4×4 mean)
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy) * 4;
  ivec2 sz = textureSize(uIn, 0);
  float s = 0.0;
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) s += logL(texelFetch(uIn, min(q + ivec2(i, j), sz - 1), 0).rgb);
  frag = vec4(s / 16.0, 0.0, 0.0, 1.0);
}`;

const FS_QBLUR = HEAD + `
uniform sampler2D uIn;       // quarter-rate log luminance (linear filtering)
uniform vec2 uDir;           // (1,0) or (0,1)
uniform float uSig;          // sigma in quarter px
void main() {
  vec2 sz = vec2(textureSize(uIn, 0));
  vec2 uv = gl_FragCoord.xy / sz;
  float st = max(1.0, uSig * 3.0 / 24.0);
  int K = min(int(ceil(uSig * 3.0 / st)), 24);
  float sw = 0.0, s = 0.0;
  for (int i = -24; i <= 24; i++) {
    if (i < -K || i > K) continue;
    float off = float(i) * st;
    float w = gw(off, uSig);
    sw += w; s += w * texture(uIn, uv + uDir * off / sz).r;
  }
  frag = vec4(s / sw, 0.0, 0.0, 1.0);
}`;

// ------------------------------------------------------------------ pass 4: detail, tone, creative, output
const FS_FINAL = HEAD + LOGL + `
uniform sampler2D uRec;      // linear Rec.2020 after NR (or A)
uniform sampler2D uBase;     // A (alpha = inside the crop)
uniform sampler2D uBlur;     // r = sharpening blur, g = structure blur (log luminance)
uniform sampler2D uQ;        // clarity blur (quarter rate)
uniform vec2 uQSize;
uniform vec4 uSharp;         // amount, threshold (log2), halo limit, enabled (1/0)
uniform vec2 uStruct;        // structure amount, clarity amount
uniform vec2 uOut;
uniform float uContrast, uBrightness, uSaturation, uVibrance;
uniform float uHighlights, uShadows, uWhite, uBlacks;
uniform mat3 uOutM;          // linear Rec.2020 → output primaries
uniform int uTrc;            // 0 sRGB, 1 gamma, 2 linear
uniform float uGamma;
uniform bool uDither, uClipWarn, uOpaque;
uniform bool uFocusOn;       // focus mask (screen only)
uniform int uWOut;           // style layer (2026-12-29): index whose weight goes to alpha, −1 none
float gWOut = 0.0;
uniform sampler2D uFocus;
uniform float uFocusThr;
uniform vec3 uFocusCol;
// creative stage
uniform sampler2D uCurves;
uniform bool uHasCurves;
uniform vec3 uCE[8];
uniform bool uHasCE;
uniform bool uBW;
uniform float uBWW[6];
uniform vec3 uSplitSh, uSplitHi;
uniform vec3 uToneSh, uToneHi;   // split toning of colour pictures (phase 9, Lightroom-style): additive tints
uniform float uToneBal;
uniform vec4 uCB[3];
uniform bool uHasCB;
uniform sampler3D uFilm;
uniform float uFilmAmt, uFilmN;
uniform sampler3D uLut;
uniform float uLutAmt, uLutN;
uniform sampler3D uCamLut;   // "As the camera": residual colour table on encoded sRGB, before the curves
uniform float uCamLutAmt, uCamLutN;
// film simulations on layers (phase 9): up to 3 layers carry their own film table, weighted by their mask
uniform sampler3D uLF0, uLF1, uLF2;
uniform vec3 uLFAmt, uLFN;
uniform ivec3 uLFIdx;        // layer index of each film slot, −1 = unused
vec3 gLF = vec3(0.0);        // mask weight of each film slot at this pixel (set in main)
uniform vec4 uVig;
uniform float uVigHi;
uniform vec3 uGrain;
uniform vec2 uImg;           // output image size in px (vignette, grain)
// local adjustments (phase 6c): per-layer deltas blended by the mask weights
uniform int uLN;
uniform sampler2D uM0, uM1;
uniform vec4 uLA[8];         // exposure EV, contrast, brightness, saturation
uniform vec4 uLB[8];         // highlights, shadows, clarity, structure
uniform vec4 uLC[8];         // temperature, tint (EV), hue shift (rad), -
uniform vec4 uLR[8];         // colour range (phase 9): on, hue (rad, OKLCh), half width (rad), feather (rad)
uniform vec4 uLS[8];         // colour range: chroma min, chroma max, lightness min, lightness max (OKLab)
uniform bool uHasRange;
uniform vec4 uLY[8];         // luminosity range (phase 9, 2.x lumaRange): on, min, max, feather (0..1, displayed lightness)
uniform bool uHasLuma;
uniform bool uHasB, uHasQ;
uniform int uShowMask;       // layer index whose mask is shown in red, −1 none
const vec3 LUMA = vec3(0.2627, 0.6780, 0.0593);

vec3 toOklab(vec3 rec) {       // linear Rec.2020 → OKLab (via LMS)
  mat3 m1 = mat3(0.6167557, 0.2651332, 0.1001026, 0.3601983, 0.6358555, 0.2040211, 0.0230435, 0.0990134, 0.6956744);
  vec3 lms = m1 * rec;          // m1 is written column by column
  lms = sign(lms) * pow(abs(lms), vec3(1.0 / 3.0));
  return lms * mat3(0.2104542553, 0.7936177850, -0.0040720468, 1.9779984951, -2.4285922050, 0.4505937099,
                    0.0259040371, 0.7827717662, -0.8086757660);
}
// skin tone (phase 9, 2.x/Capture One "Skin Tone"): target in OKLab, soft hue window, chroma gate, lightness window
uniform vec4 uSkT;           // target OKLab L, a, b; mode (0 off, 1 on, 2 view the selection: the rest in grey)
uniform vec2 uSkR;           // half hue range, feather (rad)
uniform vec3 uSkU;           // uniformity: hue, chroma, lightness (0..1)
uniform vec3 uSkA;           // amount: hue (rad), chroma (factor − 1), lightness (EV)
uniform float uSkS;          // skin smoothing 0..1 (detail stage)
float skinW(vec3 lab, bool useL) {
  float C = length(lab.yz), h = atan(lab.z, lab.y), ht = atan(uSkT.z, uSkT.y);
  float d = abs(mod(h - ht + 3.14159265, 6.28318531) - 3.14159265);
  float w = (1.0 - smoothstep(uSkR.x, uSkR.x + max(uSkR.y, 1e-3), d)) * smoothstep(0.012, 0.035, C);
  if (useL) w *= 1.0 - smoothstep(0.22, 0.42, abs(lab.x - uSkT.x));
  return w;
}
// colour range mask (phase 9, Capture One "create masked layer from colour"): soft hue window on OKLCh hue,
// chroma and lightness windows; low-chroma pixels fade out of hue selections (their hue is meaningless)
float rangeW(vec3 lab, vec4 r, vec4 s) {
  float C = length(lab.yz), h = atan(lab.z, lab.y);
  float d = abs(mod(h - r.y + 3.14159265, 6.28318531) - 3.14159265);
  float wh = 1.0 - smoothstep(r.z, r.z + max(r.w, 1e-3), d);
  wh *= smoothstep(0.0, 0.025, C);
  float wc = smoothstep(s.x - 0.012, s.x + 0.012, C) * (1.0 - smoothstep(s.y - 0.012, s.y + 0.012, C));
  float wl = smoothstep(s.z - 0.04, s.z + 0.04, lab.x) * (1.0 - smoothstep(s.w - 0.04, s.w + 0.04, lab.x));
  return wh * wc * wl;
}
vec3 fromOklab(vec3 lab) {
  vec3 lms = lab * mat3(1.0, 0.3963377774, 0.2158037573, 1.0, -0.1055613458, -0.0638541728, 1.0, -0.0894841775, -1.2914855480);
  lms = lms * lms * lms;
  return lms * mat3(2.1399067, -1.2463894, 0.1064826, -0.8847358, 2.1632309, -0.2784951, -0.0485726, -0.4549439, 1.5035165);
}

float encode(float v) {
  v = clamp(v, 0.0, 1.0);
  if (uTrc == 0) return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1.0 / 2.4) - 0.055;
  if (uTrc == 1) return pow(v, 1.0 / uGamma);
  return v;
}

// Integer hash (PCG 3D): the old fract(sin(…)) hash loses precision on Apple GPUs at large arguments and made the grain
// repeat in streaks and patterns.
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
float u01(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
float hash(vec2 p) { return u01(pcg3(uvec3(floatBitsToUint(p.x), floatBitsToUint(p.y), 0x9e3779b9u)).x); }
// unit Gaussian value of grid cell c (Box–Muller)
float gcell(ivec2 c, uint seed) {
  uvec3 h = pcg3(uvec3(uvec2(c + 65536), seed));
  return sqrt(-2.0 * log(max(u01(h.x), 1e-7))) * cos(6.28318531 * u01(h.y));
}
float glayer(vec2 p, uint seed) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 c = ivec2(i);
  return mix(mix(gcell(c, seed), gcell(c + ivec2(1, 0), seed), u.x), mix(gcell(c + ivec2(0, 1), seed), gcell(c + ivec2(1, 1), seed), u.x), u.y);
}
/** Film grain: Gaussian, band-limited to the grain size, three rotated and shifted grids so that no lattice shows.
 *  Unit variance on average. */
float grainNoise(vec2 p, uint seed) {
  const mat2 R1 = mat2(0.7986, 0.6018, -0.6018, 0.7986), R2 = mat2(0.2924, -0.9563, 0.9563, 0.2924);
  float n = glayer(p, seed) + glayer(R1 * p + vec2(37.13, 11.71), seed + 101u) + glayer(R2 * p + vec2(-23.57, 51.29), seed + 211u);
  return n * 0.7368;
}

const mat3 REC2SRGB = mat3(1.660491, -0.124550, -0.018151, -0.587641, 1.132900, -0.100579, -0.072850, -0.008349, 1.118730);
const mat3 SRGB2REC = mat3(0.627404, 0.069097, 0.016391, 0.329283, 0.919540, 0.088013, 0.043313, 0.011362, 0.895595);
float encS(float v) { float a = abs(v); return sign(v) * (a <= 0.0031308 ? a * 12.92 : 1.055 * pow(a, 1.0 / 2.4) - 0.055); }
float decS(float v) { float a = abs(v); return sign(v) * (a <= 0.04045 ? a / 12.92 : pow((a + 0.055) / 1.055, 2.4)); }
vec3 encV(vec3 v) { return vec3(encS(v.r), encS(v.g), encS(v.b)); }
vec3 decV(vec3 v) { return vec3(decS(v.r), decS(v.g), decS(v.b)); }

float vnoise(vec2 p) {         // smooth value noise
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

vec3 lut3(sampler3D t, float n, vec3 e) {
  vec3 c = clamp(e, 0.0, 1.0);
  return texture(t, c * ((n - 1.0) / n) + 0.5 / n).rgb + (e - c);      // out-of-range part passes through
}

float hueW(float h, float center) {
  float d = abs(mod(h - center + 3.14159265, 6.2831853) - 3.14159265);
  return exp(-d * d / (2.0 * 0.36 * 0.36));
}

vec3 creative(vec3 y, vec2 guv) {
  const float CEH[8] = float[8](0.48, 0.98, 1.92, 2.48, 3.40, 4.60, 5.25, 5.75);   // OKLCh hue of the 8 bands
  const float BWH[6] = float[6](0.48, 1.92, 2.48, 3.40, 4.60, 5.75);
  if (uSkT.w > 0.5) {
    vec3 lab = toOklab(max(y, vec3(0.0)));
    float w = skinW(lab, true);
    if (uSkT.w > 1.5) {
      lab.yz *= w;                                // view: only the selected skin keeps its colour
    } else if (w > 0.0) {
      float C = length(lab.yz), h = atan(lab.z, lab.y);
      float Ct = length(uSkT.yz), ht = atan(uSkT.z, uSkT.y);
      float dh = mod(ht - h + 3.14159265, 6.28318531) - 3.14159265;
      h += dh * uSkU.x * w;                       // uniformity: pull towards the reference
      C = mix(C, Ct, uSkU.y * w);
      lab.x = mix(lab.x, uSkT.x, uSkU.z * w * 0.6);
      h += uSkA.x * w;                            // amount
      C *= max(0.0, 1.0 + uSkA.y * w);
      lab.x *= exp2(uSkA.z * w);
      lab.yz = C * vec2(cos(h), sin(h));
    }
    y = max(fromOklab(lab), vec3(0.0));
  }
  if (uHasCE || uBW) {
    vec3 lab = toOklab(max(y, vec3(0.0)));
    float C = length(lab.yz), h = atan(lab.z, lab.y);
    if (h < 0.0) h += 6.2831853;
    float cw = smoothstep(0.008, 0.05, C);
    if (uHasCE) {
      vec3 acc = vec3(0.0); float ws = 0.0;
      for (int i = 0; i < 8; i++) { float w = hueW(h, CEH[i]); acc += w * uCE[i]; ws += w; }
      acc /= max(ws, 1.0);
      h += acc.x * cw;
      C *= max(0.0, 1.0 + acc.y * cw);
      lab.x *= exp2(acc.z * 0.6 * cw);
      lab.yz = C * vec2(cos(h), sin(h));
    }
    if (uBW) {
      float adj = 0.0;
      for (int i = 0; i < 6; i++) adj += hueW(h, BWH[i]) * uBWW[i];
      lab.x = clamp(lab.x * exp2(adj * 1.2 * smoothstep(0.0, 0.12, C)), 0.0, 2.0);
      lab.yz = vec2(0.0);
    }
    y = max(fromOklab(lab), vec3(0.0));
  }
  if (uHasCB) {
    float L = clamp(encS(dot(y, LUMA)), 0.0, 1.0);
    float sh = 1.0 - smoothstep(0.0, 0.5, L), hi = smoothstep(0.5, 1.0, L), md = max(0.0, 1.0 - sh - hi);
    vec3 tint = sh * uCB[0].rgb + md * uCB[1].rgb + hi * uCB[2].rgb;
    float lift = sh * uCB[0].a + md * uCB[1].a + hi * uCB[2].a;
    y = max(y * exp2(tint + lift), vec3(0.0));
  }
  vec3 e = encV(REC2SRGB * y);
  if (uCamLutAmt > 0.0) {
    vec3 c = clamp(e, 0.0, 1.0);
    e += uCamLutAmt * texture(uCamLut, c * ((uCamLutN - 1.0) / uCamLutN) + 0.5 / uCamLutN).rgb;
  }
  if (uHasCurves) {
    vec3 c = clamp(e, 0.0, 1.0);
    vec3 k = c * (255.0 / 256.0) + 0.5 / 256.0;
    e = vec3(texture(uCurves, vec2(k.r, 0.5)).r, texture(uCurves, vec2(k.g, 0.5)).g, texture(uCurves, vec2(k.b, 0.5)).b) + (e - c);
    float l = clamp(dot(e, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    e += texture(uCurves, vec2(l * (255.0 / 256.0) + 0.5 / 256.0, 0.5)).a - l;
  }
  if (uFilmAmt > 0.0) e = mix(e, lut3(uFilm, uFilmN, e), uFilmAmt);
  vec3 lf = gLF * uLFAmt;
  if (lf.x > 0.0) e = mix(e, lut3(uLF0, uLFN.x, e), lf.x);
  if (lf.y > 0.0) e = mix(e, lut3(uLF1, uLFN.y, e), lf.y);
  if (lf.z > 0.0) e = mix(e, lut3(uLF2, uLFN.z, e), lf.z);
  if (uLutAmt > 0.0) e = mix(e, lut3(uLut, uLutN, e), uLutAmt);
  if (uBW) {
    float L = clamp(dot(e, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    e += uSplitSh * (1.0 - smoothstep(0.0, 0.55, L)) + uSplitHi * smoothstep(0.45, 1.0, L);
  } else if (dot(abs(uToneSh) + abs(uToneHi), vec3(1.0)) > 0.0) {
    float L = clamp(dot(e, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float pv = clamp(0.5 - uToneBal * 0.3, 0.15, 0.85);
    e += uToneSh * (1.0 - smoothstep(0.0, pv + 0.1, L)) * smoothstep(0.0, 0.08, L) + uToneHi * smoothstep(pv - 0.1, 1.0, L);
  }
  vec3 lin = decV(e);
  if (uVig.x != 0.0) {
    float ar = uImg.x / uImg.y;
    vec2 q = (guv - 0.5) * 2.0;
    q.x *= mix(1.0, ar, clamp(uVig.z, 0.0, 1.0)) / mix(1.0, sqrt(ar * ar + 1.0) / sqrt(2.0), clamp(uVig.z, 0.0, 1.0));
    float d = length(q) / 1.41421356;
    float v = smoothstep(uVig.y - uVig.w * 0.5, uVig.y + uVig.w * 0.5, d);
    float protect = uVig.x < 0.0 ? 1.0 - uVigHi * smoothstep(0.5, 1.0, dot(lin, vec3(0.2126, 0.7152, 0.0722))) : 1.0;
    lin *= exp2(uVig.x * 2.0 * v * protect);
  }
  if (uGrain.x > 0.0) {
    vec2 p = guv * uImg / max(uGrain.y, 0.5);
    float n = grainNoise(p, uint(max(uGrain.z, 0.0)) * 7919u + 17u) * 0.155;      // same strength as before, Gaussian
    float L = clamp(encS(dot(lin, vec3(0.2126, 0.7152, 0.0722))), 0.0, 1.0);
    e = encV(lin) + n * uGrain.x * 0.22 * (0.25 + 3.0 * L * (1.0 - L));
    lin = decV(e);
  }
  return SRGB2REC * lin;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float inside = texelFetch(uBase, p, 0).a;
  if (inside < 0.5 && !uOpaque) { frag = vec4(0.0); return; }
  vec3 rec = texelFetch(uRec, p, 0).rgb;
  vec4 LA = vec4(0.0), LB = vec4(0.0), LC = vec4(0.0);
  float wShow = 0.0;
  if (uLN > 0) {
    vec4 w0 = texelFetch(uM0, p, 0), w1 = texelFetch(uM1, p, 0);
    vec3 lab0 = uHasRange ? toOklab(max(rec, vec3(0.0))) : vec3(0.0);
    // displayed lightness for luminosity ranges: the global tone curve applied to the luminance (layer and local
    // adjustments are not counted, so the mask does not change while its own layer is being adjusted)
    float lumaD = 0.0;
    if (uHasLuma) {
      float Yl = max(dot(rec, LUMA), 1e-6);
      float xl = 0.18 * exp2(log2(Yl / 0.18) * (1.0 + uContrast));
      float yl = xl * (1.0 + xl / (uWhite * uWhite)) / (1.0 + xl);
      lumaD = clamp(encS(max((yl - uBlacks) / (1.0 - uBlacks), 0.0)), 0.0, 1.0);
    }
    for (int i = 0; i < 8; i++) {
      if (i >= uLN) break;
      float w = i < 4 ? w0[i] : w1[i - 4];
      if (uLR[i].x > 0.5) { float q = rangeW(lab0, uLR[i], uLS[i]); w *= uLR[i].x > 1.5 ? 1.0 - q : q; }
      if (uLY[i].x > 0.5) {
        vec4 r = uLY[i];
        float f = max(0.005, r.w);
        float lo = r.y <= 0.0 ? 1.0 : smoothstep(r.y - f, r.y + f, lumaD);
        float hi = r.z >= 1.0 ? 1.0 : 1.0 - smoothstep(r.z - f, r.z + f, lumaD);
        w *= lo * hi;
      }
      LA += w * uLA[i]; LB += w * uLB[i]; LC += w * uLC[i];
      if (i == uShowMask) wShow = w;
      if (i == uWOut) gWOut = w;
      if (i == uLFIdx.x) gLF.x = w; else if (i == uLFIdx.y) gLF.y = w; else if (i == uLFIdx.z) gLF.z = w;
    }
    rec *= exp2(LA.x + vec3(LC.x * 0.35 + LC.y * 0.15, -LC.y * 0.3, -LC.x * 0.35 + LC.y * 0.15));
  }
  float strA = uHasB ? uStruct.x + LB.w : 0.0, claA = uHasQ ? uStruct.y + LB.z : 0.0;
  // detail on log luminance
  bool skinSm = uSkS > 0.0 && uHasB;
  if (uSharp.w > 0.5 || strA != 0.0 || claA != 0.0 || skinSm) {
    float L = logL(rec), L2 = L;
    vec2 b = texelFetch(uBlur, p, 0).rg;
    if (uSharp.w > 0.5) {
      float d = L - b.r;
      d = sign(d) * max(abs(d) - uSharp.y, 0.0);
      d = clamp(d, -uSharp.z, uSharp.z);
      L2 += uSharp.x * d;
    }
    if (strA != 0.0) {
      float d = L - b.g;
      L2 += strA * (strA > 0.0 ? 0.6 * tanh(d / 0.6) : d);
    }
    if (claA != 0.0) {
      float q = texture(uQ, gl_FragCoord.xy / (4.0 * uQSize)).r;
      float d = L - q;
      float mid = exp(-pow(L - log2(0.18), 2.0) / (2.0 * 2.6 * 2.6));
      L2 += claA * (claA > 0.0 ? 0.55 * tanh(d / 0.55) * mid : d * 0.9);
    }
    if (skinSm) {                                 // skin smoothing: low-pass of small luminance detail, edges kept
      float w = skinW(toOklab(max(rec, vec3(0.0))), false);
      float d = L - b.g;
      L2 -= uSkS * 0.9 * w * d * (1.0 - smoothstep(0.12, 0.4, abs(d)));
    }
    rec *= exp2(L2 - L);
  }
  float sat = (1.0 + uSaturation) * (1.0 + LA.w) - 1.0;
  if (sat != 0.0 || uVibrance != 0.0 || LC.z != 0.0) {
    vec3 lab = toOklab(rec);
    float C = length(lab.yz);
    float k = (1.0 + sat) * (1.0 + uVibrance * (1.0 - smoothstep(0.02, 0.22, C)));
    lab.yz *= max(k, 0.0);
    if (LC.z != 0.0) {                         // layer hue shift (phase 9): rotation of the OKLab hue
      float c = cos(LC.z), sn = sin(LC.z);
      lab.yz = vec2(c * lab.y - sn * lab.z, sn * lab.y + c * lab.z);
    }
    rec = max(fromOklab(lab), vec3(0.0));
  }
  float Y = max(dot(rec, LUMA), 1e-6);
  float ev = log2(Y / 0.18);
  float adj = (uHighlights + LB.x) * 1.6 * smoothstep(0.0, 3.0, ev) + (uShadows + LB.y) * 1.8 * (1.0 - smoothstep(-7.0, -0.5, ev));
  rec *= exp2(adj);
  vec3 x = 0.18 * exp2(log2(max(rec, vec3(1e-8)) / 0.18) * (1.0 + uContrast + LA.y));
  vec3 y = x * (1.0 + x / (uWhite * uWhite)) / (1.0 + x);
  y = max((y - uBlacks) / (1.0 - uBlacks), vec3(0.0));
  if (uBrightness + LA.z != 0.0) y = pow(y, vec3(exp2(-(uBrightness + LA.z))));
  vec2 guv = clamp(outPx(), vec2(0.0), uOut) / uOut;
  y = creative(y, guv);
  vec3 o = uOutM * y;
  vec3 enc = vec3(encode(o.r), encode(o.g), encode(o.b));
  if (uFocusOn) {
    float fs = texelFetch(uFocus, p, 0).r, thr = mix(0.08, 0.72, uFocusThr);
    if (fs > thr) enc = mix(enc, uFocusCol, clamp((fs - thr) / max(0.06, thr * 0.85), 0.0, 0.86));
  }
  if (uClipWarn) {
    if (max(o.r, max(o.g, o.b)) >= 0.999) enc = vec3(1.0, 0.1, 0.1);
    else if (max(o.r, max(o.g, o.b)) <= 0.002) enc = vec3(0.1, 0.35, 1.0);
  }
  if (uShowMask >= 0) enc = mix(enc, vec3(1.0, 0.15, 0.15), wShow * 0.55);
  if (uDither) enc += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.yx + 0.37) - 1.0) / 255.0;
  frag = vec4(enc, uWOut >= 0 ? gWOut : 1.0);
}`;

import { curveTable } from "/js/dev/curves.js";
import { profileMods, filmId, filmLut } from "/js/dev/looks.js";
import { matchFn, decodeLut } from "/js/dev/camera-match.js";
import { geometry, shaderGeo } from "/js/dev/geom.js";

// Rec.2020 → sRGB and → Display P3 (linear, D65)
const REC_TO_SRGB = [[1.660491, -0.587641, -0.072850], [-0.124550, 1.132900, -0.008349], [-0.018151, -0.100579, 1.118730]];
const REC_TO_P3 = [[1.343578, -0.282180, -0.061399], [-0.065297, 1.075788, -0.010490], [0.002822, -0.019598, 1.016777]];

const colMajor = (m) => new Float32Array([m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]]);

/** Convert the server's uint16 LE RGB buffer to normalised floats. */
export function toFloat(buffer) {
  const u = new Uint16Array(buffer);
  const f = new Float32Array(u.length);
  for (let i = 0; i < u.length; i++) f[i] = u[i] * (1 / 65535);
  return f;
}

// Base look (what "0" on every slider means): a little brighter, contrastier and more saturated than the linear
// data, like the standard profiles of camera JPEGs and RAW converters. Tuned on the CC0 test RAWs (see REVIEW_LOG).
const BASE = { gain: 1.5, contrast: 0.24, saturation: 0.16 };

const CE_BANDS = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta"];
const BW_BANDS = ["red", "yellow", "green", "cyan", "blue", "magenta"];
const num = (v) => Number(v) || 0;

/** Hue (degrees) + saturation (0..100) of a colour-balance wheel → small RGB tint in EV. */
function wheelTint(w) {
  const h = (num(w && w.h) * Math.PI) / 180, sat = Math.min(100, Math.max(0, num(w && w.s))) / 100;
  const r = Math.cos(h), g = Math.cos(h - 2.0943951), b = Math.cos(h + 2.0943951);
  return [r * sat * 0.5, g * sat * 0.5, b * sat * 0.5, num(w && w.l) / 100 * 0.6];
}

// split toning of colour pictures: saturation 100 = TONE_K × the B/W toning strength (additive, as Lightroom; the
// importer's factors were measured against Camera Raw renderings, phase 9)
const TONE_K = 4;
function splitTone(hueDeg, sat) {
  const h = (num(hueDeg) * Math.PI) / 180, k = Math.min(400, Math.max(0, num(sat))) / 100 * 0.12;
  return [Math.cos(h) * k, Math.cos(h - 2.0943951) * k, Math.cos(h + 2.0943951) * k];
}

/**
 * Settings (2.x key names + v3 WB) → shader parameters. neutral: only the base look (before/after; geometry and lens
 * corrections stay so the view does not jump). meta: source description (fullSize). opts.editCrop: whole frame.
 */
export const MAX_STYLE_LAYERS = 3;

/** Settings of the photo with a style layer's style on top (the style's own local layers are not used). */
export function styleSettings(s, layer) {
  const st = JSON.parse(JSON.stringify((layer.style && layer.style.settings) || {}));
  delete st.layers;
  return { ...s, ...st, layers: s.layers };
}

export function params(s, wbMult, neutral = false, meta = null, opts = {}) {
  const P = paramsOne(s, wbMult, neutral, meta, opts);
  P.wOut = opts.wOut ?? -1;
  P.styles = [];
  // style layers: one more rendering each, with the style, blended by the layer's mask × opacity (engine._run)
  if (!neutral && !opts.noStyles && Array.isArray(s.layers)) {
    s.layers.slice(0, MAX_LAYERS).forEach((l, i) => {
      if (!l || !l.style || l.visible === false || !(num(l.opacity ?? 100) > 0) || P.styles.length >= MAX_STYLE_LAYERS) return;
      const ms = styleSettings(s, l);
      const wb = opts.wbFor ? opts.wbFor(ms) : wbMult;
      P.styles.push(params(ms, wb, false, meta, { ...opts, noStyles: true, wOut: i }));
    });
  }
  return P;
}

function paramsOne(s, wbMult, neutral = false, meta = null, opts = {}) {
  const geo = geometry(s, meta ? meta.fullSize : [1, 1], opts);
  const n = (k) => (neutral ? 0 : num(s[k]));
  const prof = s.cameraProfile || {};
  const pStrength = neutral ? 1 : num(prof.strength ?? 100) / 100;
  const pm = profileMods(prof.profile || "standard", pStrength);
  // "As the camera" (2026-12-29): tone curve + saturation measured on the camera JPEG inside the RAW
  const cm = prof.profile === "camera" && prof.match ? prof.match : null;
  const pre = cm ? matchFn(cm.pts, pStrength) : null;
  const cmK = Math.max(0, Math.min(1, pStrength));
  if (cm) pm.saturation += clampN(num(cm.sat), -0.5, 1) * cmK;
  const camLut = cm && cm.lut ? cm.lut : null;
  const camVig = cm && Array.isArray(cm.vig) ? [clampN(num(cm.vig[0]), -1.5, 1.5) * cmK, clampN(num(cm.vig[1]), -1.5, 1.5) * cmK] : [0, 0];
  const ce = neutral ? {} : (s.colorEditor || {});
  const ceArr = new Float32Array(24);
  let hasCE = false;
  CE_BANDS.forEach((band, i) => {
    const v = ce[band] || {}, pv = pm.ce[band] || [0, 0, 0];
    const dh = (num(v.h) + pv[0]) / 100 * 0.5, ds = (num(v.s) + pv[1]) / 100, dl = (num(v.l) + pv[2]) / 100;
    ceArr.set([dh, ds, dl], i * 3);
    if (dh || ds || dl) hasCE = true;
  });
  const bw = neutral ? {} : (s.bw || {});
  const bwOn = !!bw.enabled || pm.mono;
  const cb = neutral ? {} : (s.colorBalance || {});
  const cbArr = new Float32Array(12);
  ["shadows", "midtones", "highlights"].forEach((k, i) => cbArr.set(wheelTint(cb[k]), i * 4));
  const vp = neutral ? {} : (s.vignettePro || {});
  const gr = neutral ? {} : (s.grain || {});
  const fs = neutral ? {} : (s.filmSim || {});
  const lt = neutral ? {} : (s.lut || {});
  return {
    wb: wbMult,
    // exposureBias: merged HDR DNG scaled into 16 bit by 2^k (phase 9), multiplied back here
    exposure: Math.pow(2, n("exposure") + num(meta && meta.exposureBias)) * BASE.gain,
    contrast: BASE.contrast + pm.contrast + n("contrast") / 100 * 0.6,
    brightness: n("brightness") / 100 * 0.6,
    saturation: (1 + BASE.saturation + pm.saturation) * (1 + n("saturation") / 100) - 1,
    vibrance: n("vibrance") / 100,
    highlights: n("hdrHighlights") / 100,
    shadows: n("hdrShadows") / 100,
    white: 8 * Math.pow(2, -n("hdrWhites") / 100 * 1.5),
    blacks: -n("hdrBlacks") / 100 * 0.04,
    curves: neutral ? (pre ? curveTable({}, pre) : null) : curveTable(s, pre),
    ce: ceArr, hasCE,
    bw: bwOn, bwW: new Float32Array(BW_BANDS.map((k) => num(bw[k]) / 100)),
    splitSh: splitTone(bw.shHue ?? 215, bw.shSat), splitHi: splitTone(bw.hiHue ?? 42, bw.hiSat),
    toneSh: neutral ? [0, 0, 0] : splitTone(num((s.splitToning || {}).shHue), num((s.splitToning || {}).shSat) * TONE_K),
    toneHi: neutral ? [0, 0, 0] : splitTone(num((s.splitToning || {}).hiHue), num((s.splitToning || {}).hiSat) * TONE_K),
    toneBal: neutral ? 0 : clampN(num((s.splitToning || {}).balance) / 100, -1, 1),
    cb: cbArr, hasCB: cbArr.some((v) => v !== 0),
    film: filmId(fs.preset), filmAmt: filmId(fs.preset) ? num(fs.intensity ?? 100) / 100 : 0,
    lut: lt.name || "", lutAmt: lt.name ? num(lt.intensity ?? 100) / 100 : 0,
    camLut, camLutAmt: camLut ? cmK : 0, camVig,
    vig: [num(vp.amount) / 100, 0.35 + num(vp.midpoint ?? 50) / 100 * 0.8, num(vp.roundness) / 100 * 0.5 + 0.5, 0.15 + num(vp.feather ?? 50) / 100 * 0.9],
    vigHi: num(vp.highlights) / 100,
    grain: [num(gr.impact) / 100, 0.8 + num(gr.granularity ?? 35) / 100 * 3.2, num(gr.seed ?? 1)],
    geo, sg: shaderGeo(geo), det: detailParams(s, geo, neutral),
    layers: layerParams(neutral ? [] : s.layers, geo, opts.showMask),
    skin: skinParams(neutral ? null : s.skinTone, opts.skinView),
    retouch: neutral || !Array.isArray(s.retouch) ? [] : s.retouch.slice(0, MAX_RETOUCH),
  };
}


const clampN = (v, a, b) => Math.min(b, Math.max(a, v));
export const MASK_SIZE = 2048;

/** Detail parameters in OUTPUT pixels (scaled to work pixels per pass). */
function detailParams(s, G, neutral) {
  const long = Math.max(G.outW, G.outH);
  const sh = (!neutral && s.sharpen) || {};
  const dn = (!neutral && s.denoise) || {};
  const nl = clampN(num(dn.luma) / 100, 0, 1), nc = clampN(num(dn.chroma) / 100, 0, 1);
  const ld = clampN(num(dn.lumaDetail ?? 50) / 100, 0, 1), cd = clampN(num(dn.chromaDetail ?? 50) / 100, 0, 1);
  return {
    sharpA: neutral ? 0 : clampN(num(sh.amount) / 100, 0, 5) * 0.9,
    sharpR: clampN(num(sh.radius ?? 0.8), 0.3, 2.5),
    sharpT: clampN(num(sh.threshold ?? 1), 0, 10) * 0.006,
    sharpH: 0.6 - clampN(num(sh.halo) / 100, 0, 1) * 0.5,
    structure: neutral ? 0 : clampN(num(s.structure) / 100, -1, 1),
    structR: Math.max(1.5, 0.0012 * long),
    skinSmooth: neutral || !(s.skinTone && s.skinTone.enabled) ? 0 : clampN(num(s.skinTone.smooth) / 100, 0, 1),
    clarity: neutral ? 0 : clampN(num(s.clarity) / 100, -1, 1) * 0.9,
    clarR: 0.012 * long,
    nrLs: nl > 0 ? 0.8 + 1.7 * nl : 0, nrLr: (0.008 + 0.05 * nl) * (1.5 - ld), nrLa: Math.min(1, nl * 3),
    nrCs: nc > 0 ? 1.5 + 9 * nc : 0, nrCr: 0.3 + (0.03 - 0.3) * cd,
  };
}

export const MAX_LAYERS = 8;
export const MAX_RETOUCH = 256;
/** 2.x retouch radius (units of width / 1200) → source px. */
export const retouchRadius = (spot, W) => Math.max(3, (Number(spot.r) || 20) * (W / 1200));
export const MAX_LAYER_FILMS = 3;
const MAX_GRADIENTS = 16;

/**
 * Layers (2.x `layers`, v3 gradients) → mask + local adjustment uniforms. Layer i uses slice i of the mask array.
 * Local sliders use the global scales: exposure in EV, others −100..100.
 */
function layerParams(layers, G, showMask) {
  const list = (Array.isArray(layers) ? layers : []).slice(0, MAX_LAYERS);
  const L = { n: list.length, ids: list.map((l) => l.id), M: new Float32Array(32), A: new Float32Array(32),
    B: new Float32Array(32), C: new Float32Array(32), GA: new Float32Array(64), GB: new Float32Array(64), gn: 0,
    R: new Float32Array(32), S: new Float32Array(32), hasRange: false, needStruct: false, needClar: false, show: -1,
    Y: new Float32Array(32), hasLuma: false,
    films: [] };       // film on layers (phase 9): [{idx, id, amt}], at most MAX_LAYER_FILMS
  list.forEach((l, i) => {
    const st = l.settings || {};
    const op = l.visible === false ? 0 : clampN(num(l.opacity ?? 100) / 100, 0, 1);
    // colour range (phase 9): {on, hue°, range°, feather°, satMin, satMax, lumMin, lumMax} (sat/lum 0..100)
    const cr = l.colorRange && l.colorRange.on ? l.colorRange : null;
    const hasShape = !!(l.maskFile || l.raster || (Array.isArray(l.gradients) && l.gradients.length));
    if (cr) {
      const deg = Math.PI / 180;
      L.R.set([cr.invert ? 2 : 1, num(cr.hue) * deg, clampN(num(cr.range ?? 30), 1, 180) * deg / 2, clampN(num(cr.feather ?? 20), 0, 180) * deg / 2], i * 4);
      L.S.set([num(cr.satMin ?? 0) / 100 * 0.37, num(cr.satMax ?? 100) / 100 * 0.37 + (num(cr.satMax ?? 100) >= 100 ? 1 : 0),
        num(cr.lumMin ?? 0) / 100 - (num(cr.lumMin ?? 0) <= 0 ? 1 : 0), num(cr.lumMax ?? 100) / 100 + (num(cr.lumMax ?? 100) >= 100 ? 1 : 0)], i * 4);
      L.hasRange = true;
    }
    // luminosity range (phase 9, 2.x lumaRange {enabled, min, max, feather} in 0..100)
    const lr = l.lumaRange && l.lumaRange.enabled ? l.lumaRange : null;
    if (lr) {
      L.Y.set([1, clampN(num(lr.min ?? 0) / 100, 0, 1), clampN(num(lr.max ?? 100) / 100, 0, 1), clampN(num(lr.feather ?? 18) / 100, 0, 0.5)], i * 4);
      L.hasLuma = true;
    }
    // a colour / luminosity range layer without brush or gradients covers the whole picture (the range selects)
    L.M.set([l.maskFile || l.raster ? 1 : 0, l.fill || ((cr || lr) && !hasShape) ? 1 : 0, l.inverted ? 1 : 0, op], i * 4);
    L.A.set([clampN(num(st.exposure), -5, 5), num(st.contrast) / 100 * 0.6, num(st.brightness) / 100 * 0.6, num(st.saturation) / 100], i * 4);
    const clar = num(st.clarity) / 100 * 0.9, str = num(st.structure) / 100;
    L.B.set([num(st.hdrHighlights) / 100, num(st.hdrShadows) / 100, clar, str], i * 4);
    L.C.set([num(st.wbTemp) / 100, num(st.wbTint) / 100, clampN(num(st.hue), -180, 180) * Math.PI / 180, 0], i * 4);
    if (op > 0 && str) L.needStruct = true;
    if (op > 0 && clar) L.needClar = true;
    if (showMask && showMask === l.id) L.show = i;
    const fid = l.film ? filmId(l.film.preset) : null;
    if (fid && op > 0 && L.films.length < MAX_LAYER_FILMS) L.films.push({ idx: i, id: fid, amt: clampN(num(l.film.intensity ?? 100) / 100, 0, 1) });
    for (const g of Array.isArray(l.gradients) ? l.gradients : []) {
      if (L.gn >= MAX_GRADIENTS) break;
      const k = L.gn++ * 4;
      if (g.type === "radial") {
        L.GA.set([2, i, clampN(num(g.feather ?? 0.5), 0.01, 1), num(g.angle)], k);
        L.GB.set([num(g.cx) * G.W, num(g.cy) * G.H, Math.max(1, num(g.rx) * G.W), Math.max(1, num(g.ry) * G.H)], k);
      } else {
        L.GA.set([1, i, 0, 0], k);
        L.GB.set([num(g.x0) * G.W, num(g.y0) * G.H, num(g.x1) * G.W, num(g.y1) * G.H], k);
      }
    }
  });
  return L;
}

/** HSL 0..1 → sRGB 0..1. */
function hslToRgb(h, sat, l) {
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
  const f = (t) => { t = ((t % 1) + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

/** Encoded sRGB 0..1 → OKLab [L, a, b]. */
export function srgbOklab(r, g, b) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const q = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * q, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * q,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * q];
}

export const SKIN_DEF = { enabled: false, targetHue: 0.055, targetSat: 0.36, targetLuma: 0.62, hueRange: 24, feather: 42,
  unifHue: 0, unifSat: 0, unifLuma: 0, amtHue: 0, amtSat: 0, amtLuma: 0, smooth: 0 };

/** Skin tone (2.x `skinTone`: reference in HSL 0..1, range in degrees, sliders 0..100 / −100..100) → uniforms. */
function skinParams(sk, view) {
  const k = { ...SKIN_DEF, ...(sk || {}) };
  const on = !!(sk && k.enabled);
  const deg = Math.PI / 180;
  const T = srgbOklab(...hslToRgb(num(k.targetHue), clampN(num(k.targetSat), 0, 1), clampN(num(k.targetLuma), 0, 1)));
  const half = clampN(num(k.hueRange), 2, 90) * deg;
  return {
    T: [T[0], T[1], T[2], view && sk ? 2 : on ? 1 : 0],
    R: [half, half * clampN(num(k.feather), 0, 100) / 100 + 4 * deg],
    U: on ? [num(k.unifHue), num(k.unifSat), num(k.unifLuma)].map((v) => clampN(v / 100, 0, 1)) : [0, 0, 0],
    A: on ? [clampN(num(k.amtHue), -100, 100) / 100 * 20 * deg, clampN(num(k.amtSat), -100, 100) / 100 * 0.6, clampN(num(k.amtLuma), -100, 100) / 100 * 0.4] : [0, 0, 0],
    S: on ? clampN(num(k.smooth) / 100, 0, 1) : 0,
  };
}

/** Margin (output px) a tile needs so that every blur sees real neighbours. Multiple of 4. */
function marginFor(d) {
  let m = 4;
  if (d.nrLs || d.nrCs) m += Math.ceil(3 * Math.max(d.nrLs, d.nrCs)) + 2;
  if (d.sharpA) m += Math.ceil(3 * d.sharpR) + 1;
  if (d.structure || d.skinSmooth) m += Math.ceil(3 * d.structR * (d.structure ? 1 : 2)) + 1;
  if (d.clarity) m += Math.ceil(3 * d.clarR) + 8;
  return Math.ceil(m / 4) * 4;
}

// style layers (2026-12-29): the picture rendered with the style is blended over the one without it, by the style
// layer's weight (mask × opacity, in alpha), in the output encoding as a layer at that opacity
const FS_COMP = HEAD + `
uniform sampler2D uA, uB;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 a = texelFetch(uA, p, 0), b = texelFetch(uB, p, 0);
  frag = vec4(mix(a.rgb, b.rgb, clamp(b.a, 0.0, 1.0)), a.a);
}`;

const PROGS = { comp: FS_COMP, focus: FS_FOCUS, base: FS_BASE, mask: FS_MASK, nr: FS_NR, blur: FS_BLUR, down: FS_DOWN, qblur: FS_QBLUR, final: FS_FINAL };

export class Engine {
  constructor(canvas, { p3 = false } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error("WebGL2 not available");
    this.gl = gl;
    this.p3 = p3 && "drawingBufferColorSpace" in gl;
    if (this.p3) gl.drawingBufferColorSpace = "display-p3";
    this.floatTarget = !!gl.getExtension("EXT_color_buffer_float");
    if (!this.floatTarget) throw new Error("Float render targets (EXT_color_buffer_float) are not available on this GPU");
    this.linearFloat = !!gl.getExtension("OES_texture_float_linear");
    this.progs = {};
    for (const [k, fs] of Object.entries(PROGS)) this.progs[k] = { prog: this._program(VS, fs), loc: new Map() };
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    for (const k of Object.keys(PROGS)) gl.bindAttribLocation(this.progs[k].prog, 0, "aPos");
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.targets = new Map();
    this.src = null;
    this.detail = null;
    this.detailRect = null;          // source px
    this.meta = null;
    this.p = null;
    this.view = { x: 0, y: 0, w: 1, h: 1 };
    this.clipWarn = false;
    this.focus = { on: false, thr: 0.48, color: [0.13, 0.88, 0.37] };
    this.curveTex = this._curveTexture(null);
    this.curveKey = "";
    this.filmTex = this._tex3d(null);
    this.filmKey = "";
    this.lutTex = this._tex3d(null);
    this.lutKey = "";
    this.lutData = null;
    this.camLutTex = this._tex3d(null);
    this.camLutKey = "";
    this.lfTex = [0, 1, 2].map(() => this._tex3d(null));
    this.lfKey = ["", "", ""];
  }

  // ---------------------------------------------------------------- GL helpers
  _program(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "aPos");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  _use(name) {
    const P = this.progs[name];
    this.gl.useProgram(P.prog);
    this._cur = P;
    return P;
  }

  _u(name) {
    const P = this._cur;
    if (!P.loc.has(name)) P.loc.set(name, this.gl.getUniformLocation(P.prog, name));
    return P.loc.get(name);
  }

  _tex2d(w, h, ifmt, fmt, type, data, linear) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Render target (cached by name, reallocated when the size changes). kind: "f32" | "f16" | "u8". */
  _tgt(name, w, h, kind) {
    const gl = this.gl;
    name = (this._ns || "") + name;
    let t = this.targets.get(name);
    if (t && t.w === w && t.h === h && t.kind === kind) return t;
    if (t) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
    const spec = { f32: [gl.RGBA32F, gl.FLOAT, false], f16: [gl.RGBA16F, gl.HALF_FLOAT, true], u8: [gl.RGBA8, gl.UNSIGNED_BYTE, false] }[kind];
    const tex = this._tex2d(w, h, spec[0], gl.RGBA, spec[1], null, spec[2]);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Render target not supported");
    t = { tex, fb, w, h, kind };
    this.targets.set(name, t);
    return t;
  }

  /** Free the work targets (after an export, or when the view closes). */
  releaseTargets(ns = null) {
    const gl = this.gl;
    for (const [k, t] of [...this.targets]) {
      if (ns !== null && !k.startsWith(ns)) continue;
      gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex);
      this.targets.delete(k);
    }
  }

  _bind(unit, tex, target) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target || gl.TEXTURE_2D, tex);
  }

  _draw(target, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, w, h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _curveTexture(data) {
    const gl = this.gl;
    const d = data || new Float32Array(256 * 4).map((_, i) => Math.floor(i / 4) / 255);
    return this._tex2d(256, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, d, this.linearFloat);
  }

  _tex3d(lut, old) {
    const gl = this.gl;
    if (old) gl.deleteTexture(old);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const n = lut ? lut.size : 2;
    const data = lut ? lut.data : new Float32Array(2 * 2 * 2 * 3);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, n, n, n, 0, gl.RGB, gl.FLOAT, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    t.size = n;
    return t;
  }

  /** User LUT data for the current settings (the session fetches it from the server). */
  setLutData(lut) { this.lutData = lut; this.lutKey = ""; }

  _syncTextures() {
    const p = this.p;
    const ck = p.curves ? String(p.curves) : "";
    if (ck !== this.curveKey) {
      this.gl.deleteTexture(this.curveTex);
      this.curveTex = this._curveTexture(p.curves);
      this.curveKey = ck;
    }
    if ((p.film || "") !== this.filmKey) {
      this.filmTex = this._tex3d(p.film ? filmLut(p.film) : null, this.filmTex);
      this.filmKey = p.film || "";
    }
    const films = (p.layers && p.layers.films) || [];
    for (let k = 0; k < MAX_LAYER_FILMS; k++) {
      const id = films[k] ? films[k].id : "";
      if (id !== this.lfKey[k]) { this.lfTex[k] = this._tex3d(id ? filmLut(id) : null, this.lfTex[k]); this.lfKey[k] = id; }
    }
    const ck2 = p.camLut && typeof p.camLut.d === "string" ? p.camLut.d : "";
    if (ck2 !== this.camLutKey) {
      const t = ck2 ? decodeLut(p.camLut) : null;
      this.camLutTex = this._tex3d(t, this.camLutTex);
      this.camLutKey = t ? ck2 : "";
    }
    const lk = p.lut && this.lutData && this.lutData.name === p.lut ? p.lut : "";
    if (lk !== this.lutKey) {
      this.lutTex = this._tex3d(lk ? this.lutData : null, this.lutTex);
      this.lutKey = lk;
    }
  }

  /** Source texture: linear filtering of 32-bit floats needs OES_texture_float_linear, else 16-bit floats. */
  _srcTexture(floats, w, h, old) {
    const gl = this.gl;
    if (old) gl.deleteTexture(old);
    return this._tex2d(w, h, this.linearFloat ? gl.RGB32F : gl.RGB16F, gl.RGB, gl.FLOAT, floats, true);
  }

  // ---------------------------------------------------------------- sources and parameters
  /** meta: /api/develop/source answer; floats: Float32Array RGB of meta.width × meta.height (whole image). */
  /** Focus mask on the screen: {on, thr 0..1, color [r, g, b]}. */
  setFocus(f) { this.focus = { ...this.focus, ...f }; }
  _focusDummy() {
    if (!this.focusDummy) this.focusDummy = this._tex2d(1, 1, this.gl.RGBA16F, this.gl.RGBA, this.gl.HALF_FLOAT, null, false);
    return this.focusDummy;
  }

  setSource(meta, floats) {
    this.meta = meta;
    this.srcData = floats;            // preview (meta.width × meta.height RGB): retouch planes and source search
    this.rtKey = "";
    this.src = this._srcTexture(floats, meta.width, meta.height, this.src);
    this.clearDetail();
  }

  // ---------------------------------------------------------------- retouch (phase 9)
  /** Bilinear sample of the preview source at source px (full-resolution coordinates) → [r, g, b] or null. */
  _srcSample(sx, sy) {
    const m = this.meta, f = this.srcData;
    if (!f || !m) return null;
    const k = m.width / m.fullSize[0];
    const x = Math.min(m.width - 1.001, Math.max(0, sx * k - 0.5)), y = Math.min(m.height - 1.001, Math.max(0, sy * k - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, w = m.width;
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const a = f[(y0 * w + x0) * 3 + c], b = f[(y0 * w + x0 + 1) * 3 + c];
      const d = f[((y0 + 1) * w + x0) * 3 + c], e = f[((y0 + 1) * w + x0 + 1) * 3 + c];
      out[c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
    }
    return out;
  }

  /** Samples of the ring 0.78–1.0 r around (cx, cy): [{u, v, rgb}] with u, v in radius units. */
  _ring(cx, cy, r) {
    const pts = [];
    for (const rho of [0.8, 0.9, 1.0]) {
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2, u = Math.cos(a) * rho, v = Math.sin(a) * rho;
        const c = this._srcSample(cx + u * r, cy + v * r);
        if (c) pts.push({ u, v, c });
      }
    }
    return pts;
  }

  /** Least-squares plane c = A + B·u + C·v per channel over ring samples → [A(3), B(3), C(3)]. */
  static _plane(pts) {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], rhs = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const { u, v, c } of pts) {
      const x = [1, u, v];
      for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) M[i][j] += x[i] * x[j]; for (let ch = 0; ch < 3; ch++) rhs[i][ch] += x[i] * c[ch]; }
    }
    const det3 = (a) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    const D = det3(M);
    const res = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let ch = 0; ch < 3; ch++) {
      for (let k = 0; k < 3; k++) {
        const Mk = M.map((row, i) => row.map((v, j) => (j === k ? rhs[i][ch] : v)));
        res[k][ch] = Math.abs(D) > 1e-9 ? det3(Mk) / D : (k === 0 ? rhs[0][ch] / Math.max(1, M[0][0]) : 0);
      }
    }
    return res;
  }

  /** Spots (2.x format, normalised) → RGBA32F texture, 8 texels per spot. */
  _retouchTexture(list, G) {
    const gl = this.gl, n = Math.min(list.length, MAX_RETOUCH), rows = Math.max(1, n);
    const data = new Float32Array(8 * 4 * rows);
    for (let i = 0; i < n; i++) {
      const sp = list[i], r = retouchRadius(sp, G.W);
      const dx = num(sp.x) * G.W, dy = num(sp.y) * G.H, sx = num(sp.sx) * G.W, sy = num(sp.sy) * G.H;
      const heal = sp.type !== "clone";
      const o = i * 32;
      data.set([dx, dy, r, clampN(num(sp.feather ?? 60) / 100, 0.05, 1)], o);
      data.set([sx, sy, clampN(num(sp.opacity ?? 100) / 100, 0, 1), heal ? 1 : 0], o + 4);
      if (heal) {
        const dp = Engine._plane(this._ring(dx, dy, r)), spl = Engine._plane(this._ring(sx, sy, r));
        for (let k = 0; k < 3; k++) { data.set([...dp[k], 0], o + 8 + k * 4); data.set([...spl[k], 0], o + 20 + k * 4); }
      }
    }
    if (this.rtTex) gl.deleteTexture(this.rtTex);
    this.rtTex = this._tex2d(8, rows, gl.RGBA32F, gl.RGBA, gl.FLOAT, data, false);
    this.rtN = n;
  }

  /**
   * Best source for a heal / dust spot at (dx, dy) radius r (source px): candidates around the spot whose ring matches
   * the destination ring (after removing the mean) and whose inside is clean (low variance) → [sx, sy].
   */
  findRetouchSource(dx, dy, r) {
    const m = this.meta;
    if (!m || !this.srcData) return [dx + 2.5 * r, dy];
    const [W, H] = m.fullSize;
    const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    const ringL = (cx, cy) => this._ring(cx, cy, r).map((p) => lum(p.c));
    const norm = (a) => { const mu = a.reduce((x, y) => x + y, 0) / a.length; return { a: a.map((x) => x - mu), mu }; };
    const D = norm(ringL(dx, dy));
    let best = null;
    for (const dist of [2.2, 3, 4.2]) {
      for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * Math.PI * 2, sx = dx + Math.cos(ang) * dist * r, sy = dy + Math.sin(ang) * dist * r;
        if (sx < r || sy < r || sx > W - r || sy > H - r) continue;
        const S = norm(ringL(sx, sy));
        let e = 0;
        for (let k = 0; k < S.a.length; k++) e += (S.a[k] - D.a[k]) ** 2;
        e /= S.a.length;
        // inside of the candidate: variance (a clean patch), brightness close to the destination surroundings
        let mu = 0, q = 0, n = 0;
        for (const rho of [0, 0.3, 0.6]) for (let k = 0; k < (rho ? 12 : 1); k++) {
          const a = (k / 12) * Math.PI * 2, c = this._srcSample(sx + Math.cos(a) * rho * r, sy + Math.sin(a) * rho * r);
          const l = lum(c); mu += l; q += l * l; n++;
        }
        mu /= n;
        const varIn = Math.max(0, q / n - mu * mu), ref = Math.max(D.mu, 1e-4);
        const score = e / (ref * ref) + 0.5 * varIn / (ref * ref) + 0.3 * ((mu - D.mu) / ref) ** 2 + 0.002 * dist;
        if (!best || score < best.score) best = { score, sx, sy };
      }
    }
    return best ? [best.sx, best.sy] : [Math.min(W - r, dx + 2.5 * r), dy];
  }

  /** Full-resolution region: rect in source px [x0, y0, x1, y1]. */
  setDetail(floats, rect) {
    const [x0, y0, x1, y1] = rect;
    this.detail = this._srcTexture(floats, x1 - x0, y1 - y0, this.detail);
    this.detailRect = [x0, y0, x1, y1];
  }

  clearDetail() {
    if (this.detail) this.gl.deleteTexture(this.detail);
    this.detail = null;
    this.detailRect = null;
  }

  setParams(p) { this.p = p; }

  /** Output (cropped) size in px. */
  outputSize() { return this.p ? { w: this.p.geo.outW, h: this.p.geo.outH } : null; }

  /** Tile margin in output px for the current parameters. */
  margin(params = this.p) {
    if (!params) return 4;
    const d = params.det, L = params.layers;
    return marginFor({ ...d, structure: d.structure || (L.needStruct ? 1 : 0), clarity: d.clarity || (L.needClar ? 1 : 0) });
  }

  /** Raster mask of layer slot i (Uint8Array MASK_SIZE², or null to clear); rect [x0,y0,x1,y1] = changed part. */
  setMask(i, data, rect = null) {
    const gl = this.gl, N = MASK_SIZE;
    if (!this.maskTex) {
      this.maskTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTex);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, N, N, MAX_LAYERS);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const d = data || new Uint8Array(N * N);
    // whole rows of the changed band (UNPACK_SKIP_* with 3D textures fails on some drivers)
    const y0 = rect ? Math.max(0, rect[1]) : 0, y1 = rect ? Math.min(N, rect[3]) : N;
    if (y1 <= y0) return;
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, y0, i, N, y1 - y0, 1, gl.RED, gl.UNSIGNED_BYTE, d.subarray(y0 * N, y1 * N));
  }

  // ---------------------------------------------------------------- the pipeline
  _head(W, H, origin, step) {
    const gl = this.gl;
    gl.uniform2f(this._u("uWork"), W, H);
    gl.uniform2f(this._u("uOrigin"), origin[0], origin[1]);
    gl.uniform1f(this._u("uStep"), step);
  }

  /**
   * Run every pass for a work area of W × H px whose top-left pixel is at output px `origin`, `step` output px per
   * work px. src: {tex, rect} (source texture + its rect in source px); detail: optional full-resolution region.
   * out: null (canvas) or a target; o: {exportT, opaque}.
   */
  _run(W, H, origin, step, src, detail, out, o = {}) {
    const styles = (this.p && this.p.styles) || [];
    if (!styles.length) { this._run1(W, H, origin, step, src, detail, out, o); return; }
    // style layers: render without and with each style, blend by the style layer's weight (alpha of the styled run)
    const gl = this.gl, ns = o.ns || "s:", kind = out && out.kind === "f32" ? "f32" : "f16";
    const inner = { ...o, scissor: null };
    this._ns = ns;
    let acc = this._tgt("SA", W, H, kind);
    this._run1(W, H, origin, step, src, detail, acc, inner);
    const base = this.p;
    styles.forEach((sp, j) => {
      this._ns = ns;
      const T = this._tgt("ST", W, H, kind);
      this.p = sp;
      try { this._run1(W, H, origin, step, src, detail, T, inner); } finally { this.p = base; }
      const last = j === styles.length - 1;
      this._ns = ns;
      const dst = last ? out : this._tgt(acc === this.targets.get(ns + "SA") ? "SB" : "SA", W, H, kind);
      this._use("comp");
      this._head(W, H, origin, step);
      this._bind(0, acc.tex);
      this._bind(1, T.tex);
      gl.uniform1i(this._u("uA"), 0);
      gl.uniform1i(this._u("uB"), 1);
      if (last && o.scissor) { gl.enable(gl.SCISSOR_TEST); gl.scissor(...o.scissor); }
      this._draw(dst, dst ? dst.w : W, dst ? dst.h : H);
      if (last && o.scissor) gl.disable(gl.SCISSOR_TEST);
      acc = dst;
    });
  }

  _run1(W, H, origin, step, src, detail, out, o = {}) {
    const gl = this.gl, p = this.p, m = this.meta, G = p.geo, d = p.det, sg = p.sg;
    const scale = 1 / step;
    this._ns = o.ns || "s:";              // screen, snapshot and export keep their own targets
    gl.disable(gl.BLEND);
    // 1. base
    const A = this._tgt("A", W, H, "f32");
    this._use("base");
    this._head(W, H, origin, step);
    this._bind(0, src.tex);
    this._bind(1, detail ? detail.tex : src.tex);
    gl.uniform1i(this._u("uSrc"), 0);
    gl.uniform1i(this._u("uDetail"), 1);
    gl.uniform4fv(this._u("uSrcRect"), src.rect);
    gl.uniform1i(this._u("uHasDetail"), detail ? 1 : 0);
    if (detail) gl.uniform4fv(this._u("uDetailRect"), detail.rect);
    gl.uniform4fv(this._u("uG0"), sg.g0);
    gl.uniform4fv(this._u("uG1"), sg.g1);
    gl.uniform4fv(this._u("uG2"), sg.g2);
    gl.uniform4fv(this._u("uG3"), sg.g3);
    gl.uniform4fv(this._u("uG4"), sg.g4);
    gl.uniform1f(this._u("uLensVig"), sg.vig);
    gl.uniform2fv(this._u("uCamVig"), p.camVig || [0, 0]);
    gl.uniform2f(this._u("uOut"), G.outW, G.outH);
    gl.uniform3fv(this._u("uWB"), p.wb);
    gl.uniform1f(this._u("uMinWB"), Math.min(...p.wb));
    gl.uniformMatrix3fv(this._u("uCam"), false, colMajor(m.camToRec2020));
    gl.uniform1f(this._u("uExposure"), p.exposure);
    const rk = p.retouch && p.retouch.length ? JSON.stringify(p.retouch) : "";
    if (rk !== this.rtKey || !this.rtTex) { this._retouchTexture(p.retouch || [], G); this.rtKey = rk; }
    gl.uniform1i(this._u("uRt"), 2);
    this._bind(2, this.rtTex);
    gl.uniform1i(this._u("uRtN"), this.rtN || 0);
    this._draw(A, W, H);
    let rec = A;
    // 1b. layer masks
    const LP = p.layers;
    let M0 = null, M1 = null;
    if (LP.n > 0) {
      if (!this.maskTex) this.setMask(0, null);
      this._use("mask");
      this._head(W, H, origin, step);
      for (const [n, v] of [["uG0", sg.g0], ["uG1", sg.g1], ["uG2", sg.g2], ["uG3", sg.g3], ["uG4", sg.g4]]) gl.uniform4fv(this._u(n), v);
      gl.uniform2f(this._u("uOut"), G.outW, G.outH);
      gl.uniform1i(this._u("uLN"), LP.n);
      gl.uniform4fv(this._u("uLM"), LP.M);
      gl.uniform4fv(this._u("uGA"), LP.GA);
      gl.uniform4fv(this._u("uGB"), LP.GB);
      gl.uniform1i(this._u("uGN"), LP.gn);
      gl.uniform1i(this._u("uMasks"), 7);
      this._bind(7, this.maskTex, gl.TEXTURE_2D_ARRAY);
      M0 = this._tgt("M0", W, H, "u8");
      gl.uniform1i(this._u("uHalf"), 0);
      this._draw(M0, W, H);
      if (LP.n > 4) {
        M1 = this._tgt("M1", W, H, "u8");
        gl.uniform1i(this._u("uHalf"), 1);
        this._draw(M1, W, H);
      }
    }
    // 2. noise reduction
    const nrL = d.nrLs * scale, nrC = d.nrCs * scale;
    if (nrL > 0.2 || nrC > 0.2) {
      const NH = this._tgt("NH", W, H, "f16"), N = this._tgt("N", W, H, "f32");
      this._use("nr");
      this._head(W, H, origin, step);
      gl.uniform4f(this._u("uNR"), nrL > 0.2 ? nrL : 0, d.nrLr, nrC > 0.2 ? nrC : 0, d.nrCr);
      gl.uniform1f(this._u("uLumaAmt"), nrL > 0.2 ? d.nrLa : 0);
      gl.uniform1i(this._u("uIn"), 0);
      gl.uniform1i(this._u("uOrig"), 1);
      this._bind(0, A.tex);
      gl.uniform1i(this._u("uVert"), 0);
      this._draw(NH, W, H);
      this._bind(0, NH.tex);
      this._bind(1, A.tex);
      gl.uniform1i(this._u("uVert"), 1);
      this._draw(N, W, H);
      rec = N;
    }
    // 3. blurs
    const sS = d.sharpA ? d.sharpR * scale : 0, sM = d.structure || LP.needStruct ? d.structR * scale : d.skinSmooth ? 2 * d.structR * scale : 0;
    const sharpOn = sS >= 0.25;
    let BV = null;
    if (sharpOn || sM >= 0.25) {
      const BH = this._tgt("BH", W, H, "f16");
      BV = this._tgt("BV", W, H, "f16");
      this._use("blur");
      this._head(W, H, origin, step);
      gl.uniform2f(this._u("uSig"), sharpOn ? sS : 0, sM >= 0.25 ? sM : 0);
      gl.uniform1i(this._u("uIn"), 0);
      this._bind(0, rec.tex);
      gl.uniform1i(this._u("uVert"), 0);
      this._draw(BH, W, H);
      this._bind(0, BH.tex);
      gl.uniform1i(this._u("uVert"), 1);
      this._draw(BV, W, H);
    }
    let QV = null;
    const qw = Math.ceil(W / 4), qh = Math.ceil(H / 4);
    if (d.clarity || LP.needClar) {
      const Q0 = this._tgt("Q0", qw, qh, "f16"), QH = this._tgt("QH", qw, qh, "f16");
      QV = this._tgt("QV", qw, qh, "f16");
      this._use("down");
      this._head(qw, qh, origin, step);
      gl.uniform1i(this._u("uIn"), 0);
      this._bind(0, rec.tex);
      this._draw(Q0, qw, qh);
      this._use("qblur");
      this._head(qw, qh, origin, step);
      gl.uniform1i(this._u("uIn"), 0);
      gl.uniform1f(this._u("uSig"), Math.max(0.5, d.clarR * scale / 4));
      this._bind(0, Q0.tex);
      gl.uniform2f(this._u("uDir"), 1, 0);
      this._draw(QH, qw, qh);
      this._bind(0, QH.tex);
      gl.uniform2f(this._u("uDir"), 0, 1);
      this._draw(QV, qw, qh);
    }
    // focus mask (screen only)
    const focusOn = !!(this.focus.on && !o.exportT && src.tex === this.src);
    let FT = null;
    if (focusOn) {
      FT = this._tgt("F", W, H, "f16");
      this._use("focus");
      this._head(W, H, origin, step);
      this._bind(0, src.tex);
      gl.uniform1i(this._u("uSrc"), 0);
      gl.uniform4fv(this._u("uSrcRect"), src.rect);
      for (const k of ["g0", "g1", "g2", "g3", "g4"]) gl.uniform4fv(this._u("uG" + k[1]), sg[k]);
      gl.uniform2f(this._u("uOut"), G.outW, G.outH);
      gl.uniform2f(this._u("uTexel"), m.fullSize[0] / m.width, m.fullSize[1] / m.height);
      gl.uniform1f(this._u("uFExp"), p.exposure * Math.max(...p.wb) * 0.5);
      this._draw(FT, W, H);
    }
    // 4. final
    this._use("final");
    this._head(W, H, origin, step);
    this._finalUniforms(o.exportT);
    gl.uniform1i(this._u("uOpaque"), o.opaque ? 1 : 0);
    gl.uniform2f(this._u("uOut"), G.outW, G.outH);
    gl.uniform2f(this._u("uImg"), G.outW, G.outH);
    gl.uniform4f(this._u("uSharp"), d.sharpA, d.sharpT, d.sharpH, sharpOn ? 1 : 0);
    gl.uniform2f(this._u("uStruct"), d.structure, d.clarity);
    gl.uniform1i(this._u("uHasB"), BV && sM >= 0.25 ? 1 : 0);
    gl.uniform1i(this._u("uHasQ"), QV ? 1 : 0);
    gl.uniform1i(this._u("uLN"), LP.n);
    gl.uniform4fv(this._u("uLA"), LP.A);
    gl.uniform4fv(this._u("uLB"), LP.B);
    gl.uniform4fv(this._u("uLC"), LP.C);
    gl.uniform4fv(this._u("uLR"), LP.R);
    gl.uniform4fv(this._u("uLS"), LP.S);
    gl.uniform4fv(this._u("uLY"), LP.Y);
    gl.uniform1i(this._u("uHasLuma"), LP.hasLuma ? 1 : 0);
    gl.uniform1i(this._u("uHasRange"), LP.hasRange ? 1 : 0);
    gl.uniform1i(this._u("uShowMask"), o.exportT ? -1 : LP.show);
    gl.uniform1i(this._u("uFocusOn"), focusOn ? 1 : 0);
    gl.uniform1i(this._u("uWOut"), p.wOut ?? -1);
    gl.uniform1i(this._u("uFocus"), 14);
    this._bind(14, FT ? FT.tex : this._focusDummy());
    gl.uniform1f(this._u("uFocusThr"), this.focus.thr);
    gl.uniform3fv(this._u("uFocusCol"), this.focus.color);     // never in exports or thumbnails
    gl.uniform1i(this._u("uM0"), 8);
    gl.uniform1i(this._u("uM1"), 9);
    gl.uniform2f(this._u("uQSize"), qw, qh);
    gl.uniform1i(this._u("uRec"), 0);
    gl.uniform1i(this._u("uBase"), 1);
    gl.uniform1i(this._u("uBlur"), 5);
    gl.uniform1i(this._u("uQ"), 6);
    this._bind(0, rec.tex);
    this._bind(1, A.tex);
    this._bind(5, BV ? BV.tex : A.tex);
    this._bind(6, QV ? QV.tex : A.tex);
    this._bind(8, M0 ? M0.tex : A.tex);
    this._bind(9, M1 ? M1.tex : (M0 ? M0.tex : A.tex));
    // split before / after (phase 9): only the final draw is clipped, every intermediate pass stays whole
    if (o.scissor) { gl.enable(gl.SCISSOR_TEST); gl.scissor(...o.scissor); }
    this._draw(out, out ? out.w : W, out ? out.h : H);
    if (o.scissor) gl.disable(gl.SCISSOR_TEST);
  }

  _finalUniforms(exportT) {
    const gl = this.gl, p = this.p;
    const U = (n) => this._u(n);
    gl.uniform1f(U("uContrast"), p.contrast);
    gl.uniform1f(U("uBrightness"), p.brightness);
    gl.uniform1f(U("uSaturation"), p.saturation);
    gl.uniform1f(U("uVibrance"), p.vibrance);
    gl.uniform1f(U("uHighlights"), p.highlights);
    gl.uniform1f(U("uShadows"), p.shadows);
    gl.uniform1f(U("uWhite"), p.white);
    gl.uniform1f(U("uBlacks"), p.blacks);
    this._syncTextures();
    gl.uniform1i(U("uCurves"), 2);
    gl.uniform1i(U("uFilm"), 3);
    gl.uniform1i(U("uLut"), 4);
    this._bind(2, this.curveTex);
    this._bind(3, this.filmTex, gl.TEXTURE_3D);
    this._bind(4, this.lutTex, gl.TEXTURE_3D);
    gl.uniform1i(U("uCamLut"), 13);
    this._bind(13, this.camLutTex, gl.TEXTURE_3D);
    gl.uniform1f(U("uCamLutAmt"), this.camLutKey ? p.camLutAmt : 0);
    gl.uniform1f(U("uCamLutN"), this.camLutTex.size);
    gl.uniform1i(U("uHasCurves"), p.curves ? 1 : 0);
    gl.uniform3fv(U("uCE"), p.ce);
    gl.uniform1i(U("uHasCE"), p.hasCE ? 1 : 0);
    gl.uniform1i(U("uBW"), p.bw ? 1 : 0);
    gl.uniform1fv(U("uBWW"), p.bwW);
    gl.uniform3fv(U("uSplitSh"), p.splitSh);
    gl.uniform3fv(U("uSplitHi"), p.splitHi);
    gl.uniform3fv(U("uToneSh"), p.toneSh || [0, 0, 0]);
    gl.uniform3fv(U("uToneHi"), p.toneHi || [0, 0, 0]);
    gl.uniform1f(U("uToneBal"), p.toneBal || 0);
    gl.uniform4fv(U("uCB"), p.cb);
    gl.uniform1i(U("uHasCB"), p.hasCB ? 1 : 0);
    gl.uniform1f(U("uFilmAmt"), this.filmKey ? p.filmAmt : 0);
    gl.uniform1f(U("uFilmN"), this.filmTex.size);
    gl.uniform1f(U("uLutAmt"), this.lutKey ? p.lutAmt : 0);
    const films = (p.layers && p.layers.films) || [];
    const idx = [-1, -1, -1], amt = [0, 0, 0];
    for (let k = 0; k < MAX_LAYER_FILMS; k++) {
      gl.uniform1i(U("uLF" + k), 10 + k);
      this._bind(10 + k, this.lfTex[k], gl.TEXTURE_3D);
      if (films[k] && this.lfKey[k]) { idx[k] = films[k].idx; amt[k] = films[k].amt; }
    }
    gl.uniform3iv(U("uLFIdx"), idx);
    gl.uniform3fv(U("uLFAmt"), amt);
    gl.uniform3fv(U("uLFN"), this.lfTex.map((t) => t.size));
    gl.uniform1f(U("uLutN"), this.lutTex.size);
    gl.uniform4fv(U("uVig"), p.vig);
    gl.uniform1f(U("uVigHi"), p.vigHi);
    gl.uniform3fv(U("uGrain"), p.grain);
    const sk = p.skin || { T: [0, 0, 0, 0], R: [0, 0], U: [0, 0, 0], A: [0, 0, 0], S: 0 };
    gl.uniform4fv(U("uSkT"), sk.T);
    gl.uniform2fv(U("uSkR"), sk.R);
    gl.uniform3fv(U("uSkU"), sk.U);
    gl.uniform3fv(U("uSkA"), sk.A);
    gl.uniform1f(U("uSkS"), sk.S);
    if (exportT) {
      gl.uniformMatrix3fv(U("uOutM"), false, colMajor(exportT.matrix));
      gl.uniform1i(U("uTrc"), { srgb: 0, gamma: 1, linear: 2 }[exportT.trc]);
      gl.uniform1f(U("uGamma"), exportT.gamma || 1);
      gl.uniform1i(U("uDither"), 0);
      gl.uniform1i(U("uClipWarn"), 0);
    } else {
      gl.uniformMatrix3fv(U("uOutM"), false, colMajor(this.p3 ? REC_TO_P3 : REC_TO_SRGB));
      gl.uniform1i(U("uTrc"), 0);
      gl.uniform1f(U("uGamma"), 2.2);
      gl.uniform1i(U("uDither"), 1);
      gl.uniform1i(U("uClipWarn"), this.clipWarn ? 1 : 0);
    }
  }

  _whole() {
    return { tex: this.src, rect: [0, 0, this.meta.fullSize[0], this.meta.fullSize[1]] };
  }

  /** view: rect of the (output) image in CSS px relative to the canvas. */
  render(view = this.view) {
    if (!this.src || !this.p) return;
    this.view = view;
    const gl = this.gl, c = this.canvas, dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(c.clientWidth * dpr)), H = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const step = this.p.geo.outW / Math.max(1e-6, view.w * dpr);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const detail = this.detail ? { tex: this.detail, rect: this.detailRect } : null;
    const origin = [-view.x * dpr * step, -view.y * dpr * step];
    if (this.before && this.split != null) {
      // split view: "before" (base look, same geometry) left of the line, the developed picture right of it
      const sx = Math.max(0, Math.min(W, Math.round(this.split * W)));
      this._run(W, H, origin, step, this._whole(), detail, null, { scissor: [sx, 0, W - sx, H] });
      const after = this.p;
      this.p = this.before;
      try { this._run(W, H, origin, step, this._whole(), detail, null, { scissor: [0, 0, sx, H] }); } finally { this.p = after; }
      return;
    }
    this._run(W, H, origin, step, this._whole(), detail, null, {});
  }

  /** Split before / after: params of the "before" image (or null to end) and the line position (0..1 of the canvas). */
  setSplit(beforeParams, x) { this.before = beforeParams; this.split = beforeParams ? x : null; }

  /**
   * Export tile: floats = full-resolution source region `srcRect` [x0, y0, x1, y1] (source px, from geom.srcBBox of
   * the tile grown by margin()); outRect = tile in output px. Returns top-down Uint16 RGB (0..65535) of the tile.
   */
  renderTile(floats, srcRect, outRect, exportT, params = null) {
    const saved = this.p;
    if (params) this.p = params;              // export settings are fixed when the export starts
    try { return this._renderTile(floats, srcRect, outRect, exportT); } finally { this.p = saved; }
  }

  _renderTile(floats, srcRect, outRect, exportT) {
    const gl = this.gl;
    const [sx0, sy0, sx1, sy1] = srcRect, [x0, y0, x1, y1] = outRect;
    const tw = x1 - x0, rows = y1 - y0, M = this.margin();
    const W = tw + 2 * M, H = rows + 2 * M;
    const tex = this._srcTexture(floats, sx1 - sx0, sy1 - sy0, null);
    this._ns = "e:";
    const out = this._tgt("OUT", W, H, "f32");
    this._run(W, H, [x0 - M, y0 - M], 1, { tex, rect: [sx0, sy0, sx1, sy1] }, null, out, { exportT, opaque: true, ns: "e:" });
    gl.deleteTexture(tex);
    const px = new Float32Array(tw * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.readPixels(M, H - M - rows, tw, rows, gl.RGBA, gl.FLOAT, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const res = new Uint16Array(tw * rows * 3);
    for (let y = 0; y < rows; y++) {
      const s0 = (rows - 1 - y) * tw * 4, d0 = y * tw * 3;
      for (let x = 0; x < tw; x++) {
        const s = s0 + x * 4, dd = d0 + x * 3;
        res[dd] = Math.max(0, Math.min(65535, Math.round(px[s] * 65535)));
        res[dd + 1] = Math.max(0, Math.min(65535, Math.round(px[s + 1] * 65535)));
        res[dd + 2] = Math.max(0, Math.min(65535, Math.round(px[s + 2] * 65535)));
      }
    }
    return res;
  }

  /** Small sRGB 8-bit rendering of the whole output image (histogram, thumbnail) → {data: RGBA, w, h}. */
  snapshot(maxSide) {
    const G = this.p.geo;
    const k = Math.min(1, maxSide / Math.max(G.outW, G.outH));
    const w = Math.max(1, Math.round(G.outW * k)), h = Math.max(1, Math.round(G.outH * k));
    const gl = this.gl;
    this._ns = "p:";
    const out = this._tgt("SNAP", w, h, "u8");
    this._run(w, h, [0, 0], G.outW / w, this._whole(), null, out, { exportT: { matrix: REC_TO_SRGB, trc: "srgb", gamma: 0 }, opaque: true, ns: "p:" });
    const px = new Uint8ClampedArray(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const row = w * 4, res = new Uint8ClampedArray(px.length);
    for (let y = 0; y < h; y++) res.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return { data: res, w, h };
  }

  dispose() {
    if (this.src) this.gl.deleteTexture(this.src);
    this.clearDetail();
    this.releaseTargets();
    this.src = null;
  }
}
