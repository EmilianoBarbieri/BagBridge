// BagBridge 3 — macOS PTP pass-through helper (phase 7, written by Claude).
//
// A thin bridge between the Python tether manager and Apple ImageCaptureCore (a system framework, not shipped):
// it lists the PTP cameras, opens one session, sends raw PTP operations built by Python and returns the response,
// and forwards the camera's PTP events. All the camera logic lives in Python (src/bbc/engines/ptp/), shared with
// the Windows (WPD) transport. Using ImageCaptureCore avoids fighting macOS's own PTP daemon for the USB device.
//
// Protocol: JSON lines. stdin commands, stdout answers (same "id") and events (no id):
//   {"id":1,"cmd":"list"}                          → {"id":1,"ok":true,"cameras":[{"index","name","vid","pid","serial"}]}
//   {"id":2,"cmd":"open","index":0}                → {"id":2,"ok":true}
//   {"id":3,"cmd":"ptp","op":4097,"params":[...],"data":"<base64>","timeout":10}
//                                                  → {"id":3,"ok":true,"rc":8193,"params":[...],"data":"<b64>"|"dataFile":"/tmp/..."}
//   {"id":4,"cmd":"close"}                         → {"id":4,"ok":true}
//   events: {"event":"ptp","code":16386,"params":[...]}, {"event":"removed"}, {"event":"added","name":...}
// Data larger than 256 KB is written to a temporary file (the caller reads and deletes it).
//
// Build: clang -fobjc-arc -O2 -framework Foundation -framework ImageCaptureCore -o bbc-ptp bbc_ptp.m

#import <Foundation/Foundation.h>
#import <ImageCaptureCore/ImageCaptureCore.h>

static dispatch_queue_t gOut;

static void emit(NSDictionary *o) {
    NSData *d = [NSJSONSerialization dataWithJSONObject:o options:0 error:nil];
    if (!d) return;
    dispatch_sync(gOut, ^{
        fwrite(d.bytes, 1, d.length, stdout);
        fputc('\n', stdout);
        fflush(stdout);
    });
}

static NSArray *paramsOf(NSData *container, size_t headerLen) {
    NSMutableArray *a = [NSMutableArray array];
    const uint8_t *b = container.bytes;
    for (size_t o = headerLen; o + 4 <= container.length && a.count < 5; o += 4) {
        uint32_t v; memcpy(&v, b + o, 4); [a addObject:@(v)];
    }
    return a;
}

@interface Bridge : NSObject <ICDeviceBrowserDelegate, ICCameraDeviceDelegate>
@property (strong) ICDeviceBrowser *browser;
@property (strong) NSMutableArray<ICCameraDevice *> *cams;
@property (strong) ICCameraDevice *cam;
@property (assign) BOOL open;
@property (strong) dispatch_semaphore_t openSem;
@property (strong) NSError *openErr;
@property (assign) uint32_t tid;
@property (strong) dispatch_queue_t work;
@end

@implementation Bridge
- (instancetype)init {
    if ((self = [super init])) {
        _cams = [NSMutableArray array];
        _work = dispatch_queue_create("bbc.ptp.work", DISPATCH_QUEUE_SERIAL);
        _browser = [[ICDeviceBrowser alloc] init];
        _browser.delegate = self;
        _browser.browsedDeviceTypeMask = (ICDeviceTypeMask)(ICDeviceTypeMaskCamera | ICDeviceLocationTypeMaskLocal);
        [_browser start];
    }
    return self;
}

// ------------------------------------------------------------------ browser
- (void)deviceBrowser:(ICDeviceBrowser *)b didAddDevice:(ICDevice *)d moreComing:(BOOL)more {
    if (![d isKindOfClass:[ICCameraDevice class]]) return;
    @synchronized (self.cams) { if (![self.cams containsObject:(ICCameraDevice *)d]) [self.cams addObject:(ICCameraDevice *)d]; }
    emit(@{@"event": @"added", @"name": d.name ?: @""});
}
- (void)deviceBrowser:(ICDeviceBrowser *)b didRemoveDevice:(ICDevice *)d moreGoing:(BOOL)more {
    @synchronized (self.cams) { [self.cams removeObject:(ICCameraDevice *)d]; }
    if (d == self.cam) { self.open = NO; self.cam = nil; emit(@{@"event": @"removed"}); }
}

