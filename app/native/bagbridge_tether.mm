/* ==============================================================================
   BagBridgeTether — Motore Nativo USB PTP Tethering + Live View + Controllo Remoto
   100% Open Source · Apple ImageCaptureCore.framework (macOS arm64 + x86_64)
   Zero dipendenze esterne, nessuna lotta con ptpcamerad!

   Supporto nativo:
   - Sony ILCE / Alpha (A7R II, A7R III, A7 IV, ecc.) in modo USB "PC Remote":
     SDIOConnect (0x9201/0x9202), GetAllDevicePropData (0x9209),
     SetControlDeviceA (0x9205), SetControlDeviceB (0x9207),
     Live View 20+ fps (0x1009 handle 0xFFFFC002),
     Remote Capture + Physical Shutter Auto-Download (0x1008/0x1009 0xFFFFC001)
   - Nikon (D810, D800E, Z6/Z7/Z8, ecc.):
     Standard PTP Props (0x1014/0x1016), StartLiveView/EndLiveView/GetLiveViewImage
     (0x9201/0x9202/0x9203), AfDrive (0x90C1), MfDrive (0x9204), Capture + Auto-Download
   - Canon EOS (5DS R, 5D, R5, ecc.):
     SetRemoteMode/EventMode (0x9114/0x9115), EvfOutput (0xD1B0), GetViewFinderData
     (0x9153), RemoteRelease (0x9128/0x9129), DriveLens (0x9155)
   - Fujifilm X/GFX (X-H2, X-T5, ecc.):
     Standard + Fuji PTP Props, LiveView, Capture + ImageCaptureCore Auto-Download

   Protocollo: JSON Lines su stdin (comandi) / stdout (risposte + eventi).
   ============================================================================== */

#import <Foundation/Foundation.h>
#import <ImageCaptureCore/ImageCaptureCore.h>
#include <atomic>
#include <cstring>
#include <vector>

static const uint16_t VID_SONY  = 0x054C;
static const uint16_t VID_NIKON = 0x04B0;
static const uint16_t VID_CANON = 0x04A9;
static const uint16_t VID_FUJI  = 0x04CB;

static dispatch_queue_t gStdoutQueue;

static void emitJSON(NSDictionary *obj) {
    if (!obj) return;
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    if (!data || err) return;
    dispatch_async(gStdoutQueue, ^{
        fwrite(data.bytes, 1, data.length, stdout);
        fputc('\n', stdout);
        fflush(stdout);
    });
}

static NSString *readPTPString(const uint8_t *buf, size_t len, size_t &off) {
    if (off >= len) return @"";
    uint8_t n = buf[off++];
    if (n == 0) return @"";
    size_t byteLen = (size_t)n * 2;
    if (off + byteLen > len) { off = len; return @""; }
    NSString *s = [[NSString alloc] initWithBytes:(buf + off) length:byteLen encoding:NSUTF16LittleEndianStringEncoding];
    off += byteLen;
    if (!s) return @"";
    return [s stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@"\0"]];
}

static uint16_t r16(const uint8_t *b, size_t len, size_t &off) {
    if (off + 2 > len) { off = len; return 0; }
    uint16_t v = (uint16_t)b[off] | ((uint16_t)b[off + 1] << 8);
    off += 2;
    return v;
}
static int16_t rs16(const uint8_t *b, size_t len, size_t &off) { return (int16_t)r16(b, len, off); }
static uint32_t r32(const uint8_t *b, size_t len, size_t &off) {
    if (off + 4 > len) { off = len; return 0; }
    uint32_t v = (uint32_t)b[off] | ((uint32_t)b[off + 1] << 8) | ((uint32_t)b[off + 2] << 16) | ((uint32_t)b[off + 3] << 24);
    off += 4;
    return v;
}
static int32_t rs32(const uint8_t *b, size_t len, size_t &off) { return (int32_t)r32(b, len, off); }
static uint64_t r64(const uint8_t *b, size_t len, size_t &off) {
    uint64_t lo = r32(b, len, off);
    uint64_t hi = r32(b, len, off);
    return lo | (hi << 32);
}

static NSString *formatSonyShutter(uint32_t raw) {
    if (raw == 0 || raw == 0xFFFFFFFF) return @"BULB";
    uint16_t num = (uint16_t)((raw >> 16) & 0xFFFF);
    uint16_t den = (uint16_t)(raw & 0xFFFF);
    if (num == 0 && den == 0) return @"BULB";
    if (den == 0) return @"BULB";
    if (den == 1) return [NSString stringWithFormat:@"%u\"", num];
    if (den == 10) return [NSString stringWithFormat:@"%.1f\"", (double)num / 10.0];
    if (num == 1) return [NSString stringWithFormat:@"1/%u", den];
    return [NSString stringWithFormat:@"%u/%u", num, den];
}

static NSString *formatNikonShutter(uint32_t raw) {
    if (raw == 0xFFFFFFFF) return @"BULB";
    uint16_t num = (uint16_t)((raw >> 16) & 0xFFFF);
    uint16_t den = (uint16_t)(raw & 0xFFFF);
    if (den == 0) return @"--";
    if (den == 1) return [NSString stringWithFormat:@"%u\"", num];
    if (num >= den) return [NSString stringWithFormat:@"%.1f\"", (double)num / (double)den];
    return [NSString stringWithFormat:@"1/%u", (unsigned)round((double)den / MAX(1u, (unsigned)num))];
}

static NSString *formatAperture(uint32_t raw) {
    if (raw == 0 || raw == 0xFFFF || raw == 0xFFFFFFFF) return @"--";
    double f = (double)raw / 100.0;
    if (f >= 10.0 && fabs(f - round(f)) < 0.05) return [NSString stringWithFormat:@"f/%.0f", f];
    return [NSString stringWithFormat:@"f/%.1f", f];
}

static NSString *formatEV(int32_t raw) {
    double ev = (double)raw / 1000.0;
    if (fabs(ev) < 0.05) return @"±0.0";
    return [NSString stringWithFormat:@"%+.1f", ev];
}

static NSString *formatSonyISO(uint32_t raw) {
    if (raw == 0xFFFFFF || raw == 0xFFFFFFFF || raw == 0) return @"AUTO";
    uint32_t val = raw & 0x00FFFFFF;
    if (val == 0xFFFFFF || val == 0) return @"AUTO";
    return [NSString stringWithFormat:@"%u", val];
}

static NSString *sonyWBName(int64_t v) {
    switch (v) {
        case 2: return @"Auto (AWB)";
        case 4: return @"Daylight";
        case 6: return @"Incandescent";
        case 7: return @"Flash";
        case 0x8001: return @"Fluorescent Warm";
        case 0x8002: return @"Fluorescent Cool";
        case 0x8003: return @"Fluorescent Day White";
        case 0x8004: return @"Fluorescent Daylight";
        case 0x8010: return @"Cloudy";
        case 0x8011: return @"Shade";
        case 0x8012: return @"Color Temp (K)";
        case 0x8020: return @"Custom 1";
        case 0x8021: return @"Custom 2";
        case 0x8022: return @"Custom 3";
        case 0x8030: return @"Underwater Auto";
        default: return [NSString stringWithFormat:@"WB (0x%llX)", (unsigned long long)v];
    }
}

static NSString *sonyQualityName(int64_t v) {
    switch (v) {
        case 2: return @"JPEG Standard";
        case 3: return @"JPEG Fine";
        case 4: return @"JPEG Extra Fine";
        case 16: return @"RAW";
        case 18: return @"RAW + JPEG Std";
        case 19: return @"RAW + JPEG Fine";
        case 20: return @"RAW + JPEG X.Fine";
        default: return [NSString stringWithFormat:@"Quality %lld", v];
    }
}

static NSString *sonyExpProgName(int64_t v) {
    switch (v) {
        case 1: return @"Manual";
        case 2: return @"Program (P)";
        case 3: return @"Aperture Priority (A)";
        case 4: return @"Shutter Priority (S)";
        case 0x8000: return @"Intelligent Auto";
        case 0x8001: return @"Superior Auto";
        case 0x8050: return @"Movie (P)";
        case 0x8051: return @"Movie (A)";
        case 0x8052: return @"Movie (S)";
        case 0x8053: return @"Movie (M)";
        default: return [NSString stringWithFormat:@"Mode (0x%llX)", (unsigned long long)v];
    }
}

