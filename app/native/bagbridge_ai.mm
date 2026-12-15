// BagBridgeAI — Motore AI Nativo 64-bit Multi-Thread (ONNX Runtime C++ + Apple Vision Neural Engine)
// Architetture supportate: Apple Silicon (arm64) + Intel (x86_64), macOS 12+
// Modalità:
//   vision_subject / vision_background / person / face / vision_click <nx> <ny>
//   birefnet_subject / birefnet_background <input> <out.png> <models_dir>
//   skyseg <input> <out.png> <models_dir>
//   sam_box <input> <out.png> <models_dir> <embed_cache> <x0> <y0> <x1> <y1>
//   sam_point <input> <out.png> <models_dir> <embed_cache> <nx> <ny>

#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <CoreImage/CoreImage.h>
#import <CoreVideo/CoreVideo.h>
#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>

#include <onnxruntime_cxx_api.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

static void printJSON(NSDictionary *dict) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
    if (data) {
        NSString *s = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        printf("%s\n", [s UTF8String]);
        fflush(stdout);
    }
}

static CGImageRef loadCGImage(NSString *path, int maxPx = 2048) {
    NSURL *url = [NSURL fileURLWithPath:path];
    CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
    if (!src) return NULL;
    NSDictionary *opts = @{
        (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
        (id)kCGImageSourceThumbnailMaxPixelSize: @(maxPx),
    };
    CGImageRef img = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts);
    if (!img) img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
    CFRelease(src);
    return img;
}

static std::vector<uint8_t> renderCGImageRGB(CGImageRef cgImg, int w, int h) {
    std::vector<uint8_t> rgba((size_t)w * (size_t)h * 4, 0);
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(
        rgba.data(), w, h, 8, w * 4, cs,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
    );
    CGColorSpaceRelease(cs);
    if (ctx) {
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), cgImg);
        CGContextRelease(ctx);
    }
    return rgba;
}

static BOOL saveGrayscaleBufferPNG(const uint8_t *gray, int srcW, int srcH, NSString *outPath, int outSz = 1024) {
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceGenericGrayGamma2_2);
    CGContextRef srcCtx = CGBitmapContextCreate((void *)gray, srcW, srcH, 8, srcW, cs, 0);
    if (!srcCtx) { CGColorSpaceRelease(cs); return NO; }
    CGImageRef srcImg = CGBitmapContextCreateImage(srcCtx);
    CGContextRelease(srcCtx);
    if (!srcImg) { CGColorSpaceRelease(cs); return NO; }

    CGImageRef finalImg = srcImg;
    if (srcW != outSz || srcH != outSz) {
        CGContextRef dstCtx = CGBitmapContextCreate(NULL, outSz, outSz, 8, outSz, cs, 0);
        if (dstCtx) {
            CGContextSetInterpolationQuality(dstCtx, kCGInterpolationHigh);
            CGContextDrawImage(dstCtx, CGRectMake(0, 0, outSz, outSz), srcImg);
            finalImg = CGBitmapContextCreateImage(dstCtx);
            CGContextRelease(dstCtx);
            CGImageRelease(srcImg);
        }
    }
    CGColorSpaceRelease(cs);
    if (!finalImg) return NO;

    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:finalImg];
    CGImageRelease(finalImg);
    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return png ? [png writeToFile:outPath atomically:YES] : NO;
}

static BOOL saveGrayscaleCIPNG(CIImage *ci, NSString *outPath, int sz = 1024) {
    CGRect ext = ci.extent;
    if (ext.size.width <= 0 || ext.size.height <= 0) return NO;
    CGFloat sx = (CGFloat)sz / ext.size.width;
    CGFloat sy = (CGFloat)sz / ext.size.height;
    CIImage *scaled = [[ci imageByApplyingTransform:CGAffineTransformMakeTranslation(-ext.origin.x, -ext.origin.y)]
                       imageByApplyingTransform:CGAffineTransformMakeScale(sx, sy)];
    CIContext *ctx = [CIContext contextWithOptions:nil];
    CGImageRef cg = [ctx createCGImage:scaled fromRect:CGRectMake(0, 0, sz, sz)];
    if (!cg) return NO;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cg];
    CGImageRelease(cg);
    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return png ? [png writeToFile:outPath atomically:YES] : NO;
}

