#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface AppDelegate : NSObject <NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate>
@property (strong, nonatomic) NSWindow *window;
@property (strong, nonatomic) WKWebView *webView;
@property (strong, nonatomic) NSTask *serverTask;
@property (strong, nonatomic) NSPipe *stdoutPipe;
@property (copy, nonatomic) NSString *appTitle;
@property (copy, nonatomic) NSString *serverURL;
@property (assign, nonatomic) BOOL loaded;
@end

@implementation AppDelegate

- (NSString *)findPythonBinary {
    NSArray<NSString *> *candidates = @[
        @"/opt/homebrew/bin/python3",
        @"/usr/local/bin/python3",
        @"/usr/bin/python3"
    ];
    NSFileManager *fm = [NSFileManager defaultManager];
    for (NSString *path in candidates) {
        if ([fm isExecutableFileAtPath:path]) {
            return path;
        }
    }
    return @"/usr/bin/python3";
}

- (void)setupMainMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    // App Menu
    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:appMenuItem];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:self.appTitle];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Informazioni su %@", self.appTitle]
                       action:@selector(orderFrontStandardAboutPanel:)
                keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Nascondi %@", self.appTitle]
                       action:@selector(hide:)
                keyEquivalent:@"h"];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Esci da %@", self.appTitle]
                       action:@selector(terminate:)
                keyEquivalent:@"q"];
    [appMenuItem setSubmenu:appMenu];

    // Modifica Menu (indispensabile per Copia/Incolla/Seleziona tutto in WKWebView!)
    NSMenuItem *editMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:editMenuItem];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Modifica"];
    [editMenu addItemWithTitle:@"Annulla" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redoItem = [editMenu addItemWithTitle:@"Ripeti" action:@selector(redo:) keyEquivalent:@"Z"];
    redoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Taglia" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copia" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Incolla" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Seleziona tutto" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];

    // Vista Menu
    NSMenuItem *viewMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:viewMenuItem];
    NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"Vista"];
    [viewMenu addItemWithTitle:@"Ricarica" action:@selector(reloadWebView:) keyEquivalent:@"r"];
    [viewMenuItem setSubmenu:viewMenu];

    // Fotocamera Menu (Scatto remoto Cmd+K e Live View Cmd+L ovunque nell'app!)
    NSMenuItem *camMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:camMenuItem];
    NSMenu *camMenu = [[NSMenu alloc] initWithTitle:@"Fotocamera"];
    [camMenu addItemWithTitle:@"Scatta foto" action:@selector(triggerRemoteCapture:) keyEquivalent:@"k"];
    [camMenu addItemWithTitle:@"Avvia / Interrompi Live View" action:@selector(toggleRemoteLiveView:) keyEquivalent:@"l"];
    [camMenuItem setSubmenu:camMenu];

    // Finestra Menu
    NSMenuItem *winMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:winMenuItem];
    NSMenu *winMenu = [[NSMenu alloc] initWithTitle:@"Finestra"];
    [winMenu addItemWithTitle:@"Contrai" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"Ridimensiona" action:@selector(performZoom:) keyEquivalent:@""];
    [winMenu addItem:[NSMenuItem separatorItem]];
    [winMenu addItemWithTitle:@"Chiudi finestra" action:@selector(performClose:) keyEquivalent:@"w"];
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

- (void)startPythonServer {
    NSString *resPath = [[NSBundle mainBundle] resourcePath];
    NSString *scriptPath = [resPath stringByAppendingPathComponent:@"app/app.py"];
    NSString *pythonPath = [self findPythonBinary];

    self.serverTask = [[NSTask alloc] init];
    self.serverTask.executableURL = [NSURL fileURLWithPath:pythonPath];
    self.serverTask.arguments = @[scriptPath, @"--no-open", @"--port", @"0"];

    NSMutableDictionary *env = [NSMutableDictionary dictionaryWithDictionary:[[NSProcessInfo processInfo] environment]];
    env[@"APP_BUNDLE_MODE"] = @"1";
    env[@"PYTHONUNBUFFERED"] = @"1";
    self.serverTask.environment = env;

    self.stdoutPipe = [NSPipe pipe];
    self.serverTask.standardOutput = self.stdoutPipe;
    self.serverTask.standardError = [NSPipe pipe];

    NSFileHandle *readHandle = [self.stdoutPipe fileHandleForReading];
    __weak typeof(self) weakSelf = self;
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

    NSError *err = nil;
    if (![self.serverTask launchAndReturnError:&err]) {
        NSString *msg = [NSString stringWithFormat:@"Impossibile avviare il motore Python interno:\n%@", err.localizedDescription];
        NSAlert *alert = [[NSAlert alloc] init];
        alert.messageText = self.appTitle;
        alert.informativeText = msg;
        [alert runModal];
        [NSApp terminate:nil];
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
    [self.webView setValue:@NO forKey:@"drawsBackground"];

    // Splash minimale immediata mentre Python avvia (~150ms)
    NSString *splash = [NSString stringWithFormat:
        @"<!doctype html><html><body style='margin:0;height:100vh;background:#141416;color:#E4E4E7;"
         "font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;"
         "flex-direction:column;gap:10px;'><div style='font-size:17px;font-weight:600;'>%@</div>"
         "<div style='font-size:12px;color:#8E8E93;'>Avvio in corso…</div></body></html>",
        self.appTitle];
    [self.webView loadHTMLString:splash baseURL:nil];

    [self.window.contentView addSubview:self.webView];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];

    [self startPythonServer];
}

// Apri window.open() (es. "Anteprima" nel Web Designer) nel browser reale del Mac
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
    [alert addButtonWithTitle:@"Annulla"];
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
    [alert addButtonWithTitle:@"Annulla"];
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