static NSString *sonyExpProgShort(int64_t v) {
    switch (v) {
        case 1: return @"M";
        case 2: return @"P";
        case 3: return @"A";
        case 4: return @"S";
        case 0x8000: case 0x8001: return @"AUTO";
        default: return @"M";
    }
}

static NSString *sonyFocusModeName(int64_t v) {
    switch (v) {
        case 1: return @"Manual (MF)";
        case 2: return @"AF-S (Single)";
        case 0x8004: return @"AF-C (Continuous)";
        case 0x8005: return @"AF-A (Auto)";
        case 0x8006: return @"DMF";
        default: return [NSString stringWithFormat:@"Focus %lld", v];
    }
}

static NSString *sonyMeteringName(int64_t v) {
    switch (v) {
        case 1: return @"Multi";
        case 2: return @"Center";
        case 3: return @"Spot";
        case 0x8004: return @"Spot Standard";
        case 0x8005: return @"Spot Large";
        case 0x8006: return @"Entire Screen Avg";
        case 0x8007: return @"Highlight";
        default: return [NSString stringWithFormat:@"Metering %lld", v];
    }
}

static NSString *sonyDriveName(int64_t v) {
    switch (v) {
        case 1: return @"Single Shooting";
        case 2: return @"Continuous Hi";
        case 0x8010: return @"Continuous Lo";
        case 0x8012: return @"Continuous Mid";
        case 0x8005: return @"Self-Timer 2s";
        case 0x8004: return @"Self-Timer 10s";
        case 0x8003: return @"Self-Timer 5s";
        case 0x8008: return @"Self-Timer 10s (3x)";
        case 0x8009: return @"Self-Timer 10s (5x)";
        case 0x800E: return @"Self-Timer 2s (3x)";
        case 0x8011: return @"Bracket Cont 0.3EV";
        case 0x8021: return @"Bracket Cont 0.5EV";
        case 0x8031: return @"Bracket Cont 0.7EV";
        case 0x8018: return @"Bracket Single 0.3EV";
        case 0x8028: return @"Bracket Single 0.5EV";
        case 0x8038: return @"Bracket Single 0.7EV";
        default: return [NSString stringWithFormat:@"Drive 0x%llX", (unsigned long long)v];
    }
}

static NSString *sonyDROName(int64_t v) {
    switch (v) {
        case 1: return @"DRO OFF";
        case 2: return @"DRO Auto";
        case 0x11: return @"DRO Lv1";
        case 0x12: return @"DRO Lv2";
        case 0x13: return @"DRO Lv3";
        case 0x14: return @"DRO Lv4";
        case 0x15: return @"DRO Lv5";
        case 0x20: return @"Auto HDR Auto";
        default: return [NSString stringWithFormat:@"DRO %lld", v];
    }
}

static NSString *sonyAspectName(int64_t v) {
    switch (v) {
        case 1: return @"3:2";
        case 2: return @"16:9";
        case 3: return @"4:3";
        case 4: return @"1:1";
        default: return [NSString stringWithFormat:@"Aspect %lld", v];
    }
}

static NSString *sonyFileExtFromHeader(const uint8_t *buf, size_t len) {
    if (len >= 4) {
        if (buf[0] == 0xFF && buf[1] == 0xD8) return @"jpg";
        if ((buf[0] == 'I' && buf[1] == 'I' && buf[2] == 42 && buf[3] == 0) ||
            (buf[0] == 'M' && buf[1] == 'M' && buf[2] == 0 && buf[3] == 42)) return @"arw";
    }
    return @"arw";
}

// ==============================================================================
// TETHER CONTROLLER (ICDeviceBrowser + ICCameraDevice + PTP Sync Bridge)
// ==============================================================================
@interface TetherDaemon : NSObject <ICDeviceBrowserDelegate, ICCameraDeviceDelegate, ICCameraDeviceDownloadDelegate>
@property (strong) ICDeviceBrowser *browser;
@property (strong) NSMutableArray<ICCameraDevice *> *cameras;
@property (strong) ICCameraDevice *activeCam;
@property (copy) NSString *brand; // "sony" | "nikon" | "canon" | "fuji" | "generic"
@property (copy) NSString *manufacturer;
@property (copy) NSString *model;
@property (copy) NSString *serialNumber;
@property (assign) uint32_t txId;
@property (assign) BOOL sessionOpen;
@property (assign) BOOL liveViewOn;
@property (copy) NSString *liveViewFramePath;
@property (assign) uint64_t liveViewSeq;
@property (copy) NSString *destDir;
@property (copy) NSString *namePrefix;
@property (assign) NSInteger shotCounter;
@property (strong) dispatch_queue_t ptpQueue;
@property (strong) dispatch_semaphore_t openSem;
@property (strong) NSError *openErr;
@property (strong) dispatch_semaphore_t closeSem;
@property (strong) dispatch_semaphore_t dlSem;
@property (copy) NSString *lastDownloadedPath;
@property (strong) NSMutableDictionary<NSNumber *, NSDictionary *> *lastPropsMap;
@property (strong) NSDictionary *lastStatusDict;
@property (assign) BOOL captureInProgress;
@property (assign) BOOL nikonLvStarted;
@property (assign) BOOL canonRemoteOn;
@property (assign) BOOL busy;
@end

@implementation TetherDaemon

- (instancetype)init {
    self = [super init];
    if (self) {
        _cameras = [NSMutableArray array];
        _lastPropsMap = [NSMutableDictionary dictionary];
        _ptpQueue = dispatch_queue_create("it.bagbridge.tether.ptp", DISPATCH_QUEUE_SERIAL);
        _txId = 1;
        _brand = @"generic";
        _manufacturer = @"";
        _model = @"";
        _serialNumber = @"";
        _destDir = @"";
        _namePrefix = @"";
        _shotCounter = 1;
        _browser = [[ICDeviceBrowser alloc] init];
        _browser.delegate = self;
        _browser.browsedDeviceTypeMask = (ICDeviceTypeMask)(ICDeviceTypeMaskCamera | ICDeviceLocationTypeMaskLocal);
        [_browser start];
    }
    return self;
}

- (void)deviceBrowser:(ICDeviceBrowser *)browser didAddDevice:(ICDevice *)device moreComing:(BOOL)moreComing {
    if (![device isKindOfClass:[ICCameraDevice class]]) return;
    ICCameraDevice *cam = (ICCameraDevice *)device;
    @synchronized (self.cameras) {
        if (![self.cameras containsObject:cam]) {
            [self.cameras addObject:cam];
        }
    }
    emitJSON(@{
        @"event": @"camera_added",
        @"name": cam.name ?: @"Fotocamera USB",
        @"usbVid": [NSString stringWithFormat:@"0x%04x", (unsigned)cam.usbVendorID],
        @"usbPid": [NSString stringWithFormat:@"0x%04x", (unsigned)cam.usbProductID],
    });
}

- (void)deviceBrowser:(ICDeviceBrowser *)browser didRemoveDevice:(ICDevice *)device moreGoing:(BOOL)moreGoing {
    if (![device isKindOfClass:[ICCameraDevice class]]) return;
    ICCameraDevice *cam = (ICCameraDevice *)device;
    @synchronized (self.cameras) {
        [self.cameras removeObject:cam];
    }
    if (self.activeCam == cam) {
        self.liveViewOn = NO;
        self.sessionOpen = NO;
        self.activeCam = nil;
    }
    emitJSON(@{
        @"event": @"camera_removed",
        @"name": cam.name ?: @"",
    });
}

- (void)device:(ICDevice *)device didOpenSessionWithError:(NSError *)error {
    self.openErr = error;
    self.sessionOpen = (error == nil);
    if (self.openSem) dispatch_semaphore_signal(self.openSem);
}

- (void)device:(ICDevice *)device didCloseSessionWithError:(NSError *)error {
    self.sessionOpen = NO;
    self.liveViewOn = NO;
    if (self.closeSem) dispatch_semaphore_signal(self.closeSem);
}

- (void)didRemoveDevice:(ICDevice *)device {}