static CIImage *invertCI(CIImage *ci) {
    CIFilter *f = [CIFilter filterWithName:@"CIColorInvert"];
    if (!f) return ci;
    [f setValue:ci forKey:kCIInputImageKey];
    return f.outputImage ?: ci;
}

static Ort::SessionOptions makeOrtSessionOptions() {
    Ort::SessionOptions opts;
    unsigned int hc = std::thread::hardware_concurrency();
    int threads = (int)std::max(4u, std::min(12u, hc ? hc : 6u));
    opts.SetIntraOpNumThreads(threads);
    opts.SetInterOpNumThreads(2);
    opts.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_EXTENDED);
    return opts;
}

static uint8_t sharpenAlpha(float prob, bool invert) {
    float v = invert ? (1.0f - prob) : prob;
    v = (v - 0.5f) * 1.35f + 0.5f;
    if (v < 0.03f) v = 0.0f;
    else if (v > 0.97f) v = 1.0f;
    int iv = (int)std::lround(v * 255.0f);
    return (uint8_t)std::max(0, std::min(255, iv));
}

// ============================================================================
// 1. BIREFNET FP32 (1024x1024 SOTA MATTING — NATIVO 64-BIT MULTI-THREAD!)
// ============================================================================
static BOOL runBiRefNet(CGImageRef cgImg, NSString *modelsDir, NSString *outPath, bool invert, NSString **errOut) {
    try {
        std::string modelPath = std::string([[modelsDir stringByAppendingPathComponent:@"birefnet.onnx"] UTF8String]);
        Ort::Env env(ORT_LOGGING_LEVEL_ERROR, "BagBridgeAI");
        Ort::SessionOptions opts = makeOrtSessionOptions();
        Ort::Session sess(env, modelPath.c_str(), opts);

        const int S = 1024;
        const size_t plane = (size_t)S * (size_t)S;
        auto rgba = renderCGImageRGB(cgImg, S, S);
        std::vector<float> input(3 * plane);
        const float mean[3] = {0.485f, 0.456f, 0.406f};
        const float stdv[3] = {0.229f, 0.224f, 0.225f};
        for (size_t i = 0; i < plane; i++) {
            size_t j = i * 4;
            input[i]             = (rgba[j]     / 255.0f - mean[0]) / stdv[0];
            input[plane + i]     = (rgba[j + 1] / 255.0f - mean[1]) / stdv[1];
            input[plane * 2 + i] = (rgba[j + 2] / 255.0f - mean[2]) / stdv[2];
        }

        Ort::AllocatorWithDefaultOptions alloc;
        auto inName = sess.GetInputNameAllocated(0, alloc);
        auto outName = sess.GetOutputNameAllocated(0, alloc);
        const char *inNames[] = {inName.get()};
        const char *outNames[] = {outName.get()};

        int64_t inShape[4] = {1, 3, S, S};
        auto mem = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
        Ort::Value inTensor = Ort::Value::CreateTensor<float>(mem, input.data(), input.size(), inShape, 4);

        auto outputs = sess.Run(Ort::RunOptions{nullptr}, inNames, &inTensor, 1, outNames, 1);
        const float *outData = outputs[0].GetTensorData<float>();

        float mn = 1e9f, mx = -1e9f;
        for (size_t i = 0; i < plane; i++) {
            if (outData[i] < mn) mn = outData[i];
            if (outData[i] > mx) mx = outData[i];
        }
        bool isLogits = (mn < -0.15f || mx > 1.15f);
        float span = std::max(1e-5f, mx - mn);

        std::vector<uint8_t> gray(plane);
        for (size_t i = 0; i < plane; i++) {
            float p = isLogits ? (1.0f / (1.0f + std::exp(-outData[i]))) : ((outData[i] - mn) / span);
            gray[i] = sharpenAlpha(p, invert);
        }
        return saveGrayscaleBufferPNG(gray.data(), S, S, outPath, 1024);
    } catch (const std::exception &e) {
        if (errOut) *errOut = [NSString stringWithUTF8String:e.what()];
        return NO;
    }
}

