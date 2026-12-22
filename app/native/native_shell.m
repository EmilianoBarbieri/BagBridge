#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface AppDelegate : NSObject <NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate>
@property (strong, nonatomic) NSWindow *window;
@property (strong, nonatomic) WKWebView *webView;
@property (strong, nonatomic) NSTask *serverTask;
@property (strong, nonatomic) NSPipe *stdoutPipe;
@property (strong, nonatomic) NSPipe *stderrPipe;
@property (strong, nonatomic) NSMutableString *stderrLog;
@property (copy, nonatomic) NSString *appTitle;
@property (copy, nonatomic) NSString *serverURL;
@property (assign, nonatomic) BOOL loaded;
@property (assign, nonatomic) BOOL usingBundledPython;
@property (assign, nonatomic) NSInteger loadRetryCount;
@end

@implementation AppDelegate

- (BOOL)isWorkingPythonBinary:(NSString *)path {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (!path.length || ![fm isExecutableFileAtPath:path]) {
        return NO;
    }
    // Quick sanity check so we NEVER launch an empty Apple xcode-select shim on fresh Macs!
    NSTask *probe = [[NSTask alloc] init];
    probe.executableURL = [NSURL fileURLWithPath:path];
    probe.arguments = @[@"-c", @"import sys; print(sys.version_info[0])"];
    NSPipe *outP = [NSPipe pipe];
    probe.standardOutput = outP;
    probe.standardError = [NSPipe pipe];
    NSError *err = nil;
    if (![probe launchAndReturnError:&err]) {
        return NO;
    }
    [probe waitUntilExit];
    if (probe.terminationStatus != 0) {
        return NO;
    }
    NSData *d = [[outP fileHandleForReading] readDataToEndOfFile];
    NSString *s = [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
    return [[s stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] isEqualToString:@"3"];
}

- (NSString *)findPythonBinary {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *resPath = [[NSBundle mainBundle] resourcePath];

    // 1. FIRST PRIORITY: self-contained bundled Python runtime inside .app/Contents/Resources/python/
    NSArray<NSString *> *bundledCandidates = @[
        [resPath stringByAppendingPathComponent:@"python/bin/python3.11"],
        [resPath stringByAppendingPathComponent:@"python/bin/python3"]
    ];
    for (NSString *bp in bundledCandidates) {
        if ([fm isExecutableFileAtPath:bp]) {
            self.usingBundledPython = YES;
            return bp;
        }
    }

    // 2. FALLBACK (dev / external runtimes): probe real Python 3 installations, rejecting Xcode stubs
    self.usingBundledPython = NO;
    NSArray<NSString *> *candidates = @[
        @"/opt/homebrew/bin/python3",
        @"/Library/Frameworks/Python.framework/Versions/Current/bin/python3",
        @"/usr/local/bin/python3",
        @"/usr/bin/python3"
    ];
    for (NSString *path in candidates) {
        if ([self isWorkingPythonBinary:path]) {
            return path;
        }
    }
    return nil;
}

- (NSString *)escapeHTML:(NSString *)raw {
    if (!raw) return @"";
    NSString *s = [raw stringByReplacingOccurrencesOfString:@"&" withString:@"&amp;"];
    s = [s stringByReplacingOccurrencesOfString:@"<" withString:@"&lt;"];
    s = [s stringByReplacingOccurrencesOfString:@">" withString:@"&gt;"];
    return s;
}

- (void)showStartupError:(NSString *)title detail:(NSString *)detail {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSString *html = [NSString stringWithFormat:
            @"<!doctype html><html><body style='margin:0;min-height:100vh;background:#000000;color:#F4F4F5;"
             "font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;"
             "justify-content:center;padding:32px;box-sizing:border-box;'>"
             "<div style='max-width:620px;width:100%%;background:#0C0C0F;border:1px solid rgba(255,255,255,0.12);"
             "border-radius:12px;padding:24px;'>"
             "<div style='font-size:17px;font-weight:700;margin-bottom:8px;color:#F87171;'>%@</div>"
             "<pre style='margin:12px 0 0;padding:12px;background:#050507;border:1px solid rgba(255,255,255,0.08);"
             "border-radius:8px;font-size:11.5px;line-height:1.5;color:#D4D4D8;white-space:pre-wrap;"
             "word-break:break-word;max-height:300px;overflow:auto;'>%@</pre>"
             "</div></body></html>",
            [self escapeHTML:title],
            [self escapeHTML:detail]];
        [self.webView loadHTMLString:html baseURL:nil];
    });
}

