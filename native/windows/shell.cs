// Windows shell of BagBridge and PixelBAG: the same source in both projects (native/windows/shell.cs), the
// counterpart of native/mac/shell.m. A normal window with a WebView2 view; the Python server runs hidden in
// "shell" mode and exits when its standard input closes, so it lives exactly as long as this window.
// Built by scripts/build_windows.ps1 with the C# 5 compiler of .NET Framework 4.8 (part of Windows):
// no newer C# syntax here. /define:PIXELBAG selects PixelBAG, otherwise BagBridge.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class App
{
#if PIXELBAG
    public const string Name = "PixelBAG";
    public const string Port = "8810";
    public const string EnvPrefix = "PXB";
    public const string TokenHeader = "X-PXB-Token";
    public const bool OpensFiles = true;
#else
    public const string Name = "BagBridge";
    public const string Port = "8790";
    public const string EnvPrefix = "BBC";
    public const string TokenHeader = "X-BBC-Token";
    public const bool OpensFiles = false;
#endif
    public static readonly string Root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    // same folder as the Python side (config.py), including its override used by the tests
    public static readonly string DataDir = Environment.GetEnvironmentVariable(EnvPrefix + "_DATA_DIR")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Name);
    static readonly string InstanceId = Name + "_" + ((uint)DataDir.ToLowerInvariant().GetHashCode()).ToString("x8");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SetCurrentProcessExplicitAppUserModelID(string id);
    [DllImport("user32.dll")]
    static extern bool AllowSetForegroundWindow(int pid);

    [STAThread]
    static void Main(string[] args)
    {
        List<string> files = new List<string>();
        foreach (string a in args)
        {
            try { if (File.Exists(a)) files.Add(Path.GetFullPath(a)); }
            catch (Exception) { /* not a path */ }
        }

        // AppMutex of the installer (it asks to close the app before an update)
        using (Mutex installed = new Mutex(false, Name + "_Running"))
        {
            bool first;
            using (Mutex single = new Mutex(true, "Local\\" + InstanceId, out first))
            {
                if (!first)
                {
                    if (!SendToRunning(files))
                        MessageBox.Show(Name + " è già in esecuzione ma non risponde.\r\n" + Name + " is already running but does not respond.",
                            Name, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                SetCurrentProcessExplicitAppUserModelID("EmilianoBarbieri." + Name);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(files));
                GC.KeepAlive(single);
            }
            GC.KeepAlive(installed);
        }
    }

    // ---- one window only: a second launch hands its files to the first one, which comes to the front
    static bool SendToRunning(List<string> files)
    {
        try
        {
            using (NamedPipeClientStream p = new NamedPipeClientStream(".", InstanceId, PipeDirection.Out))
            {
                p.Connect(5000);
                AllowSetForegroundWindow(-1);
                byte[] b = Encoding.UTF8.GetBytes(string.Join("\n", files.ToArray()));
                p.Write(b, 0, b.Length);
            }
            return true;
        }
        catch (Exception) { return false; }
    }

    public static void ListenForOthers(Action<string[]> onFiles)
    {
        Thread t = new Thread(delegate()
        {
            while (true)
            {
                try
                {
                    using (NamedPipeServerStream s = new NamedPipeServerStream(InstanceId, PipeDirection.In, 1))
                    {
                        s.WaitForConnection();
                        using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                            onFiles(r.ReadToEnd().Split(new char[] { '\n' }, StringSplitOptions.RemoveEmptyEntries));
                    }
                }
                catch (Exception) { Thread.Sleep(500); }
            }
        });
        t.IsBackground = true;
        t.Start();
    }
}