// ============================================================================
// 2. SKYSEG U2-NET (168MB CIELO NEURALE — NATIVO 64-BIT MULTI-THREAD!)
// ============================================================================
static BOOL runSkySeg(CGImageRef cgImg, NSString *modelsDir, NSString *outPath, NSString **errOut) {
    try {
        std::string modelPath = std::string([[modelsDir stringByAppendingPathComponent:@"skyseg.onnx"] UTF8String]);
        Ort::Env env(ORT_LOGGING_LEVEL_ERROR, "BagBridgeAI");
        Ort::SessionOptions opts = makeOrtSessionOptions();
        Ort::Session sess(env, modelPath.c_str(), opts);

        const int S = 320;
        const size_t plane = (size_t)S * (size_t)S;
        auto rgba = renderCGImageRGB(cgImg, S, S);
        std::vector<float> input(3 * plane);
        const float mean[3] = {0.485f, 0.456f, 0.406f};
        const float stdv[3] = {0.229f, 0.224f, 0.225f};
        for (size_t i = 0; i < plane; i++) {
            size_t j = i * 4;
            input[i]             = (rgba[j]     / 255.0f - mean[0]) / stdv[0];
            input[plane + i]     = (rgba[j + 1] / 255.0f - mean[1]) / stdv[1];
            input[plane * 2 + i] = (rgba[j + 2] / 255.0f - mean[2]) / stdv[2];
        }

        Ort::AllocatorWithDefaultOptions alloc;
        auto inName = sess.GetInputNameAllocated(0, alloc);
        auto outName = sess.GetOutputNameAllocated(0, alloc);
        const char *inNames[] = {inName.get()};
        const char *outNames[] = {outName.get()};

        int64_t inShape[4] = {1, 3, S, S};
        auto mem = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
        Ort::Value inTensor = Ort::Value::CreateTensor<float>(mem, input.data(), input.size(), inShape, 4);

        auto outputs = sess.Run(Ort::RunOptions{nullptr}, inNames, &inTensor, 1, outNames, 1);
        const float *outData = outputs[0].GetTensorData<float>();

        float mn = 1e9f, mx = -1e9f;
        for (size_t i = 0; i < plane; i++) {
            if (outData[i] < mn) mn = outData[i];
            if (outData[i] > mx) mx = outData[i];
        }
        float span = std::max(0.25f, mx - mn);
        std::vector<uint8_t> gray(plane);
        for (size_t i = 0; i < plane; i++) {
            float p = (mx < 0.15f) ? 0.0f : std::max(0.0f, std::min(1.0f, (outData[i] - mn) / span));
            gray[i] = (uint8_t)std::lround(p * 255.0f);
        }
        return saveGrayscaleBufferPNG(gray.data(), S, S, outPath, 1024);
    } catch (const std::exception &e) {
        if (errOut) *errOut = [NSString stringWithUTF8String:e.what()];
        return NO;
    }
}