// ------------------------------------------------------------------ device delegate
- (void)device:(ICDevice *)d didOpenSessionWithError:(NSError *)e {
    self.openErr = e; self.open = (e == nil);
    if (self.openSem) dispatch_semaphore_signal(self.openSem);
}
- (void)device:(ICDevice *)d didCloseSessionWithError:(NSError *)e { self.open = NO; }
- (void)didRemoveDevice:(ICDevice *)d { if (d == self.cam) { self.open = NO; self.cam = nil; emit(@{@"event": @"removed"}); } }
- (void)cameraDevice:(ICCameraDevice *)c didReceivePTPEvent:(NSData *)ev {
    if (ev.length < 12) return;
    uint16_t code; memcpy(&code, (const uint8_t *)ev.bytes + 6, 2);
    emit(@{@"event": @"ptp", @"code": @(code), @"params": paramsOf(ev, 12)});
}
- (void)cameraDevice:(ICCameraDevice *)c didAddItems:(NSArray<ICCameraItem *> *)items {
    // some bodies report new shots only through the catalog: forward them as ObjectAdded events
    for (ICCameraItem *it in items) {
        if (@available(macOS 10.15, *)) {
            uint32_t h = (uint32_t)it.ptpObjectHandle;
            if (h) emit(@{@"event": @"ptp", @"code": @(0x4002), @"params": @[@(h)]});
        }
    }
}
- (void)cameraDevice:(ICCameraDevice *)c didRemoveItems:(NSArray<ICCameraItem *> *)items {}
- (void)cameraDevice:(ICCameraDevice *)c didRenameItems:(NSArray<ICCameraItem *> *)items {}
- (void)cameraDeviceDidChangeCapability:(ICCameraDevice *)c {}
- (void)cameraDevice:(ICCameraDevice *)c didReceiveThumbnail:(CGImageRef)t forItem:(ICCameraItem *)i error:(NSError *)e {}
- (void)cameraDevice:(ICCameraDevice *)c didReceiveMetadata:(NSDictionary *)m forItem:(ICCameraItem *)i error:(NSError *)e {}
- (void)deviceDidBecomeReadyWithCompleteContentCatalog:(ICCameraDevice *)d {}
- (void)cameraDeviceDidRemoveAccessRestriction:(ICDevice *)d {}
- (void)cameraDeviceDidEnableAccessRestriction:(ICDevice *)d {}

// ------------------------------------------------------------------ commands
- (void)handle:(NSDictionary *)c {
    NSNumber *rid = c[@"id"] ?: @0;
    NSString *cmd = c[@"cmd"] ?: @"";
    if ([cmd isEqualToString:@"list"]) {
        NSMutableArray *a = [NSMutableArray array];
        @synchronized (self.cams) {
            [self.cams enumerateObjectsUsingBlock:^(ICCameraDevice *d, NSUInteger i, BOOL *stop) {
                [a addObject:@{@"index": @(i), @"name": d.name ?: @"Camera", @"vid": @(d.usbVendorID), @"pid": @(d.usbProductID),
                               @"serial": d.serialNumberString ?: @""}];
            }];
        }
        emit(@{@"id": rid, @"ok": @YES, @"cameras": a});
    } else if ([cmd isEqualToString:@"open"]) {
        NSUInteger i = [c[@"index"] unsignedIntegerValue];
        ICCameraDevice *d = nil;
        @synchronized (self.cams) { if (i < self.cams.count) d = self.cams[i]; }
        if (!d) { emit(@{@"id": rid, @"ok": @NO, @"error": @"Camera not found"}); return; }
        self.cam = d; d.delegate = self;
        self.openSem = dispatch_semaphore_create(0);
        self.openErr = nil;
        dispatch_async(dispatch_get_main_queue(), ^{ [d requestOpenSession]; });
        long w = dispatch_semaphore_wait(self.openSem, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC));
        if (w != 0 || !self.open) {
            emit(@{@"id": rid, @"ok": @NO, @"error": self.openErr.localizedDescription ?: @"Cannot open the camera session"});
            return;
        }
        emit(@{@"id": rid, @"ok": @YES});
    } else if ([cmd isEqualToString:@"ptp"]) {
        [self ptp:c rid:rid];
    } else if ([cmd isEqualToString:@"close"]) {
        if (self.cam && self.open) dispatch_async(dispatch_get_main_queue(), ^{ [self.cam requestCloseSession]; });
        self.open = NO;
        emit(@{@"id": rid, @"ok": @YES});
    } else {
        emit(@{@"id": rid, @"ok": @NO, @"error": @"Unknown command"});
    }
}

