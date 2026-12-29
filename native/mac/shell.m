#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// Window dragging from the toolbar (2026-12-29): the web view covers the title bar (full-size content view),
// so the page tells the shell "drag" on a mouse-down in an empty part of its toolbar and the shell moves the
// window with the mouse-down event kept here; "zoom" is the double click (system setting: zoom or minimize).
@interface BBCWebView : WKWebView
@property (strong, nonatomic) NSEvent *lastMouseDown;
@end

@implementation BBCWebView
- (void)mouseDown:(NSEvent *)event {
    self.lastMouseDown = event;
    [super mouseDown:event];
}
@end

@interface AppDelegate : NSObject <NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler>
@property (strong, nonatomic) NSWindow *window;
@property (strong, nonatomic) BBCWebView *webView;
@property (strong, nonatomic) NSTask *serverTask;
@property (strong, nonatomic) NSPipe *stdoutPipe;
@property (strong, nonatomic) NSPipe *stderrPipe;
@property (strong, nonatomic) NSPipe *stdinPipe;
@property (strong, nonatomic) NSMutableString *stderrBuf;
@property (strong, nonatomic) NSMutableString *stdoutBuf;
@property (copy, nonatomic) NSString *appTitle;
@property (copy, nonatomic) NSString *serverURL;
@property (assign, nonatomic) BOOL loaded;
@property (assign, nonatomic) BOOL usingBundledPython;
@property (assign, nonatomic) NSInteger loadRetryCount;
@property (assign, nonatomic) BOOL quitting;
@end

@implementation AppDelegate

- (BOOL)isWorkingPythonBinary:(NSString *)path {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (!path.length || ![fm isExecutableFileAtPath:path]) {
        return NO;
    }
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
    s = [s stringByReplacingOccurrencesOfString:@"\"" withString:@"&quot;"];
    return s;
}

- (void)showStartupError:(NSString *)title detail:(NSString *)detail {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSString *html = [NSString stringWithFormat:
            @"<!doctype html><html><body style='margin:0;min-height:100vh;background:#1c1c1e;color:#e5e5e7;"
             "font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;"
             "justify-content:center;padding:32px;box-sizing:border-box;'>"
             "<div style='max-width:620px;width:100%%;background:#0C0C0F;border:1px solid rgba(255,255,255,0.12);"
             "border-radius:12px;padding:24px;'>"
             "<div style='font-size:17px;font-weight:700;margin-bottom:8px;color:#ff453a;'>%@</div>"
             "<pre style='margin:12px 0 0;padding:12px;background:#050507;border:1px solid rgba(255,255,255,0.08);"
             "border-radius:8px;font-size:11.5px;line-height:1.5;color:#D4D4D8;white-space:pre-wrap;"
             "word-break:break-word;max-height:300px;overflow:auto;'>%@</pre>"
             "<div style='margin-top:12px;font-size:11px;color:#8e8e93;'>Log: ~/Library/Application Support/BagBridge/logs/bbc.log</div>"
             "</div></body></html>",
            [self escapeHTML:title],
            [self escapeHTML:detail]];
        [self.webView loadHTMLString:html baseURL:nil];
    });
}