// ============================================================================
// 3. META SAM ViT-B (TROVA OGGETTO AI BOX + CLIC — CON CACHE EMBEDDING SU DISCO!)
// ============================================================================
static BOOL runSAM(
    CGImageRef cgImg, NSString *modelsDir, NSString *embedCachePath, NSString *outPath,
    bool isBox, float x0, float y0, float x1, float y1, bool *usedCache, NSString **errOut
) {
    try {
        Ort::Env env(ORT_LOGGING_LEVEL_ERROR, "BagBridgeAI");
        Ort::SessionOptions opts = makeOrtSessionOptions();
        auto mem = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);

        const size_t embCount = 1 * 256 * 64 * 64;
        std::vector<float> embData(embCount);
        int32_t encW = 0, encH = 0;
        bool loadedCache = false;

        // 1. Prova a ricaricare l'embedding già calcolato per questa foto (~0.005s!)
        if (embedCachePath && embedCachePath.length > 0) {
            std::ifstream fin([embedCachePath UTF8String], std::ios::binary);
            if (fin.good()) {
                int32_t hdr[2] = {0, 0};
                fin.read((char *)hdr, sizeof(hdr));
                if (hdr[0] > 0 && hdr[1] > 0) {
                    fin.read((char *)embData.data(), (std::streamsize)(embCount * sizeof(float)));
                    if (fin.gcount() == (std::streamsize)(embCount * sizeof(float))) {
                        encW = hdr[0]; encH = hdr[1];
                        loadedCache = true;
                    }
                }
            }
        }
        if (usedCache) *usedCache = loadedCache;

        // 2. Se non in cache, esegue SAM Encoder (104MB, 64-bit multi-thread) e salva la cache
        if (!loadedCache) {
            std::string encPath = std::string([[modelsDir stringByAppendingPathComponent:@"sam_encoder.onnx"] UTF8String]);
            Ort::Session encSess(env, encPath.c_str(), opts);

            int sw = (int)CGImageGetWidth(cgImg);
            int sh = (int)CGImageGetHeight(cgImg);
            float scale = 1024.0f / (float)std::max(1, std::max(sw, sh));
            encW = std::max(16, (int)std::lround(sw * scale));
            encH = std::max(16, (int)std::lround(sh * scale));

            auto rgba = renderCGImageRGB(cgImg, encW, encH);
            std::vector<float> rgb((size_t)encW * (size_t)encH * 3);
            for (size_t i = 0, p = 0; i < (size_t)encW * (size_t)encH; i++) {
                size_t j = i * 4;
                rgb[p++] = (float)rgba[j];
                rgb[p++] = (float)rgba[j + 1];
                rgb[p++] = (float)rgba[j + 2];
            }

            Ort::AllocatorWithDefaultOptions alloc;
            auto inName = encSess.GetInputNameAllocated(0, alloc);
            auto outName = encSess.GetOutputNameAllocated(0, alloc);
            const char *inNames[] = {inName.get()};
            const char *outNames[] = {outName.get()};
            int64_t inShape[3] = {encH, encW, 3};
            Ort::Value inTensor = Ort::Value::CreateTensor<float>(mem, rgb.data(), rgb.size(), inShape, 3);
            auto encOut = encSess.Run(Ort::RunOptions{nullptr}, inNames, &inTensor, 1, outNames, 1);
            const float *ePtr = encOut[0].GetTensorData<float>();
            std::copy(ePtr, ePtr + embCount, embData.begin());

            if (embedCachePath && embedCachePath.length > 0) {
                std::ofstream fout([embedCachePath UTF8String], std::ios::binary | std::ios::trunc);
                if (fout.good()) {
                    int32_t hdr[2] = {encW, encH};
                    fout.write((char *)hdr, sizeof(hdr));
                    fout.write((char *)embData.data(), (std::streamsize)(embCount * sizeof(float)));
                }
            }
        }

        // 3. Esegue SAM Decoder (8.3MB — ~0.08s!)
        std::string decPath = std::string([[modelsDir stringByAppendingPathComponent:@"sam_decoder.onnx"] UTF8String]);
        Ort::Session decSess(env, decPath.c_str(), opts);

        int64_t embShape[4] = {1, 256, 64, 64};
        std::vector<float> coords(4), labels(2);
        if (isBox) {
            coords[0] = std::min(x0, x1) * (float)encW;
            coords[1] = std::min(y0, y1) * (float)encH;
            coords[2] = std::max(x0, x1) * (float)encW;
            coords[3] = std::max(y0, y1) * (float)encH;
            labels[0] = 2.0f; labels[1] = 3.0f;
        } else {
            coords[0] = x0 * (float)encW;
            coords[1] = y0 * (float)encH;
            coords[2] = 0.0f; coords[3] = 0.0f;
            labels[0] = 1.0f; labels[1] = -1.0f;
        }
        int64_t coordShape[3] = {1, 2, 2};
        int64_t labelShape[2] = {1, 2};
        std::vector<float> maskIn(256 * 256, 0.0f);
        int64_t maskInShape[4] = {1, 1, 256, 256};
        float hasMask = 0.0f;
        int64_t hasMaskShape[1] = {1};
        float origSize[2] = {(float)encH, (float)encW};
        int64_t origSizeShape[1] = {2};

        std::vector<Ort::Value> decIns;
        decIns.push_back(Ort::Value::CreateTensor<float>(mem, embData.data(), embData.size(), embShape, 4));
        decIns.push_back(Ort::Value::CreateTensor<float>(mem, coords.data(), coords.size(), coordShape, 3));
        decIns.push_back(Ort::Value::CreateTensor<float>(mem, labels.data(), labels.size(), labelShape, 2));
        decIns.push_back(Ort::Value::CreateTensor<float>(mem, maskIn.data(), maskIn.size(), maskInShape, 4));
        decIns.push_back(Ort::Value::CreateTensor<float>(mem, &hasMask, 1, hasMaskShape, 1));
        decIns.push_back(Ort::Value::CreateTensor<float>(mem, origSize, 2, origSizeShape, 1));

        const char *decInNames[] = {"image_embeddings", "point_coords", "point_labels", "mask_input", "has_mask_input", "orig_im_size"};
        const char *decOutNames[] = {"masks", "iou_predictions"};
        auto decOuts = decSess.Run(Ort::RunOptions{nullptr}, decInNames, decIns.data(), 6, decOutNames, 2);

        auto mInfo = decOuts[0].GetTensorTypeAndShapeInfo();
        auto mDims = mInfo.GetShape(); // [1, C, H, W]
        int mC = (int)mDims[1], mH = (int)mDims[2], mW = (int)mDims[3];
        size_t plane = (size_t)mH * (size_t)mW;

        int bestCh = 0;
        if (mC > 1) {
            const float *ious = decOuts[1].GetTensorData<float>();
            float best = -1e9f;
            for (int c = 0; c < mC; c++) {
                if (ious[c] > best) { best = ious[c]; bestCh = c; }
            }
        }
        const float *mData = decOuts[0].GetTensorData<float>() + (size_t)bestCh * plane;
        std::vector<uint8_t> gray(plane);
        for (size_t i = 0; i < plane; i++) {
            float p = 1.0f / (1.0f + std::exp(-mData[i] * 2.4f));
            gray[i] = (p < 0.04f) ? 0 : (p > 0.96f ? 255 : (uint8_t)std::lround(p * 255.0f));
        }
        return saveGrayscaleBufferPNG(gray.data(), mW, mH, outPath, 1024);
    } catch (const std::exception &e) {
        if (errOut) *errOut = [NSString stringWithUTF8String:e.what()];
        return NO;
    }
}