- (void)ptp:(NSDictionary *)c rid:(NSNumber *)rid {
    if (!self.cam || !self.open) { emit(@{@"id": rid, @"ok": @NO, @"error": @"No camera session"}); return; }
    uint16_t op = (uint16_t)[c[@"op"] unsignedIntValue];
    NSArray *ps = c[@"params"] ?: @[];
    uint32_t n = (uint32_t)MIN(ps.count, (NSUInteger)5);
    uint32_t len = 12 + 4 * n;
    NSMutableData *cmd = [NSMutableData dataWithLength:len];
    uint8_t *b = cmd.mutableBytes;
    uint16_t type = 1; uint32_t tid = ++self.tid;
    memcpy(b, &len, 4); memcpy(b + 4, &type, 2); memcpy(b + 6, &op, 2); memcpy(b + 8, &tid, 4);
    for (uint32_t i = 0; i < n; i++) { uint32_t v = [ps[i] unsignedIntValue]; memcpy(b + 12 + 4 * i, &v, 4); }
    NSData *out = nil;
    if ([c[@"data"] isKindOfClass:[NSString class]]) out = [[NSData alloc] initWithBase64EncodedString:c[@"data"] options:0];
    double timeout = [c[@"timeout"] doubleValue] > 0 ? [c[@"timeout"] doubleValue] : 10.0;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSData *gotData = nil, *gotResp = nil; __block NSError *gotErr = nil;
    [self.cam requestSendPTPCommand:cmd outData:out completion:^(NSData *data, NSData *resp, NSError *err) {
        gotData = data; gotResp = resp; gotErr = err;
        dispatch_semaphore_signal(sem);
    }];
    if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout * NSEC_PER_SEC))) != 0) {
        emit(@{@"id": rid, @"ok": @NO, @"error": @"PTP timeout"}); return;
    }
    if (gotErr) { emit(@{@"id": rid, @"ok": @NO, @"error": gotErr.localizedDescription ?: @"PTP error"}); return; }
    uint16_t rc = 0;
    if (gotResp.length >= 8) memcpy(&rc, (const uint8_t *)gotResp.bytes + 6, 2);
    NSMutableDictionary *r = [@{@"id": rid, @"ok": @YES, @"rc": @(rc), @"params": gotResp ? paramsOf(gotResp, 12) : @[]} mutableCopy];
    if (gotData.length > 256 * 1024) {
        NSString *f = [NSTemporaryDirectory() stringByAppendingPathComponent:[NSString stringWithFormat:@"bbc-ptp-%d-%u.bin", getpid(), tid]];
        if ([gotData writeToFile:f atomically:NO]) r[@"dataFile"] = f;
    } else if (gotData.length) {
        r[@"data"] = [gotData base64EncodedStringWithOptions:0];
    }
    emit(r);
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        gOut = dispatch_queue_create("bbc.ptp.out", DISPATCH_QUEUE_SERIAL);
        Bridge *br = [[Bridge alloc] init];
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            char *line = NULL; size_t cap = 0; ssize_t n;
            while ((n = getline(&line, &cap, stdin)) > 0) {
                NSData *d = [NSData dataWithBytes:line length:(NSUInteger)n];
                NSDictionary *c = [NSJSONSerialization JSONObjectWithData:d options:0 error:nil];
                if ([c isKindOfClass:[NSDictionary class]]) dispatch_async(br.work, ^{ [br handle:c]; });
            }
            exit(0);    // the parent closed stdin
        });
        [[NSRunLoop mainRunLoop] run];
    }
    return 0;
}