- (void)setupMainMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:appMenuItem];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:self.appTitle];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"About %@", self.appTitle]
                       action:@selector(orderFrontStandardAboutPanel:)
                keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"Settings…" action:@selector(openSettings:) keyEquivalent:@","];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Hide %@", self.appTitle]
                       action:@selector(hide:)
                keyEquivalent:@"h"];
    NSMenuItem *hideOthers = [appMenu addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    hideOthers.keyEquivalentModifierMask = NSEventModifierFlagOption | NSEventModifierFlagCommand;
    [appMenu addItemWithTitle:@"Show All" action:@selector(showAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Quit %@", self.appTitle]
                       action:@selector(terminate:)
                keyEquivalent:@"q"];
    [appMenuItem setSubmenu:appMenu];

    NSMenuItem *editMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:editMenuItem];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(performUndo:) keyEquivalent:@"z"];
    NSMenuItem *redoItem = [editMenu addItemWithTitle:@"Redo" action:@selector(performRedo:) keyEquivalent:@"Z"];
    redoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];

    NSMenuItem *viewMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:viewMenuItem];
    NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"View"];
    [viewMenu addItemWithTitle:@"Reload" action:@selector(reloadWebView:) keyEquivalent:@"r"];
    NSMenuItem *fsItem = [viewMenu addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"];
    fsItem.keyEquivalentModifierMask = NSEventModifierFlagControl | NSEventModifierFlagCommand;
    [viewMenuItem setSubmenu:viewMenu];

    NSMenuItem *camMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:camMenuItem];
    NSMenu *camMenu = [[NSMenu alloc] initWithTitle:@"Camera"];
    [camMenu addItemWithTitle:@"Capture" action:@selector(triggerCapture:) keyEquivalent:@"k"];
    [camMenu addItemWithTitle:@"Live View" action:@selector(toggleLiveView:) keyEquivalent:@"l"];
    [camMenuItem setSubmenu:camMenu];

    NSMenuItem *winMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:winMenuItem];
    NSMenu *winMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    [winMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [winMenu addItem:[NSMenuItem separatorItem]];
    [winMenu addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    [winMenuItem setSubmenu:winMenu];

    [NSApp setMainMenu:mainMenu];
}

- (void)openSettings:(id)sender {
    [self.webView evaluateJavaScript:@"window.BBC && BBC.openSettings && BBC.openSettings();" completionHandler:nil];
}

- (void)performUndo:(id)sender {
    [self.webView evaluateJavaScript:@"(function(){var ae=document.activeElement, t=(ae&&ae.tagName||'').toLowerCase(), tp=(ae&&ae.type||'').toLowerCase();var isTxt=(t==='textarea'||(ae&&ae.isContentEditable)||(t==='input'&&['text','search','number','password','email','url','tel'].indexOf(tp)>=0));if(isTxt){document.execCommand('undo');return;}if(window.BBC&&BBC.undo){window.BBC.undo();}})();"
    completionHandler:nil];
}

- (void)performRedo:(id)sender {
    [self.webView evaluateJavaScript:@"(function(){var ae=document.activeElement, t=(ae&&ae.tagName||'').toLowerCase(), tp=(ae&&ae.type||'').toLowerCase();var isTxt=(t==='textarea'||(ae&&ae.isContentEditable)||(t==='input'&&['text','search','number','password','email','url','tel'].indexOf(tp)>=0));if(isTxt){document.execCommand('redo');return;}if(window.BBC&&BBC.redo){window.BBC.redo();}})();"
    completionHandler:nil];
}

- (void)reloadWebView:(id)sender {
    if (self.serverURL.length > 0) {
        [self.webView reload];
    }
}

- (void)triggerCapture:(id)sender {
    [self.webView evaluateJavaScript:@"window.BBC && BBC.tether && BBC.tether.capture && BBC.tether.capture();" completionHandler:nil];
}

- (void)toggleLiveView:(id)sender {
    [self.webView evaluateJavaScript:@"window.BBC && BBC.tether && BBC.tether.toggleLiveView && BBC.tether.toggleLiveView();" completionHandler:nil];
}

- (void)startPythonServer {
    NSString *resPath = [[NSBundle mainBundle] resourcePath];
    NSString *scriptPath = [resPath stringByAppendingPathComponent:@"app/src/app.py"];
    NSString *pythonPath = [self findPythonBinary];

    if (!pythonPath) {
        [self showStartupError:[NSString stringWithFormat:@"%@ — Python Runtime Not Found", self.appTitle]
                        detail:@"No working Python 3 runtime was found on this Mac.\n\n"
                               "Please download the latest self-contained BagBridge DMG (which bundles Python 3.11), "
                               "or install Python 3 from python.org / Xcode Command Line Tools (xcode-select --install)."];
        return;
    }

    self.stderrBuf = [NSMutableString string];
    self.stdoutBuf = [NSMutableString string];
    self.serverTask = [[NSTask alloc] init];
    self.serverTask.executableURL = [NSURL fileURLWithPath:pythonPath];

    NSMutableDictionary *env = [NSMutableDictionary dictionaryWithDictionary:[[NSProcessInfo processInfo] environment]];
    env[@"PYTHONUNBUFFERED"] = @"1";
    env[@"PYTHONDONTWRITEBYTECODE"] = @"1";

    if (self.usingBundledPython) {
        NSString *pyHome = [resPath stringByAppendingPathComponent:@"python"];
        env[@"PYTHONHOME"] = pyHome;
        env[@"PYTHONNOUSERSITE"] = @"1";
        [env removeObjectForKey:@"PYTHONPATH"];
        self.serverTask.arguments = @[@"-s", scriptPath, @"--mode", @"shell", @"--port", @"8790"];
    } else {
        self.serverTask.arguments = @[scriptPath, @"--mode", @"shell", @"--port", @"8790"];
    }
    self.serverTask.environment = env;

    self.stdoutPipe = [NSPipe pipe];
    self.stderrPipe = [NSPipe pipe];
    self.stdinPipe = [NSPipe pipe];
    self.serverTask.standardOutput = self.stdoutPipe;
    self.serverTask.standardError = self.stderrPipe;
    self.serverTask.standardInput = self.stdinPipe;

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
                @synchronized(strongSelf) {
                    [strongSelf.stderrBuf appendString:chunk];
                    if (strongSelf.stderrBuf.length > 16384) {
                        [strongSelf.stderrBuf deleteCharactersInRange:NSMakeRange(0, strongSelf.stderrBuf.length - 16384)];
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
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        @synchronized(strongSelf) {
            [strongSelf.stdoutBuf appendString:chunk];
            NSUInteger loc = 0;
            while (loc < strongSelf.stdoutBuf.length) {
                NSRange nlRange = [strongSelf.stdoutBuf rangeOfString:@"\n" options:0 range:NSMakeRange(loc, strongSelf.stdoutBuf.length - loc)];
                if (nlRange.location == NSNotFound) break;
                NSString *line = [strongSelf.stdoutBuf substringWithRange:NSMakeRange(loc, nlRange.location - loc)];
                loc = nlRange.location + 1;
                if ([line hasPrefix:@"READY_URL="]) {
                    NSString *urlStr = [line substringFromIndex:10];
                    urlStr = [urlStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if (urlStr.length > 0 && !strongSelf.serverURL.length) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                            __strong typeof(weakSelf) strongSelf2 = weakSelf;
                            if (!strongSelf2 || strongSelf2.loaded) return;
                            strongSelf2.loaded = YES;
                            strongSelf2.serverURL = [NSString stringWithFormat:@"%@&shell=mac", urlStr];
                            NSURL *url = [NSURL URLWithString:strongSelf2.serverURL];
                            if (url) {
                                [strongSelf2.webView loadRequest:[NSURLRequest requestWithURL:url]];
                            }
                        });
                    }
                }
            }
            if (loc > 0) {
                [strongSelf.stdoutBuf deleteCharactersInRange:NSMakeRange(0, loc)];
            }
        }
    };

    self.serverTask.terminationHandler = ^(NSTask *task) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (strongSelf.quitting) return;
            if (!strongSelf.loaded) {
                NSString *errCopy = @"";
                @synchronized(strongSelf) {
                    errCopy = [strongSelf.stderrBuf copy];
                }
                if (errCopy.length == 0) {
                    errCopy = [NSString stringWithFormat:@"Backend exited with code %d before starting.", task.terminationStatus];
                }
                [strongSelf showStartupError:[NSString stringWithFormat:@"%@ — Startup Error", strongSelf.appTitle]
                                      detail:[NSString stringWithFormat:@"Python: %@\nExit code: %d\n\n%@", pythonPath, task.terminationStatus, errCopy]];
            } else {
                NSString *errCopy = @"";
                @synchronized(strongSelf) {
                    errCopy = [strongSelf.stderrBuf copy];
                }
                if (errCopy.length == 0) {
                    errCopy = [NSString stringWithFormat:@"Server process exited unexpectedly (code %d).", task.terminationStatus];
                }
                [strongSelf showStartupError:[NSString stringWithFormat:@"%@ — Server Crashed", strongSelf.appTitle]
                                      detail:[NSString stringWithFormat:@"Python: %@\nExit code: %d\n\n%@", pythonPath, task.terminationStatus, errCopy]];
            }
        });
    };

    NSError *err = nil;
    if (![self.serverTask launchAndReturnError:&err]) {
        [self showStartupError:[NSString stringWithFormat:@"%@ — Failed to Start Backend", self.appTitle]
                        detail:[NSString stringWithFormat:@"Could not launch %@:\n%@", pythonPath, err.localizedDescription ?: @"Unknown error"]];
        return;
    }

    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(40.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf.loaded) return;
        NSString *errCopy = @"";
        @synchronized(strongSelf) {
            errCopy = [strongSelf.stderrBuf copy];
        }
        if (errCopy.length == 0) {
            errCopy = @"Backend did not output READY_URL within 40 seconds.";
        }
        [strongSelf showStartupError:[NSString stringWithFormat:@"%@ — Startup Timeout", strongSelf.appTitle]
                              detail:[NSString stringWithFormat:@"Python: %@\n\n%@", pythonPath, errCopy]];
    });
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSDictionary *info = [[NSBundle mainBundle] infoDictionary];
    self.appTitle = info[@"CFBundleDisplayName"] ?: info[@"CFBundleName"] ?: @"App";
    CGFloat w = 1440.0;
    CGFloat h = 900.0;

    [self setupMainMenu];

    NSRect frame = NSMakeRect(0, 0, w, h);
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView;

    self.window = [[NSWindow alloc] initWithContentRect:frame
                                              styleMask:style
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    self.window.title = self.appTitle;
    self.window.minSize = NSMakeSize(1100.0, 700.0);
    self.window.backgroundColor = [NSColor colorWithSRGBRed:0.11 green:0.11 blue:0.12 alpha:1.0];
    self.window.titlebarAppearsTransparent = YES;
    self.window.titleVisibility = NSWindowTitleHidden;
    self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    [self.window setCollectionBehavior:NSWindowCollectionBehaviorFullScreenPrimary];
    [self.window setFrameAutosaveName:@"BBCMainWindow"];
    if (![self.window setFrameUsingName:@"BBCMainWindow"]) {
        [self.window center];
    }

    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    NSString *devtools = [[NSProcessInfo processInfo] environment][@"BBC_DEVTOOLS"];
    [cfg.preferences setValue:@(devtools != nil) forKey:@"developerExtrasEnabled"];
    [cfg.userContentController addScriptMessageHandler:self name:@"bbcWindow"];
    self.webView = [[BBCWebView alloc] initWithFrame:self.window.contentView.bounds configuration:cfg];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.UIDelegate = self;
    self.webView.navigationDelegate = self;
    self.webView.allowsMagnification = NO;
    [self.webView setValue:@NO forKey:@"drawsBackground"];

    NSString *splash = [NSString stringWithFormat:
        @"<!doctype html><html><head><style>@keyframes spin{0%%{width:10px}100%%{width:120px}}.bar{height:4px;background:#0a84ff;border-radius:2px;animation:spin 1.5s ease-in-out infinite;}</style></head>"
         "<body style='margin:0;height:100vh;background:#1c1c1e;color:#e5e5e7;"
         "font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;"
         "justify-content:center;flex-direction:column;gap:10px;'>"
         "<div style='font-size:18px;font-weight:600;letter-spacing:-0.02em;'>%@</div>"
         "<div class='bar'></div>"
         "<div style='font-size:12px;color:#8e8e93;'>Starting…</div></body></html>",
        self.appTitle];
    [self.webView loadHTMLString:splash baseURL:nil];

    [self.window.contentView addSubview:self.webView];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];

    [self startPythonServer];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![message.name isEqualToString:@"bbcWindow"] || ![message.body isKindOfClass:[NSString class]]) return;
    NSString *cmd = (NSString *)message.body;
    if ([cmd isEqualToString:@"drag"]) {
        NSEvent *down = self.webView.lastMouseDown;
        if (down && ([NSEvent pressedMouseButtons] & 1)) [self.window performWindowDragWithEvent:down];
    } else if ([cmd isEqualToString:@"zoom"]) {
        NSString *action = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleActionOnDoubleClick"];
        if ([action isEqualToString:@"Minimize"]) [self.window performMiniaturize:nil];
        else if (![action isEqualToString:@"None"]) [self.window performZoom:nil];
    }
}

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
decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = navigationAction.request.URL;
    if (!url) {
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) {
        NSString *host = url.host.lowercaseString;
        if ([host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"]) {
            decisionHandler(WKNavigationActionPolicyAllow);
            return;
        }
        [[NSWorkspace sharedWorkspace] openURL:url];
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    if ([scheme isEqualToString:@"about"] || [scheme isEqualToString:@"data"]) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    [[NSWorkspace sharedWorkspace] openURL:url];
    decisionHandler(WKNavigationActionPolicyCancel);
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
    self.quitting = YES;
    if (self.serverTask && self.serverTask.isRunning) {
        // Closing stdin tells the server to exit by itself (SPEC 7); terminate is the fallback.
        [[self.stdinPipe fileHandleForWriting] closeFile];
        [self.serverTask terminate];
        NSTimeInterval elapsed = 0.0;
        while (self.serverTask.isRunning && elapsed < 2.0) {
            [NSThread sleepForTimeInterval:0.05];
            elapsed += 0.05;
        }
        if (self.serverTask.isRunning) {
            kill(self.serverTask.processIdentifier, SIGKILL);
        }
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