// ============================================================================
// 4. APPLE VISION NEURAL ENGINE (PERSONA / VOLTO / SOGGETTO ISTANTANEO 1024px)
// ============================================================================
static NSInteger pickInstanceAt(CVPixelBufferRef pb, double nx, double nyTopDown) {
    CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
    size_t w = CVPixelBufferGetWidth(pb);
    size_t h = CVPixelBufferGetHeight(pb);
    size_t bpr = CVPixelBufferGetBytesPerRow(pb);
    uint8_t *ptr = (uint8_t *)CVPixelBufferGetBaseAddress(pb);
    NSInteger found = 0;
    if (ptr && w > 0 && h > 0) {
        int cx = std::max(0, std::min((int)w - 1, (int)llround(nx * (double)(w - 1))));
        int cy = std::max(0, std::min((int)h - 1, (int)llround(nyTopDown * (double)(h - 1))));
        found = ptr[cy * bpr + cx];
        for (int r = 1; r <= 12 && found == 0; r++) {
            for (int dy = -r; dy <= r && found == 0; dy++) {
                for (int dx = -r; dx <= r && found == 0; dx++) {
                    int x = cx + dx, y = cy + dy;
                    if (x >= 0 && x < (int)w && y >= 0 && y < (int)h) {
                        uint8_t v = ptr[y * bpr + x];
                        if (v > 0) found = v;
                    }
                }
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
    return found;
}

static BOOL runFaceMask(VNImageRequestHandler *handler, NSString *outPath, NSInteger *outCount) {
    VNDetectFaceLandmarksRequest *req = [[VNDetectFaceLandmarksRequest alloc] init];
    NSError *err = nil;
    [handler performRequests:@[req] error:&err];
    NSArray<VNFaceObservation *> *faces = req.results;
    if (!faces || faces.count == 0) return NO;
    if (outCount) *outCount = faces.count;

    int sz = 1024;
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceGenericGrayGamma2_2);
    CGContextRef cgCtx = CGBitmapContextCreate(NULL, sz, sz, 8, sz, cs, 0);
    CGColorSpaceRelease(cs);
    if (!cgCtx) return NO;

    CGContextSetGrayFillColor(cgCtx, 0.0, 1.0);
    CGContextFillRect(cgCtx, CGRectMake(0, 0, sz, sz));
    CGContextSetGrayFillColor(cgCtx, 1.0, 1.0);

    for (VNFaceObservation *face in faces) {
        CGRect bb = face.boundingBox;
        CGRect rect = CGRectMake(bb.origin.x * sz, bb.origin.y * sz, bb.size.width * sz, bb.size.height * sz);
        VNFaceLandmarkRegion2D *contour = face.landmarks.faceContour;
        if (contour && contour.pointCount >= 5) {
            const CGPoint *pts = contour.normalizedPoints;
            CGMutablePathRef path = CGPathCreateMutable();
            for (NSUInteger i = 0; i < contour.pointCount; i++) {
                CGFloat px = (bb.origin.x + pts[i].x * bb.size.width) * sz;
                CGFloat py = (bb.origin.y + pts[i].y * bb.size.height) * sz;
                if (i == 0) CGPathMoveToPoint(path, NULL, px, py);
                else CGPathAddLineToPoint(path, NULL, px, py);
            }
            CGFloat fx = (bb.origin.x + pts[0].x * bb.size.width) * sz;
            CGFloat fy = (bb.origin.y + pts[0].y * bb.size.height) * sz;
            CGPathAddQuadCurveToPoint(path, NULL, CGRectGetMidX(rect), MIN((CGFloat)sz, CGRectGetMaxY(rect) + rect.size.height * 0.14), fx, fy);
            CGPathCloseSubpath(path);
            CGContextAddPath(cgCtx, path);
            CGContextFillPath(cgCtx);
            CGPathRelease(path);
        } else {
            CGContextFillEllipseInRect(cgCtx, CGRectInset(rect, -rect.size.width * 0.06, -rect.size.height * 0.10));
        }
    }

    CGImageRef rawImg = CGBitmapContextCreateImage(cgCtx);
    CGContextRelease(cgCtx);
    if (!rawImg) return NO;
    CIImage *ci = [CIImage imageWithCGImage:rawImg];
    CGImageRelease(rawImg);

    CIFilter *blur = [CIFilter filterWithName:@"CIGaussianBlur"];
    if (blur) {
        [blur setValue:ci forKey:kCIInputImageKey];
        [blur setValue:@10.0 forKey:kCIInputRadiusKey];
        if (blur.outputImage) ci = [blur.outputImage imageByCroppingToRect:CGRectMake(0, 0, sz, sz)];
    }
    return saveGrayscaleCIPNG(ci, outPath, sz);
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 4) {
            printJSON(@{@"ok": @NO, @"error": @"Parametri insufficienti per BagBridgeAI"});
            return 1;
        }
        NSString *mode = [[NSString stringWithUTF8String:argv[1]] lowercaseString];
        NSString *inPath = [NSString stringWithUTF8String:argv[2]];
        NSString *outPath = [NSString stringWithUTF8String:argv[3]];

        CGImageRef cgImg = loadCGImage(inPath, 2048);
        if (!cgImg) {
            printJSON(@{@"ok": @NO, @"error": @"Impossibile leggere immagine sorgente"});
            return 1;
        }

        // === ONNX NATIVO 64-BIT MULTI-THREAD ===
        if ([mode isEqualToString:@"birefnet_subject"] || [mode isEqualToString:@"birefnet_background"]) {
            NSString *mDir = argc >= 5 ? [NSString stringWithUTF8String:argv[4]] : @"";
            NSString *errStr = nil;
            BOOL ok = runBiRefNet(cgImg, mDir, outPath, [mode isEqualToString:@"birefnet_background"], &errStr);
            CGImageRelease(cgImg);
            if (ok) {
                printJSON(@{@"ok": @YES, @"engine": @"birefnet-fp32-native", @"mode": mode});
                return 0;
            }
            printJSON(@{@"ok": @NO, @"error": errStr ?: @"Errore BiRefNet nativo"});
            return 2;
        }

        if ([mode isEqualToString:@"skyseg"]) {
            NSString *mDir = argc >= 5 ? [NSString stringWithUTF8String:argv[4]] : @"";
            NSString *errStr = nil;
            BOOL ok = runSkySeg(cgImg, mDir, outPath, &errStr);
            CGImageRelease(cgImg);
            if (ok) {
                printJSON(@{@"ok": @YES, @"engine": @"skyseg-native", @"mode": mode});
                return 0;
            }
            printJSON(@{@"ok": @NO, @"error": errStr ?: @"Errore SkySeg nativo"});
            return 2;
        }

        if ([mode isEqualToString:@"sam_box"] && argc >= 10) {
            NSString *mDir = [NSString stringWithUTF8String:argv[4]];
            NSString *cacheP = [NSString stringWithUTF8String:argv[5]];
            float x0 = (float)atof(argv[6]), y0 = (float)atof(argv[7]);
            float x1 = (float)atof(argv[8]), y1 = (float)atof(argv[9]);
            bool usedCache = false;
            NSString *errStr = nil;
            BOOL ok = runSAM(cgImg, mDir, cacheP, outPath, true, x0, y0, x1, y1, &usedCache, &errStr);
            CGImageRelease(cgImg);
            if (ok) {
                printJSON(@{@"ok": @YES, @"engine": @"sam-vit-b-native", @"mode": mode, @"cached": @(usedCache)});
                return 0;
            }
            printJSON(@{@"ok": @NO, @"error": errStr ?: @"Errore SAM Box nativo"});
            return 2;
        }

        if ([mode isEqualToString:@"sam_point"] && argc >= 8) {
            NSString *mDir = [NSString stringWithUTF8String:argv[4]];
            NSString *cacheP = [NSString stringWithUTF8String:argv[5]];
            float nx = (float)atof(argv[6]), ny = (float)atof(argv[7]);
            bool usedCache = false;
            NSString *errStr = nil;
            BOOL ok = runSAM(cgImg, mDir, cacheP, outPath, false, nx, ny, 0, 0, &usedCache, &errStr);
            CGImageRelease(cgImg);
            if (ok) {
                printJSON(@{@"ok": @YES, @"engine": @"sam-vit-b-native", @"mode": mode, @"cached": @(usedCache)});
                return 0;
            }
            printJSON(@{@"ok": @NO, @"error": errStr ?: @"Errore SAM Point nativo"});
            return 2;
        }

        // === APPLE VISION NEURAL ENGINE ===
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cgImg options:@{}];
        CGImageRelease(cgImg);

        if ([mode isEqualToString:@"face"]) {
            NSInteger count = 0;
            if (runFaceMask(handler, outPath, &count)) {
                printJSON(@{@"ok": @YES, @"engine": @"apple-vision-face", @"mode": mode, @"faces": @(count)});
                return 0;
            }
            printJSON(@{@"ok": @NO, @"error": @"Nessun volto rilevato nell'immagine"});
            return 2;
        }

        if ([mode isEqualToString:@"person"]) {
            VNGeneratePersonSegmentationRequest *req = [[VNGeneratePersonSegmentationRequest alloc] init];
            req.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelAccurate;
            req.outputPixelFormat = kCVPixelFormatType_OneComponent8;
            NSError *err = nil;
            [handler performRequests:@[req] error:&err];
            VNPixelBufferObservation *obs = req.results.firstObject;
            if (obs && saveGrayscaleCIPNG([CIImage imageWithCVPixelBuffer:obs.pixelBuffer], outPath, 1024)) {
                printJSON(@{@"ok": @YES, @"engine": @"apple-vision-person", @"mode": mode});
                return 0;
            }
            printJSON(@{@"ok": @NO, @"error": @"Nessuna persona rilevata"});
            return 2;
        }

        if ([mode isEqualToString:@"subject"] || [mode isEqualToString:@"vision_subject"] ||
            [mode isEqualToString:@"background"] || [mode isEqualToString:@"vision_background"] ||
            [mode isEqualToString:@"click"] || [mode isEqualToString:@"vision_click"]) {
            bool isBg = [mode containsString:@"background"];
            bool isClk = [mode containsString:@"click"];
            if (@available(macOS 14.0, *)) {
                VNGenerateForegroundInstanceMaskRequest *req = [[VNGenerateForegroundInstanceMaskRequest alloc] init];
                NSError *err = nil;
                if ([handler performRequests:@[req] error:&err] && req.results.firstObject) {
                    VNInstanceMaskObservation *obs = req.results.firstObject;
                    NSIndexSet *allInst = obs.allInstances;
                    if (allInst.count > 0) {
                        NSIndexSet *target = allInst;
                        if (isClk && argc >= 6) {
                            NSInteger picked = pickInstanceAt(obs.instanceMask, atof(argv[4]), atof(argv[5]));
                            if (picked > 0) target = [NSIndexSet indexSetWithIndex:(NSUInteger)picked];
                            else {
                                printJSON(@{@"ok": @NO, @"error": @"Nessun oggetto isolato nel punto cliccato"});
                                return 3;
                            }
                        }
                        NSError *mErr = nil;
                        CVPixelBufferRef maskPB = [obs generateScaledMaskForImageForInstances:target fromRequestHandler:handler error:&mErr];
                        if (maskPB) {
                            CIImage *ci = [CIImage imageWithCVPixelBuffer:maskPB];
                            if (isBg) ci = invertCI(ci);
                            BOOL saved = saveGrayscaleCIPNG(ci, outPath, 1024);
                            CVPixelBufferRelease(maskPB);
                            if (saved) {
                                printJSON(@{@"ok": @YES, @"engine": @"apple-vision-neural", @"mode": mode, @"instances": @(target.count)});
                                return 0;
                            }
                        }
                    }
                }
            }
            printJSON(@{@"ok": @NO, @"error": @"Apple Vision non disponibile su questa immagine"});
            return 3;
        }

        printJSON(@{@"ok": @NO, @"error": [NSString stringWithFormat:@"Modalità sconosciuta: %@", mode]});
        return 1;
    }
}
