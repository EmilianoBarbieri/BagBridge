/* ==============================================================================
   BagBridgeRaw — Motore Demosaic RAW Nativo ad Alta Qualità (macOS arm64 + x86_64)
   100% Open Source · Apple CoreImage (CIFilter RAW) + ImageIO + ColorSync sRGB
   - Esegue il VERO demosaic del sensore RAW (Sony ARW, Nikon NEF, Fuji RAF,
     Canon CR2/CR3, DNG, ORF, RW2, PEF, IIQ) invece del JPEG embedded a bassa
     risoluzione!
   - Ridimensionamento Lanczos di precisione (CILanczosScaleTransform) alla
     dimensione proxy scelta (1440 / 2560 / 3840 / 5120 / Originale 100%).
   - Output JPEG alta qualità (q95) profilato in sRGB calibrato, pronto per
     WebGL 60 fps in BagBridge/Proxies/.

   Uso: BagBridgeRaw <input_raw_path> <output_jpg_path> [max_edge_px] [quality_0_100]
   ============================================================================== */

#import <Foundation/Foundation.h>
#import <CoreImage/CoreImage.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>
#include <cstdio>
#include <cstdlib>
#include <cmath>

static CIImage *loadFullDemosaicRAW(NSURL *url) {
    // CoreImage RAW full-sensor demosaic (NEVER embedded low-res JPEG!).
    // Disables aggressive Apple default sharpening & luma NR so Fuji X-Trans sensors
    // remain artifact-free (no "watercolor worms") and fine grain stays authentic,
    // leaving sharpening & luminance/chroma denoise to BagBridge's non-destructive GPU pipeline.
    NSDictionary *opts = @{
        kCIInputAllowDraftModeKey: @NO,
        kCIInputEnableVendorLensCorrectionKey: @YES,
        kCIInputBoostKey: @(1.0),
        kCIInputBoostShadowAmountKey: @(0.12),
        kCIInputNoiseReductionAmountKey: @(0.0),
        kCIInputLuminanceNoiseReductionAmountKey: @(0.0),
        kCIInputNoiseReductionSharpnessAmountKey: @(0.0),
        kCIInputColorNoiseReductionAmountKey: @(0.22),
    };
    CIFilter *rawFilter = [CIFilter filterWithImageURL:url options:opts];
    if (rawFilter && rawFilter.outputImage) {
        CIImage *img = rawFilter.outputImage;
        if (img.extent.size.width >= 32 && img.extent.size.height >= 32) {
            return img;
        }
    }
    // Fallback generico CIImage (per TIFF/PSD/HEIC/JPG o RAW speciali) con orientamento EXIF
    CIImage *fallback = [CIImage imageWithContentsOfURL:url options:@{
        kCIImageApplyOrientationProperty: @YES,
    }];
    return fallback;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 3) {
            fprintf(stderr, "Usage: BagBridgeRaw <input> <output.jpg> [max_px=2560] [quality=95]\n");
            return 2;
        }
        NSString *inPath = [NSString stringWithUTF8String:argv[1]];
        NSString *outPath = [NSString stringWithUTF8String:argv[2]];
        int maxEdge = (argc >= 4) ? atoi(argv[3]) : 0;
        int qualityInt = (argc >= 5) ? atoi(argv[4]) : 98;
        if (qualityInt < 60) qualityInt = 60;
        if (qualityInt > 100) qualityInt = 100;

        NSURL *inURL = [NSURL fileURLWithPath:inPath];
        CIImage *img = loadFullDemosaicRAW(inURL);
        if (!img) {
            fprintf(stderr, "BagBridgeRaw: decode failed for %s\n", argv[1]);
            return 1;
        }

        CGRect ext = img.extent;
        double w = ext.size.width;
        double h = ext.size.height;
        if (w < 8 || h < 8) {
            fprintf(stderr, "BagBridgeRaw: invalid extent %.0fx%.0f\n", w, h);
            return 1;
        }

        // Normalizza origine a (0,0)
        if (ext.origin.x != 0 || ext.origin.y != 0) {
            img = [img imageByApplyingTransform:CGAffineTransformMakeTranslation(-ext.origin.x, -ext.origin.y)];
        }

        // Ridimensionamento Lanczos SOLO se richiesto esplicitamente (< 16000 px).
        // Con maxEdge <= 0 o >= 16000 genera Full Resolution 1:1 nativa del sensore!
        double longEdge = fmax(w, h);
        if (maxEdge > 0 && maxEdge < 16000 && longEdge > (double)maxEdge) {
            double scale = (double)maxEdge / longEdge;
            CIFilter *lanczos = [CIFilter filterWithName:@"CILanczosScaleTransform"];
            if (lanczos) {
                [lanczos setValue:img forKey:kCIInputImageKey];
                [lanczos setValue:@(scale) forKey:kCIInputScaleKey];
                [lanczos setValue:@(1.0) forKey:kCIInputAspectRatioKey];
                CIImage *scaled = lanczos.outputImage;
                if (scaled) img = scaled;
            } else {
                img = [img imageByApplyingTransform:CGAffineTransformMakeScale(scale, scale)];
            }
        }

        CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        NSDictionary *ctxOpts = @{
            kCIContextWorkingColorSpace: (__bridge id)srgb,
            kCIContextOutputColorSpace: (__bridge id)srgb,
            kCIContextHighQualityDownsample: @YES,
        };
        CIContext *ctx = [CIContext contextWithOptions:ctxOpts];

        CGRect outRect = CGRectIntegral(img.extent);
        CGImageRef cgImg = [ctx createCGImage:img fromRect:outRect format:kCIFormatRGBA8 colorSpace:srgb];
        if (!cgImg) {
            CGColorSpaceRelease(srgb);
            fprintf(stderr, "BagBridgeRaw: createCGImage failed\n");
            return 1;
        }

        NSString *tmpPath = [outPath stringByAppendingString:@".tmp"];
        NSURL *tmpURL = [NSURL fileURLWithPath:tmpPath];
        CGImageDestinationRef dst = CGImageDestinationCreateWithURL((__bridge CFURLRef)tmpURL, CFSTR("public.jpeg"), 1, NULL);
        if (!dst) {
            CGImageRelease(cgImg);
            CGColorSpaceRelease(srgb);
            fprintf(stderr, "BagBridgeRaw: destination failed\n");
            return 1;
        }

        NSDictionary *dstProps = @{
            (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @((double)qualityInt / 100.0),
        };
        CGImageDestinationAddImage(dst, cgImg, (__bridge CFDictionaryRef)dstProps);
        BOOL ok = CGImageDestinationFinalize(dst);
        CFRelease(dst);
        CGImageRelease(cgImg);
        CGColorSpaceRelease(srgb);

        if (!ok) {
            [[NSFileManager defaultManager] removeItemAtPath:tmpPath error:nil];
            fprintf(stderr, "BagBridgeRaw: finalize failed\n");
            return 1;
        }

        rename(tmpPath.UTF8String, outPath.UTF8String);
        printf("OK %dx%d\n", (int)outRect.size.width, (int)outRect.size.height);
        return 0;
    }
}