- (void)cameraDevice:(ICCameraDevice *)camera didAddItems:(NSArray<ICCameraItem *> *)items {
    // Per Nikon / Canon / Fuji quando la fotocamera notifica un nuovo scatto via ImageCaptureCore!
    if (camera != self.activeCam || !self.sessionOpen) return;
    if ([self.brand isEqualToString:@"sony"]) return; // Sony usa ObjectInMemory 0xFFFFC001
    if (!self.destDir.length) return;
    for (ICCameraItem *item in items) {
        if (![item isKindOfClass:[ICCameraFile class]]) continue;
        ICCameraFile *file = (ICCameraFile *)item;
        NSString *ext = file.name.pathExtension.lowercaseString ?: @"raw";
        NSString *outName = [self nextCaptureFilenameWithExt:ext fallback:file.name];
        NSDictionary *opts = @{
            ICDownloadsDirectoryURL: [NSURL fileURLWithPath:self.destDir],
            ICSaveAsFilename: outName,
            ICOverwrite: @YES,
        };
        [camera requestDownloadFile:file options:opts downloadDelegate:self didDownloadSelector:@selector(didDownloadFile:error:options:contextInfo:) contextInfo:NULL];
    }
}

- (void)didDownloadFile:(ICCameraFile *)file error:(NSError *)error options:(NSDictionary<NSString *,id> *)options contextInfo:(void *)contextInfo {
    if (!error) {
        NSString *savedName = options[ICSavedFilename] ?: options[ICSaveAsFilename] ?: file.name;
        NSString *fullPath = [self.destDir stringByAppendingPathComponent:savedName];
        self.lastDownloadedPath = fullPath;
        emitJSON(@{
            @"event": @"shot_captured",
            @"path": fullPath,
            @"name": savedName,
            @"counter": @(self.shotCounter),
        });
    }
    if (self.dlSem) dispatch_semaphore_signal(self.dlSem);
}

- (void)cameraDevice:(ICCameraDevice *)camera didRemoveItems:(NSArray<ICCameraItem *> *)items {}
- (void)cameraDevice:(ICCameraDevice *)camera didRenameItems:(NSArray<ICCameraItem *> *)items {}
- (void)cameraDeviceDidChangeCapability:(ICCameraDevice *)camera {}
- (void)cameraDevice:(ICCameraDevice *)camera didReceiveThumbnail:(CGImageRef)thumbnail forItem:(ICCameraItem *)item error:(NSError *)error {}
- (void)cameraDevice:(ICCameraDevice *)camera didReceiveMetadata:(NSDictionary *)metadata forItem:(ICCameraItem *)item error:(NSError *)error {}
- (void)cameraDevice:(ICCameraDevice *)camera didReceivePTPEvent:(NSData *)eventData {}
- (void)deviceDidBecomeReadyWithCompleteContentCatalog:(ICCameraDevice *)device {}
- (void)cameraDeviceDidRemoveAccessRestriction:(ICDevice *)device {}
- (void)cameraDeviceDidEnableAccessRestriction:(ICDevice *)device {}

// Sync PTP Command Helper (chiamare SOLO su self.ptpQueue!)
- (BOOL)sendPTP:(uint16_t)code
         params:(const std::vector<uint32_t> &)params
        outData:(NSData *)outData
       respData:(NSData * __autoreleasing *)outRespData
       respCode:(uint16_t *)outRespCode
        timeout:(double)sec {
    if (!self.activeCam || !self.sessionOpen) return NO;
    uint32_t len = (uint32_t)(12 + params.size() * 4);
    std::vector<uint8_t> buf(len, 0);
    uint16_t type = 1;
    uint32_t tid = ++self.txId;
    memcpy(buf.data() + 0, &len, 4);
    memcpy(buf.data() + 4, &type, 2);
    memcpy(buf.data() + 6, &code, 2);
    memcpy(buf.data() + 8, &tid, 4);
    for (size_t i = 0; i < params.size(); i++) {
        uint32_t pv = params[i];
        memcpy(buf.data() + 12 + i * 4, &pv, 4);
    }
    NSData *cmdData = [NSData dataWithBytes:buf.data() length:buf.size()];

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSData *gotData = nil;
    __block uint16_t gotCode = 0;
    __block NSError *gotErr = nil;

    [self.activeCam requestSendPTPCommand:cmdData outData:outData completion:^(NSData *data, NSData *ptpResp, NSError *err) {
        gotData = data;
        gotErr = err;
        if (ptpResp.length >= 8) {
            const uint8_t *rb = (const uint8_t *)ptpResp.bytes;
            gotCode = (uint16_t)rb[6] | ((uint16_t)rb[7] << 8);
        }
        dispatch_semaphore_signal(sem);
    }];

    long waited = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(sec * NSEC_PER_SEC)));
    if (waited != 0 || gotErr) {
        if (outRespCode) *outRespCode = gotCode;
        return NO;
    }
    if (outRespData) *outRespData = gotData;
    if (outRespCode) *outRespCode = gotCode;
    return (gotCode == 0x2001 || gotCode == 0);
}

- (void)parseDeviceInfo:(NSData *)data {
    if (!data || data.length < 16) return;
    const uint8_t *b = (const uint8_t *)data.bytes;
    size_t len = data.length;
    size_t off = 0;
    r16(b, len, off); // std version
    r32(b, len, off); // vendor ext id
    r16(b, len, off); // vendor ext ver
    readPTPString(b, len, off); // vendor ext desc
    r16(b, len, off); // functional mode
    // Skip 4 uint16 arrays: ops, events, deviceProps, captureFormats, imageFormats (actually 5!)
    for (int a = 0; a < 5; a++) {
        uint32_t cnt = r32(b, len, off);
        if (cnt > 4096) return;
        off += (size_t)cnt * 2;
        if (off > len) return;
    }
    NSString *mfg = readPTPString(b, len, off);
    NSString *mdl = readPTPString(b, len, off);
    readPTPString(b, len, off); // device version
    NSString *ser = readPTPString(b, len, off);
    if (mfg.length) self.manufacturer = mfg;
    if (mdl.length) self.model = mdl;
    if (ser.length) self.serialNumber = ser;
}

- (NSString *)nextCaptureFilenameWithExt:(NSString *)ext fallback:(NSString *)fallback {
    NSString *cleanExt = ext.length ? ext.lowercaseString : @"raw";
    if (self.namePrefix.length) {
        NSInteger c = MAX(1, self.shotCounter);
        NSString *candidate = [NSString stringWithFormat:@"%@_%04ld.%@", self.namePrefix, (long)c, cleanExt];
        while ([[NSFileManager defaultManager] fileExistsAtPath:[self.destDir stringByAppendingPathComponent:candidate]]) {
            c++;
            candidate = [NSString stringWithFormat:@"%@_%04ld.%@", self.namePrefix, (long)c, cleanExt];
        }
        self.shotCounter = c + 1;
        return candidate;
    }
    if (fallback.length) return fallback;
    NSInteger c = MAX(1, self.shotCounter);
    self.shotCounter = c + 1;
    return [NSString stringWithFormat:@"DSC_%04ld.%@", (long)c, cleanExt];
}