- (void)setupMainMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    // App Menu
    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:appMenuItem];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:self.appTitle];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"About %@", self.appTitle]
                       action:@selector(orderFrontStandardAboutPanel:)
                keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Hide %@", self.appTitle]
                       action:@selector(hide:)
                keyEquivalent:@"h"];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Quit %@", self.appTitle]
                       action:@selector(terminate:)
                keyEquivalent:@"q"];
    [appMenuItem setSubmenu:appMenu];

    // Edit Menu (Undo/Redo routed to BagBridgeDevelop when not editing text, plus Copy/Paste/Select All)
    NSMenuItem *editMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:editMenuItem];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(performBagBridgeUndo:) keyEquivalent:@"z"];
    NSMenuItem *redoItem = [editMenu addItemWithTitle:@"Redo" action:@selector(performBagBridgeRedo:) keyEquivalent:@"Z"];
    redoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];

    // View Menu
    NSMenuItem *viewMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:viewMenuItem];
    NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"View"];
    [viewMenu addItemWithTitle:@"Reload" action:@selector(reloadWebView:) keyEquivalent:@"r"];
    [viewMenuItem setSubmenu:viewMenu];

    // Camera Menu (Remote Shutter Cmd+K & Live View Cmd+L anywhere in the app)
    NSMenuItem *camMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:camMenuItem];
    NSMenu *camMenu = [[NSMenu alloc] initWithTitle:@"Camera"];
    [camMenu addItemWithTitle:@"Capture Shot" action:@selector(triggerRemoteCapture:) keyEquivalent:@"k"];
    [camMenu addItemWithTitle:@"Start / Stop Live View" action:@selector(toggleRemoteLiveView:) keyEquivalent:@"l"];
    [camMenuItem setSubmenu:camMenu];

    // Window Menu
    NSMenuItem *winMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:winMenuItem];
    NSMenu *winMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    [winMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [winMenu addItem:[NSMenuItem separatorItem]];
    [winMenu addItemWithTitle:@"Close Window" action:@selector(performClose:) keyEquivalent:@"w"];
    [winMenuItem setSubmenu:winMenu];

    [NSApp setMainMenu:mainMenu];
}

- (void)reloadWebView:(id)sender {
    if (self.serverURL.length > 0) {
        [self.webView reload];
    }
}

- (void)triggerRemoteCapture:(id)sender {
    [self.webView evaluateJavaScript:@"window.BagBridgeTether && window.BagBridgeTether.capture && window.BagBridgeTether.capture();" completionHandler:nil];
}

- (void)toggleRemoteLiveView:(id)sender {
    [self.webView evaluateJavaScript:@"window.BagBridgeTether && window.BagBridgeTether.toggleLiveView && window.BagBridgeTether.toggleLiveView();" completionHandler:nil];
}