class MainForm : Form
{
    readonly WebView2 web = new WebView2();
    readonly Label splash = new Label();
    readonly List<string> pending, waiting = new List<string>();
    readonly StringBuilder errors = new StringBuilder();
    readonly string placementFile = Path.Combine(App.DataDir, "window.txt");
    Process server;
    string baseUrl, token;
    bool pageLoaded, allowQuit, closing;

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);

    public MainForm(List<string> files)
    {
        pending = files;
        Text = App.Name;                       // PixelBAG brings BagBridge to the front by this title
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(28, 28, 30);
        StartPosition = FormStartPosition.Manual;
        MinimumSize = new Size(900, 600);
        RestorePlacement();

        splash.Dock = DockStyle.Fill;
        splash.ForeColor = Color.FromArgb(229, 229, 231);
        splash.Font = new Font("Segoe UI", 13f);
        splash.TextAlign = ContentAlignment.MiddleCenter;
        splash.Text = App.Name + "…";
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = BackColor;
        web.Visible = false;
        Controls.Add(web);
        Controls.Add(splash);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int on = 1;
        DwmSetWindowAttribute(Handle, 20, ref on, 4);          // dark title bar
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        App.ListenForOthers(delegate(string[] files) { Ui(delegate { FromOtherLaunch(files); }); });
        try
        {
            Task view = InitWebView();
            StartServer();                                      // both take a while: side by side
            await view;
            Navigate();
        }
        catch (WebView2RuntimeNotFoundException) { FallBackToBrowser(); }
        catch (Exception ex) { ShowError("Avvio non riuscito / Startup failed", ex.Message); }
    }

    void Ui(MethodInvoker a)
    {
        try { if (IsHandleCreated && !IsDisposed) BeginInvoke(a); }
        catch (InvalidOperationException) { /* closing */ }
    }

    // ------------------------------------------------------------------ web view
    async Task InitWebView()
    {
        CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(App.DataDir, "webview2"));
        await web.EnsureCoreWebView2Async(env);
        CoreWebView2 core = web.CoreWebView2;
        CoreWebView2Settings s = core.Settings;
        bool dev = Environment.GetEnvironmentVariable(App.EnvPrefix + "_DEVTOOLS") != null;
        s.AreDevToolsEnabled = dev;
        s.AreBrowserAcceleratorKeysEnabled = dev;               // Ctrl+R, Ctrl+P, F3… belong to the app
        s.IsZoomControlEnabled = false;
        s.IsPinchZoomEnabled = false;
        s.IsSwipeNavigationEnabled = false;
        s.IsStatusBarEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
#if PIXELBAG
        // the page answers PXB.requestQuit() through the same handler as in the Mac shell; drag/zoom are not needed here
        await core.AddScriptToExecuteOnDocumentCreatedAsync(
            "window.webkit={messageHandlers:{pxbWindow:{postMessage:function(m){if(m==='quit')window.chrome.webview.postMessage(m);}}}};");
        core.WebMessageReceived += delegate(object o, CoreWebView2WebMessageReceivedEventArgs a)
        {
            if (a.TryGetWebMessageAsString() == "quit") { allowQuit = true; Ui(Close); }
        };