// ==============================================================================
// SONY PTP PARSER (0x9209 GetAllDevicePropData)
// ==============================================================================
- (NSDictionary *)readSonyStatusDict:(BOOL *)outHasObjectInMem {
    if (outHasObjectInMem) *outHasObjectInMem = NO;
    NSData *dp = nil; uint16_t rc = 0;
    if (![self sendPTP:0x9209 params:{} outData:nil respData:&dp respCode:&rc timeout:2.5] || dp.length < 8) {
        return nil;
    }
    const uint8_t *b = (const uint8_t *)dp.bytes;
    size_t len = dp.length;
    size_t off = 0;
    uint64_t count = r64(b, len, off);
    if (count > 256) count = 256;

    auto readVal = [&](uint16_t dt, int64_t &outNum) -> BOOL {
        switch (dt) {
            case 1: if (off + 1 > len) return NO; outNum = (int8_t)b[off++]; return YES;
            case 2: if (off + 1 > len) return NO; outNum = (uint8_t)b[off++]; return YES;
            case 3: if (off + 2 > len) return NO; outNum = rs16(b, len, off); return YES;
            case 4: if (off + 2 > len) return NO; outNum = r16(b, len, off); return YES;
            case 5: if (off + 4 > len) return NO; outNum = rs32(b, len, off); return YES;
            case 6: if (off + 4 > len) return NO; outNum = (int64_t)r32(b, len, off); return YES;
            case 7: case 8: if (off + 8 > len) return NO; outNum = (int64_t)r64(b, len, off); return YES;
            case 0xFFFF: readPTPString(b, len, off); outNum = 0; return YES;
            default: return NO;
        }
    };

    NSMutableDictionary<NSNumber *, NSDictionary *> *rawMap = [NSMutableDictionary dictionary];
    for (uint64_t i = 0; i < count && off + 7 <= len; i++) {
        uint16_t code = r16(b, len, off);
        uint16_t dt   = r16(b, len, off);
        uint8_t gs    = b[off++];
        uint8_t en    = b[off++];
        int64_t defv = 0, curv = 0;
        if (!readVal(dt, defv) || !readVal(dt, curv)) break;
        if (off >= len) break;
        uint8_t form = b[off++];
        NSMutableArray<NSNumber *> *choices = [NSMutableArray array];
        if (form == 1) {
            int64_t mn = 0, mx = 0, st = 0;
            if (!readVal(dt, mn) || !readVal(dt, mx) || !readVal(dt, st)) break;
        } else if (form == 2) {
            uint16_t nc = r16(b, len, off);
            for (uint16_t j = 0; j < nc && off < len; j++) {
                int64_t cv = 0;
                if (!readVal(dt, cv)) break;
                [choices addObject:@(cv)];
            }
        }
        rawMap[@(code)] = @{
            @"code": @(code), @"dt": @(dt), @"gs": @(gs), @"en": @(en),
            @"cur": @(curv), @"def": @(defv), @"choices": choices,
        };
    }
    self.lastPropsMap = rawMap;

    auto valOf = [&](uint16_t code, int64_t fb = 0) -> int64_t {
        NSDictionary *p = rawMap[@(code)];
        return p ? [p[@"cur"] longLongValue] : fb;
    };
    if (outHasObjectInMem) {
        int64_t oim = valOf(0xD215, 0);
        // Bit 0x8000 indica che il file (es. RAW 42MP) è pronto nel buffer per 0x1008/0x1009!
        // Valori 0x0001..0x7FFF indicano elaborazione ancora in corso nel processore camera.
        *outHasObjectInMem = ((oim & 0x8000) != 0);
    }

    int64_t expProg = valOf(0x500E, 1);
    int64_t shutter = valOf(0xD20D, 0);
    int64_t fnum    = valOf(0x5007, 0);
    int64_t iso     = valOf(0xD21E, 0);
    int64_t ev      = valOf(0x5010, 0);
    int64_t wb      = valOf(0x5005, 2);
    int64_t qual    = valOf(0x5004, 16);
    int64_t focus   = valOf(0x500A, 1);
    int64_t meter   = valOf(0x500B, 1);
    int64_t drive   = valOf(0x5013, 1);
    int64_t dro     = valOf(0xD201, 1);
    int64_t aspect  = valOf(0xD211, 1);
    int64_t flashEv = valOf(0xD200, 0);
    int64_t batt    = valOf(0xD218, -1);
    int64_t maxSz   = valOf(0xD214, 0);
    int64_t colTemp = valOf(0xD20F, 5500);

    NSMutableArray *settings = [NSMutableArray array];
    auto addProp = [&](NSString *group, NSString *label, uint16_t code, NSString *display, NSString *kind, NSString *(^fmt)(int64_t)) {
        NSDictionary *rp = rawMap[@(code)];
        if (!rp) return;
        NSMutableArray *chArr = [NSMutableArray array];
        if ([kind isEqualToString:@"enum"] && fmt) {
            for (NSNumber *cn in rp[@"choices"]) {
                [chArr addObject:@{@"value": cn, @"label": fmt(cn.longLongValue)}];
            }
        }
        BOOL writable = ([kind isEqualToString:@"step"]) || ([kind isEqualToString:@"enum"] && [rp[@"gs"] intValue] == 1 && chArr.count > 1);
        [settings addObject:@{
            @"group": group, @"label": label, @"code": @(code), @"dt": rp[@"dt"],
            @"value": rp[@"cur"], @"display": display ?: @"--",
            @"kind": writable ? kind : @"readonly",
            @"choices": chArr,
        }];
    };

    NSString *camGroup = self.model.length ? self.model : (self.activeCam.name ?: @"Camera");
    addProp(camGroup, @"Exposure Program",   0x500E, sonyExpProgName(expProg),          @"readonly", nil);
    addProp(camGroup, @"Shutter Speed",      0xD20D, formatSonyShutter((uint32_t)shutter), @"step",  nil);
    addProp(camGroup, @"Aperture",           0x5007, formatAperture((uint32_t)fnum),    @"step",     nil);
    addProp(camGroup, @"EV adj.",            0x5010, formatEV((int32_t)ev),             @"step",     nil);
    addProp(camGroup, @"ISO Sensitivity",    0xD21E, formatSonyISO((uint32_t)iso),      @"step",     nil);
    addProp(camGroup, @"White Balance",      0x5005, sonyWBName(wb),                    @"enum",     ^NSString *(int64_t v){ return sonyWBName(v); });
    if (colTemp >= 2500 && colTemp <= 9900) {
        addProp(camGroup, @"Color Temp (K)", 0xD20F, [NSString stringWithFormat:@"%lld K", colTemp], @"readonly", nil);
    }
    addProp(camGroup, @"Aspect Ratio",       0xD211, sonyAspectName(aspect),            @"enum",     ^NSString *(int64_t v){ return sonyAspectName(v); });
    addProp(camGroup, @"Drive Mode",         0x5013, sonyDriveName(drive),              @"enum",     ^NSString *(int64_t v){ return sonyDriveName(v); });
    addProp(camGroup, @"Flash Compensation", 0xD200, formatEV((int32_t)flashEv),        @"step",     nil);
    addProp(camGroup, @"Focus Mode",         0x500A, sonyFocusModeName(focus),          @"readonly", nil);
    addProp(camGroup, @"Metering Mode",      0x500B, sonyMeteringName(meter),           @"readonly", nil);
    addProp(camGroup, @"DRO",                0xD201, sonyDROName(dro),                  @"enum",     ^NSString *(int64_t v){ return sonyDROName(v); });
    addProp(@"Capture", @"Quality",          0x5004, sonyQualityName(qual),             @"enum",     ^NSString *(int64_t v){ return sonyQualityName(v); });
    addProp(@"Status",  @"Battery Remaining",0xD218, batt >= 0 ? [NSString stringWithFormat:@"%lld%%", batt] : @"--", @"readonly", nil);
    if (maxSz > 0) {
        addProp(@"Status", @"Maximum File Size", 0xD214, [NSString stringWithFormat:@"%lld", maxSz], @"readonly", nil);
    }
    [settings addObject:@{@"group": @"About", @"label": @"Manufacturer", @"code": @(0), @"value": @(0), @"display": self.manufacturer ?: @"Sony", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Model",        @"code": @(0), @"value": @(0), @"display": self.model ?: @"", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Serial number",@"code": @(0), @"value": @(0), @"display": self.serialNumber ?: @"--", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Tether connection", @"code": @(0), @"value": @(0), @"display": @"PTP (USB)", @"kind": @"readonly", @"choices": @[]}];

    NSDictionary *resDict = @{
        @"connected": @YES,
        @"brand": @"sony",
        @"manufacturer": self.manufacturer ?: @"Sony",
        @"model": self.model ?: (self.activeCam.name ?: @"Sony"),
        @"serial": self.serialNumber ?: @"",
        @"liveView": @(self.liveViewOn),
        @"lcd": @{
            @"mode": sonyExpProgShort(expProg),
            @"modeFull": sonyExpProgName(expProg),
            @"shutter": formatSonyShutter((uint32_t)shutter),
            @"shutterCode": @(0xD20D),
            @"aperture": formatAperture((uint32_t)fnum),
            @"apertureCode": @(0x5007),
            @"iso": formatSonyISO((uint32_t)iso),
            @"isoCode": @(0xD21E),
            @"ev": formatEV((int32_t)ev),
            @"evNum": @((double)ev / 1000.0),
            @"evCode": @(0x5010),
            @"wb": sonyWBName(wb),
            @"quality": sonyQualityName(qual),
            @"focusMode": sonyFocusModeName(focus),
            @"metering": sonyMeteringName(meter),
            @"drive": sonyDriveName(drive),
            @"battery": @(batt),
        },
        @"settings": settings,
    };
    self.lastStatusDict = resDict;
    return resDict;
}

// ==============================================================================
// GENERIC / NIKON / FUJI STANDARD PTP STATUS (0x1014 GetDevicePropDesc)
// ==============================================================================
- (NSDictionary *)readStandardPTPProp:(uint16_t)code {
    NSData *d = nil; uint16_t rc = 0;
    if (![self sendPTP:0x1014 params:{code} outData:nil respData:&d respCode:&rc timeout:1.0] || d.length < 7) return nil;
    const uint8_t *b = (const uint8_t *)d.bytes;
    size_t len = d.length; size_t off = 0;
    uint16_t pc = r16(b, len, off);
    uint16_t dt = r16(b, len, off);
    uint8_t gs  = b[off++];
    auto rv = [&](int64_t &outN) -> BOOL {
        switch (dt) {
            case 1: if (off + 1 > len) return NO; outN = (int8_t)b[off++]; return YES;
            case 2: if (off + 1 > len) return NO; outN = (uint8_t)b[off++]; return YES;
            case 3: if (off + 2 > len) return NO; outN = rs16(b, len, off); return YES;
            case 4: if (off + 2 > len) return NO; outN = r16(b, len, off); return YES;
            case 5: if (off + 4 > len) return NO; outN = rs32(b, len, off); return YES;
            case 6: if (off + 4 > len) return NO; outN = (int64_t)r32(b, len, off); return YES;
            default: return NO;
        }
    };
    int64_t defv = 0, curv = 0;
    if (!rv(defv) || !rv(curv)) return nil;
    NSMutableArray *choices = [NSMutableArray array];
    if (off < len) {
        uint8_t form = b[off++];
        if (form == 2 && off + 2 <= len) {
            uint16_t nc = r16(b, len, off);
            for (uint16_t i = 0; i < nc && off < len; i++) {
                int64_t cv = 0; if (!rv(cv)) break;
                [choices addObject:@(cv)];
            }
        }
    }
    return @{@"code": @(pc), @"dt": @(dt), @"gs": @(gs), @"cur": @(curv), @"choices": choices};
}

- (NSDictionary *)readGenericStatusDict {
    NSMutableDictionary *rawMap = [NSMutableDictionary dictionary];
    uint16_t codes[] = {0x5001, 0x5004, 0x5005, 0x5007, 0x500A, 0x500B, 0x500D, 0x500E, 0x500F, 0x5010, 0x5013, 0xD100};
    for (uint16_t c : codes) {
        NSDictionary *p = [self readStandardPTPProp:c];
        if (p) rawMap[@(c)] = p;
    }
    self.lastPropsMap = rawMap;

    auto valOf = [&](uint16_t c, int64_t fb = 0) -> int64_t {
        NSDictionary *p = rawMap[@(c)];
        return p ? [p[@"cur"] longLongValue] : fb;
    };
    int64_t batt = valOf(0x5001, -1);
    int64_t fnum = valOf(0x5007, 0);
    int64_t iso  = valOf(0x500F, 0);
    int64_t ev   = valOf(0x5010, 0);
    int64_t wb   = valOf(0x5005, 2);
    int64_t prog = valOf(0x500E, 1);
    BOOL isNikon = [self.brand isEqualToString:@"nikon"];
    uint16_t shutCode = (isNikon && rawMap[@(0xD100)]) ? 0xD100 : 0x500D;
    int64_t shutRaw = valOf(shutCode, 0);
    NSString *shutStr = (shutCode == 0xD100) ? formatNikonShutter((uint32_t)shutRaw) :
                        (shutRaw > 0 ? (shutRaw >= 10000 ? [NSString stringWithFormat:@"%.1f\"", (double)shutRaw / 10000.0] : [NSString stringWithFormat:@"1/%lld", (long long)llround(10000.0 / (double)shutRaw)]) : @"--");

    NSMutableArray *settings = [NSMutableArray array];
    NSString *grp = self.model.length ? self.model : (self.activeCam.name ?: @"Camera");
    auto addStd = [&](NSString *label, uint16_t code, NSString *disp, NSString *kind) {
        NSDictionary *rp = rawMap[@(code)];
        if (!rp) return;
        [settings addObject:@{
            @"group": grp, @"label": label, @"code": @(code), @"dt": rp[@"dt"],
            @"value": rp[@"cur"], @"display": disp ?: @"--",
            @"kind": ([rp[@"gs"] intValue] == 1 ? kind : @"readonly"), @"choices": @[],
        }];
    };
    addStd(@"Exposure Program", 0x500E, sonyExpProgName(prog), @"readonly");
    addStd(@"Shutter Speed",    shutCode, shutStr, @"step");
    addStd(@"Aperture",         0x5007, formatAperture((uint32_t)fnum), @"step");
    addStd(@"EV adj.",          0x5010, formatEV((int32_t)ev), @"step");
    addStd(@"ISO Sensitivity",  0x500F, iso > 0 ? [NSString stringWithFormat:@"%lld", iso] : @"AUTO", @"step");
    addStd(@"White Balance",    0x5005, sonyWBName(wb), @"step");
    [settings addObject:@{@"group": @"Status", @"label": @"Battery Remaining", @"code": @(0x5001), @"value": @(batt), @"display": batt >= 0 ? [NSString stringWithFormat:@"%lld%%", batt] : @"--", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Manufacturer", @"code": @(0), @"value": @(0), @"display": self.manufacturer ?: @"", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Model",        @"code": @(0), @"value": @(0), @"display": self.model ?: @"", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Serial number",@"code": @(0), @"value": @(0), @"display": self.serialNumber ?: @"--", @"kind": @"readonly", @"choices": @[]}];
    [settings addObject:@{@"group": @"About", @"label": @"Tether connection", @"code": @(0), @"value": @(0), @"display": @"PTP (USB)", @"kind": @"readonly", @"choices": @[]}];

    return @{
        @"connected": @YES,
        @"brand": self.brand ?: @"generic",
        @"manufacturer": self.manufacturer ?: @"",
        @"model": self.model ?: (self.activeCam.name ?: @"Camera"),
        @"serial": self.serialNumber ?: @"",
        @"liveView": @(self.liveViewOn),
        @"lcd": @{
            @"mode": sonyExpProgShort(prog),
            @"modeFull": sonyExpProgName(prog),
            @"shutter": shutStr,
            @"shutterCode": @(shutCode),
            @"aperture": formatAperture((uint32_t)fnum),
            @"apertureCode": @(0x5007),
            @"iso": iso > 0 ? [NSString stringWithFormat:@"%lld", iso] : @"AUTO",
            @"isoCode": @(0x500F),
            @"ev": formatEV((int32_t)ev),
            @"evNum": @((double)ev / 1000.0),
            @"evCode": @(0x5010),
            @"wb": sonyWBName(wb),
            @"quality": @"RAW",
            @"focusMode": @"AF",
            @"metering": @"Multi",
            @"drive": @"Single",
            @"battery": @(batt),
        },
        @"settings": settings,
    };
}

// ==============================================================================
// SONY OBJECT DOWNLOAD (0x1008 + 0x1009 handle 0xFFFFC001)
// ==============================================================================
- (NSDictionary *)downloadSonyCapturedObject {
    NSData *infoData = nil; uint16_t rc = 0;
    [self sendPTP:0x1008 params:{0xFFFFC001} outData:nil respData:&infoData respCode:&rc timeout:4.0];
    NSString *camFname = @"";
    if (infoData && infoData.length > 52) {
        size_t off = 52;
        camFname = readPTPString((const uint8_t *)infoData.bytes, infoData.length, off);
    }
    NSData *imgData = nil;
    if (![self sendPTP:0x1009 params:{0xFFFFC001} outData:nil respData:&imgData respCode:&rc timeout:25.0] || imgData.length < 1024) {
        return nil;
    }
    NSString *ext = camFname.pathExtension.lowercaseString;
    if (!ext.length) ext = sonyFileExtFromHeader((const uint8_t *)imgData.bytes, imgData.length);
    NSString *dir = self.destDir.length ? self.destDir : NSTemporaryDirectory();
    [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    NSString *fname = [self nextCaptureFilenameWithExt:ext fallback:camFname];
    NSString *outPath = [dir stringByAppendingPathComponent:fname];
    NSError *werr = nil;
    if (![imgData writeToFile:outPath options:NSDataWritingAtomic error:&werr]) {
        return nil;
    }
    return @{@"path": outPath, @"name": fname, @"size": @(imgData.length), @"counter": @(self.shotCounter)};
}

// ==============================================================================
// LIVE VIEW PUMP (gira su ptpQueue tra un comando e l'altro a ~20 fps!)
// ==============================================================================
- (BOOL)grabOneLiveViewFrame {
    if (!self.liveViewOn || !self.sessionOpen || !self.activeCam || !self.liveViewFramePath.length) return NO;
    NSData *raw = nil; uint16_t rc = 0;
    if ([self.brand isEqualToString:@"sony"]) {
        if (![self sendPTP:0x1009 params:{0xFFFFC002} outData:nil respData:&raw respCode:&rc timeout:1.5]) return NO;
    } else if ([self.brand isEqualToString:@"nikon"]) {
        if (!self.nikonLvStarted) {
            [self sendPTP:0x9201 params:{} outData:nil respData:nil respCode:&rc timeout:2.0];
            self.nikonLvStarted = YES;
            usleep(200000);
        }
        if (![self sendPTP:0x9203 params:{} outData:nil respData:&raw respCode:&rc timeout:1.5]) return NO;
    } else if ([self.brand isEqualToString:@"canon"]) {
        if (![self sendPTP:0x9153 params:{0x00100000} outData:nil respData:&raw respCode:&rc timeout:1.5]) return NO;
    } else {
        if (![self sendPTP:0x902C params:{} outData:nil respData:&raw respCode:&rc timeout:1.5]) return NO;
    }
    if (!raw || raw.length < 512) return NO;
    const uint8_t *b = (const uint8_t *)raw.bytes;
    size_t len = raw.length;
    size_t soi = SIZE_MAX;
    for (size_t i = 0; i + 1 < MIN(len, (size_t)4096); i++) {
        if (b[i] == 0xFF && b[i + 1] == 0xD8 && (i + 2 < len && b[i + 2] == 0xFF)) {
            soi = i;
            break;
        }
    }
    if (soi == SIZE_MAX) return NO;
    // Trova fine JPEG (FF D9 dall'ultimo byte indietro)
    size_t eoi = len;
    for (size_t i = len - 1; i > soi + 2; i--) {
        if (b[i - 1] == 0xFF && b[i] == 0xD9) { eoi = i + 1; break; }
    }
    NSData *jpeg = [NSData dataWithBytes:(b + soi) length:(eoi - soi)];
    NSString *tmpPath = [self.liveViewFramePath stringByAppendingString:@".tmp"];
    if ([jpeg writeToFile:tmpPath atomically:NO]) {
        rename(tmpPath.UTF8String, self.liveViewFramePath.UTF8String);
        self.liveViewSeq++;
        return YES;
    }
    return NO;
}

- (void)scheduleLiveViewTick {
    if (!self.liveViewOn || !self.sessionOpen || self.captureInProgress) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(55 * NSEC_PER_MSEC)), self.ptpQueue, ^{
        if (!self.liveViewOn || !self.sessionOpen || self.captureInProgress) return;
        [self grabOneLiveViewFrame];
        // Ogni ~16 frame su Sony controlla se l'utente ha premuto il tasto scatto fisico sul corpo macchina!
        if ([self.brand isEqualToString:@"sony"] && (self.liveViewSeq % 16 == 0) && !self.captureInProgress) {
            BOOL hasObj = NO;
            [self readSonyStatusDict:&hasObj];
            if (hasObj) {
                NSDictionary *shot = [self downloadSonyCapturedObject];
                if (shot) {
                    emitJSON(@{
                        @"event": @"shot_captured",
                        @"path": shot[@"path"],
                        @"name": shot[@"name"],
                        @"size": shot[@"size"],
                        @"counter": shot[@"counter"],
                    });
                }
            }
        }
        [self scheduleLiveViewTick];
    });
}

// ==============================================================================
// DISPATCH COMANDI JSON DA PYTHON (server.py / tether_engine.py)
// ==============================================================================
- (void)handleCommand:(NSDictionary *)cmd {
    NSString *action = cmd[@"cmd"] ?: @"";
    NSNumber *reqId  = cmd[@"id"] ?: @(0);

    dispatch_async(self.ptpQueue, ^{
        if ([action isEqualToString:@"list"]) {
            NSMutableArray *arr = [NSMutableArray array];
            @synchronized (self.cameras) {
                for (NSUInteger i = 0; i < self.cameras.count; i++) {
                    ICCameraDevice *c = self.cameras[i];
                    NSString *br = @"generic";
                    if (c.usbVendorID == VID_SONY) br = @"sony";
                    else if (c.usbVendorID == VID_NIKON) br = @"nikon";
                    else if (c.usbVendorID == VID_CANON) br = @"canon";
                    else if (c.usbVendorID == VID_FUJI) br = @"fuji";
                    [arr addObject:@{
                        @"index": @(i),
                        @"name": c.name ?: @"Fotocamera USB",
                        @"brand": br,
                        @"usbVid": [NSString stringWithFormat:@"0x%04x", (unsigned)c.usbVendorID],
                        @"usbPid": [NSString stringWithFormat:@"0x%04x", (unsigned)c.usbProductID],
                        @"connected": @(c == self.activeCam && self.sessionOpen),
                    }];
                }
            }
            emitJSON(@{@"id": reqId, @"ok": @YES, @"cameras": arr});
            return;
        }

        if ([action isEqualToString:@"config"]) {
            if (cmd[@"destDir"]) self.destDir = [cmd[@"destDir"] description];
            if (cmd[@"namePrefix"]) self.namePrefix = [cmd[@"namePrefix"] description];
            if (cmd[@"counter"]) self.shotCounter = MAX(1, [cmd[@"counter"] integerValue]);
            emitJSON(@{@"id": reqId, @"ok": @YES});
            return;
        }

        if ([action isEqualToString:@"connect"]) {
            NSInteger idx = [cmd[@"index"] integerValue];
            ICCameraDevice *target = nil;
            @synchronized (self.cameras) {
                if (idx >= 0 && idx < (NSInteger)self.cameras.count) target = self.cameras[idx];
            }
            if (!target) {
                emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Nessuna fotocamera USB PTP rilevata. Verifica che la camera sia accesa e in modalità PC Remote / PTP."});
                return;
            }
            if (self.activeCam && self.sessionOpen && self.activeCam == target) {
                NSDictionary *st = [self.brand isEqualToString:@"sony"] ? [self readSonyStatusDict:nil] : [self readGenericStatusDict];
                emitJSON(@{@"id": reqId, @"ok": @YES, @"status": st ?: @{}});
                return;
            }
            if (self.activeCam && self.sessionOpen) {
                self.liveViewOn = NO;
                self.closeSem = dispatch_semaphore_create(0);
                [self.activeCam requestCloseSession];
                dispatch_semaphore_wait(self.closeSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)));
            }
            self.activeCam = target;
            self.activeCam.delegate = self;
            self.nikonLvStarted = NO;
            self.canonRemoteOn = NO;
            if (target.usbVendorID == VID_SONY) self.brand = @"sony";
            else if (target.usbVendorID == VID_NIKON) self.brand = @"nikon";
            else if (target.usbVendorID == VID_CANON) self.brand = @"canon";
            else if (target.usbVendorID == VID_FUJI) self.brand = @"fuji";
            else self.brand = @"generic";

            self.openErr = nil;
            self.openSem = dispatch_semaphore_create(0);
            [self.activeCam requestOpenSession];
            long w = dispatch_semaphore_wait(self.openSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5.0 * NSEC_PER_SEC)));
            if (w != 0 || self.openErr || !self.sessionOpen) {
                emitJSON(@{@"id": reqId, @"ok": @NO, @"error": self.openErr ? self.openErr.localizedDescription : @"Timeout apertura sessione PTP"});
                return;
            }
            // Leggi GetDeviceInfo (0x1001)
            NSData *devInfo = nil; uint16_t rc = 0;
            if ([self sendPTP:0x1001 params:{} outData:nil respData:&devInfo respCode:&rc timeout:2.0]) {
                [self parseDeviceInfo:devInfo];
            }
            // Handshake specifico produttore
            if ([self.brand isEqualToString:@"sony"]) {
                [self sendPTP:0x9201 params:{1, 0, 0} outData:nil respData:nil respCode:&rc timeout:2.0];
                [self sendPTP:0x9201 params:{2, 0, 0} outData:nil respData:nil respCode:&rc timeout:2.0];
                [self sendPTP:0x9202 params:{0x00C8}  outData:nil respData:nil respCode:&rc timeout:2.0];
                [self sendPTP:0x9201 params:{3, 0, 0} outData:nil respData:nil respCode:&rc timeout:2.0];
            } else if ([self.brand isEqualToString:@"canon"]) {
                [self sendPTP:0x9114 params:{1} outData:nil respData:nil respCode:&rc timeout:2.0];
                [self sendPTP:0x9115 params:{1} outData:nil respData:nil respCode:&rc timeout:2.0];
                self.canonRemoteOn = YES;
            }
            NSDictionary *st = [self.brand isEqualToString:@"sony"] ? [self readSonyStatusDict:nil] : [self readGenericStatusDict];
            emitJSON(@{@"id": reqId, @"ok": @YES, @"status": st ?: @{}});
            return;
        }

        if ([action isEqualToString:@"disconnect"]) {
            self.liveViewOn = NO;
            if (self.activeCam && self.sessionOpen) {
                uint16_t rc = 0;
                if ([self.brand isEqualToString:@"nikon"] && self.nikonLvStarted) {
                    [self sendPTP:0x9202 params:{} outData:nil respData:nil respCode:&rc timeout:1.0];
                    self.nikonLvStarted = NO;
                }
                self.closeSem = dispatch_semaphore_create(0);
                [self.activeCam requestCloseSession];
                dispatch_semaphore_wait(self.closeSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)));
            }
            self.activeCam = nil;
            self.sessionOpen = NO;
            self.lastStatusDict = nil;
            emitJSON(@{@"id": reqId, @"ok": @YES});
            return;
        }

        if ([action isEqualToString:@"status"]) {
            if (!self.activeCam || !self.sessionOpen) {
                emitJSON(@{@"id": reqId, @"ok": @YES, @"status": @{@"connected": @NO}});
                return;
            }
            BOOL hasObj = NO;
            NSDictionary *st = [self.brand isEqualToString:@"sony"] ? [self readSonyStatusDict:&hasObj] : [self readGenericStatusDict];
            if (!st && self.lastStatusDict) {
                NSMutableDictionary *cached = [self.lastStatusDict mutableCopy];
                cached[@"liveView"] = @(self.liveViewOn);
                st = cached;
            }
            if (hasObj && [self.brand isEqualToString:@"sony"] && !self.captureInProgress) {
                NSDictionary *shot = [self downloadSonyCapturedObject];
                if (shot) {
                    emitJSON(@{@"event": @"shot_captured", @"path": shot[@"path"], @"name": shot[@"name"], @"size": shot[@"size"], @"counter": shot[@"counter"]});
                }
            }
            emitJSON(@{@"id": reqId, @"ok": @YES, @"status": st ?: @{@"connected": @(self.sessionOpen), @"liveView": @(self.liveViewOn)}});
            return;
        }

        if ([action isEqualToString:@"liveview"]) {
            BOOL en = [cmd[@"enable"] boolValue];
            if (cmd[@"framePath"]) self.liveViewFramePath = [cmd[@"framePath"] description];
            if (!self.activeCam || !self.sessionOpen) {
                emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Nessuna fotocamera connessa"});
                return;
            }
            self.liveViewOn = en;
            if (en) {
                uint16_t rc = 0;
                if ([self.brand isEqualToString:@"nikon"] && !self.nikonLvStarted) {
                    [self sendPTP:0x9201 params:{} outData:nil respData:nil respCode:&rc timeout:2.0];
                    self.nikonLvStarted = YES;
                    usleep(180000);
                } else if ([self.brand isEqualToString:@"canon"]) {
                    uint32_t pl[3] = {12, 0xD1B0, 2}; // EvfOutput = PC
                    [self sendPTP:0x9110 params:{} outData:[NSData dataWithBytes:pl length:12] respData:nil respCode:&rc timeout:1.5];
                }
                BOOL gotFirst = [self grabOneLiveViewFrame];
                [self scheduleLiveViewTick];
                emitJSON(@{@"id": reqId, @"ok": @YES, @"liveView": @YES, @"gotFrame": @(gotFirst)});
            } else {
                uint16_t rc = 0;
                if ([self.brand isEqualToString:@"nikon"] && self.nikonLvStarted) {
                    [self sendPTP:0x9202 params:{} outData:nil respData:nil respCode:&rc timeout:1.0];
                    self.nikonLvStarted = NO;
                }
                emitJSON(@{@"id": reqId, @"ok": @YES, @"liveView": @NO});
            }
            return;
        }

        if ([action isEqualToString:@"step"]) {
            if (!self.activeCam || !self.sessionOpen) { emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Non connessa"}); return; }
            uint16_t code = (uint16_t)[cmd[@"code"] unsignedIntValue];
            int16_t delta = (int16_t)[cmd[@"delta"] intValue];
            uint16_t rc = 0; BOOL ok = NO;
            if ([self.brand isEqualToString:@"sony"]) {
                // Sony SetControlDeviceB (0x9207) con delta int8/int16
                NSData *payload = [NSData dataWithBytes:&delta length:2];
                ok = [self sendPTP:0x9207 params:{code} outData:payload respData:nil respCode:&rc timeout:1.5];
                if (!ok) {
                    int8_t d8 = (int8_t)delta;
                    ok = [self sendPTP:0x9207 params:{code} outData:[NSData dataWithBytes:&d8 length:1] respData:nil respCode:&rc timeout:1.5];
                }
            } else {
                NSDictionary *rp = self.lastPropsMap[@(code)];
                NSArray<NSNumber *> *ch = rp[@"choices"];
                if (ch.count > 1) {
                    NSUInteger curIdx = [ch indexOfObject:rp[@"cur"]];
                    if (curIdx != NSNotFound) {
                        NSInteger nextIdx = MAX(0, MIN((NSInteger)ch.count - 1, (NSInteger)curIdx + delta));
                        int64_t nv = ch[nextIdx].longLongValue;
                        uint16_t dt = [rp[@"dt"] unsignedShortValue];
                        size_t sz = (dt == 1 || dt == 2) ? 1 : (dt == 3 || dt == 4) ? 2 : 4;
                        ok = [self sendPTP:0x1016 params:{code} outData:[NSData dataWithBytes:&nv length:sz] respData:nil respCode:&rc timeout:1.5];
                    }
                }
            }
            usleep(60000);
            NSDictionary *st = [self.brand isEqualToString:@"sony"] ? [self readSonyStatusDict:nil] : [self readGenericStatusDict];
            emitJSON(@{@"id": reqId, @"ok": @(ok), @"status": st ?: @{}});
            return;
        }

        if ([action isEqualToString:@"set"]) {
            if (!self.activeCam || !self.sessionOpen) { emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Non connessa"}); return; }
            uint16_t code = (uint16_t)[cmd[@"code"] unsignedIntValue];
            int64_t val = [cmd[@"value"] longLongValue];
            NSDictionary *rp = self.lastPropsMap[@(code)];
            uint16_t dt = rp ? [rp[@"dt"] unsignedShortValue] : 4;
            size_t sz = (dt == 1 || dt == 2) ? 1 : (dt == 3 || dt == 4) ? 2 : 4;
            NSData *payload = [NSData dataWithBytes:&val length:sz];
            uint16_t rc = 0; BOOL ok = NO;
            if ([self.brand isEqualToString:@"sony"]) {
                ok = [self sendPTP:0x9205 params:{code} outData:payload respData:nil respCode:&rc timeout:1.5];
            } else {
                ok = [self sendPTP:0x1016 params:{code} outData:payload respData:nil respCode:&rc timeout:1.5];
            }
            usleep(60000);
            NSDictionary *st = [self.brand isEqualToString:@"sony"] ? [self readSonyStatusDict:nil] : [self readGenericStatusDict];
            emitJSON(@{@"id": reqId, @"ok": @(ok), @"status": st ?: @{}});
            return;
        }

        if ([action isEqualToString:@"focus"]) {
            if (!self.activeCam || !self.sessionOpen) { emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Non connessa"}); return; }
            NSString *fAct = cmd[@"action"] ?: @"af";
            int delta = [cmd[@"delta"] intValue];
            uint16_t rc = 0; BOOL ok = NO;
            if ([self.brand isEqualToString:@"sony"]) {
                if ([fAct isEqualToString:@"af"]) {
                    uint16_t press = 2, rel = 1;
                    ok = [self sendPTP:0x9207 params:{0xD2C1} outData:[NSData dataWithBytes:&press length:2] respData:nil respCode:&rc timeout:2.0];
                    usleep(550000);
                    [self sendPTP:0x9207 params:{0xD2C1} outData:[NSData dataWithBytes:&rel length:2] respData:nil respCode:&rc timeout:1.5];
                } else {
                    // Fine MF drive step (-3..-1 / +1..+3) su Sony: 0xD2C8 o 0xD2D1
                    int16_t d = (int16_t)MAX(-7, MIN(7, delta));
                    ok = [self sendPTP:0x9207 params:{0xD2C8} outData:[NSData dataWithBytes:&d length:2] respData:nil respCode:&rc timeout:1.5];
                }
            } else if ([self.brand isEqualToString:@"nikon"]) {
                if ([fAct isEqualToString:@"af"]) {
                    ok = [self sendPTP:0x90C1 params:{} outData:nil respData:nil respCode:&rc timeout:2.5];
                } else {
                    uint32_t dir = delta > 0 ? 1 : 2;
                    uint32_t amt = (uint32_t)(abs(delta) * 180);
                    ok = [self sendPTP:0x9204 params:{dir, amt} outData:nil respData:nil respCode:&rc timeout:1.5];
                }
            } else if ([self.brand isEqualToString:@"canon"]) {
                uint32_t stepCode = delta == 0 ? 0 : (delta > 0 ? (abs(delta) >= 3 ? 0x8003 : (abs(delta) == 2 ? 0x8002 : 0x8001)) : (abs(delta) >= 3 ? 3 : (abs(delta) == 2 ? 2 : 1)));
                ok = [self sendPTP:0x9155 params:{stepCode} outData:nil respData:nil respCode:&rc timeout:1.5];
            }
            emitJSON(@{@"id": reqId, @"ok": @(ok)});
            return;
        }

        if ([action isEqualToString:@"capture"]) {
            if (!self.activeCam || !self.sessionOpen) { emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Nessuna fotocamera connessa"}); return; }
            if (cmd[@"destDir"]) self.destDir = [cmd[@"destDir"] description];
            if (cmd[@"namePrefix"]) self.namePrefix = [cmd[@"namePrefix"] description];
            if (cmd[@"counter"]) self.shotCounter = MAX(1, [cmd[@"counter"] integerValue]);
            self.captureInProgress = YES;

            if ([self.brand isEqualToString:@"sony"]) {
                BOOL wasLv = self.liveViewOn;
                self.liveViewOn = NO; // Pausa breve del pump Live View per dare priorità al trasferimento RAW 82MB!
                uint16_t rc = 0; uint16_t press = 2, rel = 1;
                // Half-press + Full-press shutter
                [self sendPTP:0x9207 params:{0xD2C1} outData:[NSData dataWithBytes:&press length:2] respData:nil respCode:&rc timeout:2.0];
                usleep(120000);
                [self sendPTP:0x9207 params:{0xD2C2} outData:[NSData dataWithBytes:&press length:2] respData:nil respCode:&rc timeout:2.0];
                usleep(160000);
                [self sendPTP:0x9207 params:{0xD2C2} outData:[NSData dataWithBytes:&rel length:2] respData:nil respCode:&rc timeout:2.0];
                [self sendPTP:0x9207 params:{0xD2C1} outData:[NSData dataWithBytes:&rel length:2] respData:nil respCode:&rc timeout:2.0];

                // Attendi bit 0x8000 su ObjectInMemory (0xD215) fino a 15s (per tempi lunghi o RAW 42MP non compresso!)
                BOOL ready = NO;
                for (int t = 0; t < 100; t++) {
                    usleep(150000);
                    [self readSonyStatusDict:&ready];
                    if (ready) break;
                }
                NSDictionary *firstShot = nil;
                if (ready) {
                    firstShot = [self downloadSonyCapturedObject];
                    // Se la fotocamera scatta RAW+JPEG, scarica anche il secondo file subito pronto nel buffer!
                    for (int extra = 0; extra < 2; extra++) {
                        usleep(120000);
                        BOOL moreReady = NO;
                        [self readSonyStatusDict:&moreReady];
                        if (!moreReady) break;
                        NSDictionary *extraShot = [self downloadSonyCapturedObject];
                        if (extraShot) {
                            emitJSON(@{
                                @"event": @"shot_captured",
                                @"path": extraShot[@"path"], @"name": extraShot[@"name"],
                                @"size": extraShot[@"size"], @"counter": extraShot[@"counter"],
                            });
                        }
                    }
                }
                self.captureInProgress = NO;
                if (wasLv) {
                    self.liveViewOn = YES;
                    [self scheduleLiveViewTick];
                }
                if (firstShot) {
                    emitJSON(@{
                        @"id": reqId, @"ok": @YES,
                        @"path": firstShot[@"path"], @"name": firstShot[@"name"],
                        @"size": firstShot[@"size"], @"counter": firstShot[@"counter"],
                    });
                } else {
                    emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Scatto inviato ma nessun file ricevuto dal buffer camera (verifica messa a fuoco / scheda)"});
                }
                return;
            }

            // Nikon / Canon / Fuji / Standard PTP capture
            uint16_t rc = 0;
            self.lastDownloadedPath = nil;
            self.dlSem = dispatch_semaphore_create(0);
            if ([self.brand isEqualToString:@"nikon"]) {
                if (self.nikonLvStarted) {
                    [self sendPTP:0x9202 params:{} outData:nil respData:nil respCode:&rc timeout:1.0];
                    self.nikonLvStarted = NO;
                    usleep(120000);
                }
                [self sendPTP:0x90C0 params:{0xFFFFFFFF, 0} outData:nil respData:nil respCode:&rc timeout:5.0];
            } else if ([self.brand isEqualToString:@"canon"]) {
                [self sendPTP:0x9128 params:{3, 0} outData:nil respData:nil respCode:&rc timeout:3.0];
                usleep(180000);
                [self sendPTP:0x9129 params:{3} outData:nil respData:nil respCode:&rc timeout:2.0];
            } else {
                [self sendPTP:0x100E params:{0, 0} outData:nil respData:nil respCode:&rc timeout:5.0];
            }
            dispatch_semaphore_wait(self.dlSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(12.0 * NSEC_PER_SEC)));
            self.captureInProgress = NO;
            if (self.lastDownloadedPath.length) {
                emitJSON(@{
                    @"id": reqId, @"ok": @YES,
                    @"path": self.lastDownloadedPath,
                    @"name": self.lastDownloadedPath.lastPathComponent,
                    @"counter": @(self.shotCounter),
                });
            } else {
                emitJSON(@{@"id": reqId, @"ok": @YES, @"pending": @YES});
            }
            return;
        }

        if ([action isEqualToString:@"quit"]) {
            self.liveViewOn = NO;
            if (self.activeCam && self.sessionOpen) [self.activeCam requestCloseSession];
            emitJSON(@{@"id": reqId, @"ok": @YES});
            exit(0);
        }

        emitJSON(@{@"id": reqId, @"ok": @NO, @"error": @"Comando sconosciuto"});
    });
}

@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        gStdoutQueue = dispatch_queue_create("it.bagbridge.tether.stdout", DISPATCH_QUEUE_SERIAL);
        TetherDaemon *daemon = [[TetherDaemon alloc] init];

        // Thread lettore stdin JSON-lines
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            char *line = NULL;
            size_t cap = 0;
            ssize_t n;
            while ((n = getline(&line, &cap, stdin)) > 0) {
                NSData *d = [NSData dataWithBytes:line length:(size_t)n];
                NSError *err = nil;
                id obj = [NSJSONSerialization JSONObjectWithData:d options:0 error:&err];
                if ([obj isKindOfClass:[NSDictionary class]]) {
                    [daemon handleCommand:(NSDictionary *)obj];
                }
            }
            free(line);
            exit(0);
        });

        emitJSON(@{@"event": @"ready"});
        [[NSRunLoop currentRunLoop] run];
    }
    return 0;
}