- (void)performBagBridgeUndo:(id)sender {
    NSString *js = @"(function(){"
        "var ae=document.activeElement, t=(ae&&ae.tagName||'').toLowerCase(), tp=(ae&&ae.type||'').toLowerCase();"
        "var isTxt=(t==='textarea'||(ae&&ae.isContentEditable)||(t==='input'&&['text','search','number','password','email','url','tel'].indexOf(tp)>=0));"
        "if(isTxt){ document.execCommand('undo'); return; }"
        "if(window.BagBridgeDevelop && window.BagBridgeDevelop.undo){ window.BagBridgeDevelop.undo(); }"
        "})();";
    [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)performBagBridgeRedo:(id)sender {
    NSString *js = @"(function(){"
        "var ae=document.activeElement, t=(ae&&ae.tagName||'').toLowerCase(), tp=(ae&&ae.type||'').toLowerCase();"
        "var isTxt=(t==='textarea'||(ae&&ae.isContentEditable)||(t==='input'&&['text','search','number','password','email','url','tel'].indexOf(tp)>=0));"
        "if(isTxt){ document.execCommand('redo'); return; }"
        "if(window.BagBridgeDevelop && window.BagBridgeDevelop.redo){ window.BagBridgeDevelop.redo(); }"
        "})();";
    [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)startPythonServer {
    NSString *resPath = [[NSBundle mainBundle] resourcePath];
    NSString *scriptPath = [resPath stringByAppendingPathComponent:@"app/app.py"];
    NSString *pythonPath = [self findPythonBinary];

    if (!pythonPath) {
        [self showStartupError:[NSString stringWithFormat:@"%@ — Python Runtime Not Found", self.appTitle]
                        detail:@"No working Python 3 runtime was found on this Mac.\n\n"
                               "Please download the latest self-contained BagBridge DMG (which bundles Python 3.11), "
                               "or install Python 3 from python.org / Xcode Command Line Tools (xcode-select --install)."];
        return;
    }

    self.stderrLog = [NSMutableString string];
    self.serverTask = [[NSTask alloc] init];
    self.serverTask.executableURL = [NSURL fileURLWithPath:pythonPath];

    NSMutableDictionary *env = [NSMutableDictionary dictionaryWithDictionary:[[NSProcessInfo processInfo] environment]];
    env[@"APP_BUNDLE_MODE"] = @"1";
    env[@"PYTHONUNBUFFERED"] = @"1";
    env[@"PYTHONDONTWRITEBYTECODE"] = @"1";

    if (self.usingBundledPython) {
        NSString *pyHome = [resPath stringByAppendingPathComponent:@"python"];
        env[@"PYTHONHOME"] = pyHome;
        env[@"PYTHONNOUSERSITE"] = @"1";
        [env removeObjectForKey:@"PYTHONPATH"];
        self.serverTask.arguments = @[@"-s", scriptPath, @"--no-open", @"--port", @"0"];
    } else {
        self.serverTask.arguments = @[scriptPath, @"--no-open", @"--port", @"0"];
    }
    self.serverTask.environment = env;

    self.stdoutPipe = [NSPipe pipe];
    self.stderrPipe = [NSPipe pipe];
    self.serverTask.standardOutput = self.stdoutPipe;
    self.serverTask.standardError = self.stderrPipe;

    __weak typeof(self) weakSelf = self;

    NSFileHandle *errHandle = [self.stderrPipe fileHandleForReading];
    errHandle.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *data = [handle availableData];
        if (data.length == 0) {
            handle.readabilityHandler = nil;
            return;
        }
        NSString *chunk = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        if (chunk.length > 0) {
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (strongSelf) {
                @synchronized(strongSelf.stderrLog) {
                    if (strongSelf.stderrLog.length < 8192) {
                        [strongSelf.stderrLog appendString:chunk];
                    }
                }
            }
        }
    };

    NSFileHandle *readHandle = [self.stdoutPipe fileHandleForReading];
    readHandle.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *data = [handle availableData];
        if (data.length == 0) {
            handle.readabilityHandler = nil;
            return;
        }
        NSString *chunk = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        if (!chunk) return;
        for (NSString *line in [chunk componentsSeparatedByCharactersInSet:[NSCharacterSet newlineCharacterSet]]) {
            if ([line hasPrefix:@"READY_URL="]) {
                NSString *urlStr = [[line substringFromIndex:10] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                dispatch_async(dispatch_get_main_queue(), ^{
                    __strong typeof(weakSelf) strongSelf = weakSelf;
                    if (!strongSelf || strongSelf.loaded) return;
                    strongSelf.loaded = YES;
                    strongSelf.serverURL = urlStr;
                    NSURL *url = [NSURL URLWithString:urlStr];
                    if (url) {
                        [strongSelf.webView loadRequest:[NSURLRequest requestWithURL:url]];
                    }
                });
            }
        }
    };

    self.serverTask.terminationHandler = ^(NSTask *task) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.15 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (!strongSelf.loaded) {
                NSString *errCopy = @"";
                @synchronized(strongSelf.stderrLog) {
                    errCopy = [strongSelf.stderrLog copy];
                }
                if (errCopy.length == 0) {
                    errCopy = [NSString stringWithFormat:@"Backend exited with code %d before starting.", task.terminationStatus];
                }
                [strongSelf showStartupError:[NSString stringWithFormat:@"%@ — Startup Error", strongSelf.appTitle]
                                      detail:[NSString stringWithFormat:@"Python: %@\nExit code: %d\n\n%@", pythonPath, task.terminationStatus, errCopy]];
            }
        });
    };

    NSError *err = nil;
    if (![self.serverTask launchAndReturnError:&err]) {
        [self showStartupError:[NSString stringWithFormat:@"%@ — Failed to Start Backend", self.appTitle]
                        detail:[NSString stringWithFormat:@"Could not launch %@:\n%@", pythonPath, err.localizedDescription ?: @"Unknown error"]];
    }
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSDictionary *info = [[NSBundle mainBundle] infoDictionary];
    self.appTitle = info[@"CFBundleDisplayName"] ?: info[@"CFBundleName"] ?: @"App";
    CGFloat w = [info[@"LuminaWindowWidth"] doubleValue] ?: 1400.0;
    CGFloat h = [info[@"LuminaWindowHeight"] doubleValue] ?: 880.0;
    CGFloat minW = [info[@"LuminaMinWidth"] doubleValue] ?: 980.0;
    CGFloat minH = [info[@"LuminaMinHeight"] doubleValue] ?: 640.0;

    [self setupMainMenu];

    NSRect frame = NSMakeRect(0, 0, w, h);
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;

    self.window = [[NSWindow alloc] initWithContentRect:frame
                                              styleMask:style
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    self.window.title = self.appTitle;
    self.window.minSize = NSMakeSize(minW, minH);
    self.window.backgroundColor = [NSColor colorWithRed:0.0 green:0.0 blue:0.0 alpha:1.0];
    self.window.titlebarAppearsTransparent = YES;
    self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    [self.window center];

    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    [cfg.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
    self.webView = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:cfg];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.UIDelegate = self;
    self.webView.navigationDelegate = self;
    self.webView.allowsMagnification = NO;
    [self.webView setValue:@NO forKey:@"drawsBackground"];

    // Minimal Full-Black OLED splash while bundled Python boots (~150ms)
    NSString *splash = [NSString stringWithFormat:
        @"<!doctype html><html><body style='margin:0;height:100vh;background:#000000;color:#F4F4F5;"
         "font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;"
         "justify-content:center;flex-direction:column;gap:10px;'>"
         "<div style='font-size:18px;font-weight:700;letter-spacing:-0.02em;'>%@</div>"
         "<div style='font-size:12px;color:#71717A;'>Starting…</div></body></html>",
        self.appTitle];
    [self.webView loadHTMLString:splash baseURL:nil];

    [self.window.contentView addSubview:self.webView];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];

    [self startPythonServer];
}