#endif
        core.NewWindowRequested += delegate(object o, CoreWebView2NewWindowRequestedEventArgs a)
        {
            a.Handled = true;
            OpenOutside(a.Uri);
        };
        core.NavigationStarting += delegate(object o, CoreWebView2NavigationStartingEventArgs a)
        {
            if (baseUrl != null && a.Uri.StartsWith(baseUrl + "/", StringComparison.OrdinalIgnoreCase)) return;
            a.Cancel = true;
            OpenOutside(a.Uri);
        };
        core.NavigationCompleted += delegate(object o, CoreWebView2NavigationCompletedEventArgs a)
        {
            if (!a.IsSuccess) return;
            pageLoaded = true;
            web.Visible = true;
            splash.Visible = false;
            web.Focus();
        };
        core.ProcessFailed += delegate(object o, CoreWebView2ProcessFailedEventArgs a)
        {
            if (a.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
            {
                pageLoaded = false;
                if (MessageBox.Show(this, "L'interfaccia si è bloccata. Ricaricarla?\r\nThe interface crashed. Reload it?", App.Name,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Error) == DialogResult.Yes) web.Reload();
            }
        };
    }

    static void OpenOutside(string uri)
    {
        Uri u;
        if (!Uri.TryCreate(uri, UriKind.Absolute, out u)) return;
        if (u.Scheme != "http" && u.Scheme != "https" && u.Scheme != "mailto") return;
        try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); }
        catch (Exception) { /* no program for this link */ }
    }

    void Navigate()                                             // once both the view and the server are ready
    {
        if (web.CoreWebView2 == null || baseUrl == null) return;
        web.CoreWebView2.Navigate(baseUrl + "/?t=" + token + "&shell=win");
    }

    // ------------------------------------------------------------------ Python server
    ProcessStartInfo Python(string exe, string mode)
    {
        ProcessStartInfo si = new ProcessStartInfo(Path.Combine(App.Root, "python", exe));
        StringBuilder a = new StringBuilder();
        a.Append("-s \"").Append(Path.Combine(App.Root, "app", "src", "app.py")).Append("\" --mode ").Append(mode)
         .Append(" --port ").Append(App.Port);
        if (App.OpensFiles) foreach (string f in pending) a.Append(" \"").Append(f).Append('"');   // a file path never contains quotes
        si.Arguments = a.ToString();
        si.UseShellExecute = false;
        si.WorkingDirectory = App.Root;
        si.EnvironmentVariables["PYTHONHOME"] = Path.Combine(App.Root, "python");
        si.EnvironmentVariables["PYTHONNOUSERSITE"] = "1";
        si.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"] = "1";
        si.EnvironmentVariables["PYTHONUNBUFFERED"] = "1";
        si.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
        si.EnvironmentVariables.Remove("PYTHONPATH");
        return si;
    }

    void StartServer()
    {
        ProcessStartInfo si = Python("python.exe", "shell");
        si.CreateNoWindow = true;
        si.RedirectStandardInput = si.RedirectStandardOutput = si.RedirectStandardError = true;
        si.StandardOutputEncoding = si.StandardErrorEncoding = Encoding.UTF8;
        server = new Process();
        server.StartInfo = si;
        server.EnableRaisingEvents = true;
        server.OutputDataReceived += delegate(object o, DataReceivedEventArgs a)
        {
            if (a.Data == null || !a.Data.StartsWith("READY_URL=")) return;
            Uri u = new Uri(a.Data.Substring(10).Trim());
            Ui(delegate
            {
                token = u.Query.Substring(3);                   // "?t=<token>"
                baseUrl = u.GetLeftPart(UriPartial.Authority);
                if (waiting.Count > 0) FromOtherLaunch(waiting.ToArray());
                Navigate();
            });
        };
        server.ErrorDataReceived += delegate(object o, DataReceivedEventArgs a)
        {
            if (a.Data == null) return;
            lock (errors)
            {
                errors.AppendLine(a.Data);
                if (errors.Length > 16384) errors.Remove(0, errors.Length - 16384);
            }
        };
        server.Exited += delegate { Ui(ServerExited); };
        server.Start();
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
    }

    void ServerExited()
    {
        if (closing) return;
        string detail;
        lock (errors) detail = errors.ToString();
        if (detail.Length > 1500) detail = detail.Substring(detail.Length - 1500);
        // the page stays on screen: unsaved work can still be looked at
        ShowError("Il motore di " + App.Name + " si è chiuso. Riavvia il programma.\r\nThe engine has stopped. Restart the program.", detail);
        allowQuit = true;
    }

    void ShowError(string title, string detail)
    {
        if (!pageLoaded) splash.Text = title + "\r\n\r\n" + detail + "\r\n\r\n" + Path.Combine(App.DataDir, "logs");
        MessageBox.Show(this, title + "\r\n\r\n" + detail, App.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    // No WebView2 runtime on this PC (rare on Windows 11): the app opens in a browser window, as the old .bat did
    void FallBackToBrowser()
    {
        StopServer();
        Process.Start(Python("pythonw.exe", "browser"));
        allowQuit = true;
        Close();
    }

    // ------------------------------------------------------------------ files from a second launch
    void FromOtherLaunch(string[] files)
    {
        if (WindowState == FormWindowState.Minimized) WindowState = lastState;
        Activate();
        if (!App.OpensFiles || files.Length == 0) return;
        string url = baseUrl, tk = token;
        if (url == null) { waiting.AddRange(files); return; }     // server still starting
        StringBuilder j = new StringBuilder("{\"paths\":[");
        for (int i = 0; i < files.Length; i++)
        {
            if (i > 0) j.Append(',');
            j.Append('"');
            foreach (char c in files[i])
            {
                if (c == '\\' || c == '"') j.Append('\\').Append(c);
                else if (c < 32 || c > 126) j.Append("\\u").Append(((int)c).ToString("x4"));
                else j.Append(c);
            }
            j.Append('"');
        }
        string body = j.Append("]}").ToString();
        ThreadPool.QueueUserWorkItem(delegate
        {
            try
            {
                using (WebClient w = new WebClient())
                {
                    w.Proxy = null;
                    w.Headers[HttpRequestHeader.ContentType] = "application/json";
                    w.Headers[App.TokenHeader] = tk;
                    w.UploadString(url + "/api/open-request", body);
                }
            }
            catch (WebException ex) { Ui(delegate { ShowError("File non aperti / Files not opened", ex.Message); }); }
        });
    }

    // ------------------------------------------------------------------ closing
    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
#if PIXELBAG
        // unsaved documents: the page asks (Save / Don't Save / Cancel), then answers "quit"
        if (!allowQuit && pageLoaded)     // whoever asks: WinForms reports any outside WM_CLOSE as "task manager"
        {
            e.Cancel = true;
            string r = null;
            try { r = await web.CoreWebView2.ExecuteScriptAsync("(window.PXB&&PXB.requestQuit)?(PXB.requestQuit(),'asked'):'none'"); }
            catch (Exception) { /* page gone */ }
            if (r != "\"asked\"") { allowQuit = true; Ui(Close); }
            return;
        }
#else
        await Task.FromResult(0);
#endif
        if (closing) return;
        closing = true;
        SavePlacement();
        Hide();
        StopServer();
    }

    void StopServer()
    {
        closing = true;
        if (server == null) return;
        try
        {
            server.StandardInput.Close();                       // the server exits by itself
            if (!server.WaitForExit(4000)) server.Kill();
        }
        catch (Exception) { /* already gone */ }
    }

    // ------------------------------------------------------------------ window position
    FormWindowState lastState = FormWindowState.Normal;

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (WindowState != FormWindowState.Minimized) lastState = WindowState;
    }

    void RestorePlacement()
    {
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        float k = 1f;
        using (Graphics g = CreateGraphics()) k = g.DpiX / 96f;
        int w = Math.Min((int)(1440 * k), area.Width), h = Math.Min((int)(900 * k), area.Height);
        Rectangle r = new Rectangle(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h);
        try
        {
            string[] v = File.ReadAllText(placementFile).Split(',');
            Rectangle saved = new Rectangle(int.Parse(v[0]), int.Parse(v[1]), int.Parse(v[2]), int.Parse(v[3]));
            foreach (Screen s in Screen.AllScreens)             // only if the title bar is still on a screen
            {
                if (s.WorkingArea.IntersectsWith(new Rectangle(saved.X + 50, saved.Y + 5, Math.Max(1, saved.Width - 100), 20)))
                {
                    r = saved;
                    if (v[4] == "1") WindowState = FormWindowState.Maximized;
                    break;
                }
            }
        }
        catch (Exception) { /* first start */ }
        Bounds = r;
    }

    void SavePlacement()
    {
        Rectangle b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try
        {
            Directory.CreateDirectory(App.DataDir);
            File.WriteAllText(placementFile, b.X + "," + b.Y + "," + b.Width + "," + b.Height + "," + (lastState == FormWindowState.Maximized ? "1" : "0"));
        }
        catch (Exception) { /* not important */ }
    }
}