// Auto-retry if 127.0.0.1 backend is still warming up on cold launch
- (void)webView:(WKWebView *)webView
didFailProvisionalNavigation:(WKNavigation *)navigation
      withError:(NSError *)error {
    if (self.serverURL.length > 0 && self.serverTask.isRunning && self.loadRetryCount < 16) {
        self.loadRetryCount += 1;
        __weak typeof(self) weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.30 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (!strongSelf || !strongSelf.serverURL.length) return;
            NSURL *url = [NSURL URLWithString:strongSelf.serverURL];
            if (url) {
                [strongSelf.webView loadRequest:[NSURLRequest requestWithURL:url]];
            }
        });
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (self.serverURL.length > 0) {
        self.loadRetryCount = 0;
    }
}

// Open window.open() links in default macOS browser
- (WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)navigationAction
        windowFeatures:(WKWindowFeatures *)windowFeatures {
    NSURL *url = navigationAction.request.URL;
    if (url) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    return nil;
}

- (void)webView:(WKWebView *)webView
runJavaScriptAlertPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(void))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = self.appTitle;
    alert.informativeText = message ?: @"";
    [alert runModal];
    completionHandler();
}

- (void)webView:(WKWebView *)webView
runJavaScriptConfirmPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(BOOL result))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = self.appTitle;
    alert.informativeText = message ?: @"";
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    NSModalResponse resp = [alert runModal];
    completionHandler(resp == NSAlertFirstButtonReturn);
}

- (void)webView:(WKWebView *)webView
runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
defaultText:(NSString *)defaultText
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSString *result))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = self.appTitle;
    alert.informativeText = prompt ?: @"";
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    NSTextField *input = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 320, 24)];
    input.stringValue = defaultText ?: @"";
    alert.accessoryView = input;
    [alert.window setInitialFirstResponder:input];
    NSModalResponse resp = [alert runModal];
    if (resp == NSAlertFirstButtonReturn) {
        completionHandler(input.stringValue);
    } else {
        completionHandler(nil);
    }
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return YES;
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    if (self.serverTask && self.serverTask.isRunning) {
        [self.serverTask terminate];
        [self.serverTask waitUntilExit];
    }
}

@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        AppDelegate *delegate = [[AppDelegate alloc] init];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
