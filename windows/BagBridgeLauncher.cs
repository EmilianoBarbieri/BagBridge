// BagBridgeLauncher.cs — Native Windows 11 GUI Launcher for BagBridge (Standalone & MSIX)
// Launches the bundled isolated CPython 3.11 runtime (.\python\python.exe -s -I) with ZERO
// dependency on system Python, WindowsApps stubs, or Python 3.15+.
// Compiles cleanly with built-in .NET Framework 4.x csc.exe:
//   csc /nologo /target:winexe /optimize+ /win32icon:BagBridge.ico /r:System.Windows.Forms.dll /out:BagBridge.exe BagBridgeLauncher.cs

using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

static class BagBridgeLauncher {
    [STAThread]
    static int Main(string[] args) {
        string exeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? Environment.CurrentDirectory;
        string pyDir = Path.Combine(exeDir, "python");
        string pyExe = Path.Combine(pyDir, "python.exe");
        string appScript = Path.Combine(exeDir, "app", "app.py");

        if (!File.Exists(pyExe)) {
            MessageBox.Show(
                "Bundled Python runtime not found:\n" + pyExe + "\n\nPlease reinstall or extract the complete BagBridge folder.",
                "BagBridge — Startup Error",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
        }
        if (!File.Exists(appScript)) {
            MessageBox.Show(
                "Application entrypoint not found:\n" + appScript,
                "BagBridge — Startup Error",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
        }

        var argBuilder = new StringBuilder();
        // -s -I: isolated mode (ignores user site-packages, PYTHONPATH, and broken system Python installs)
        argBuilder.Append("-s -I ");
        argBuilder.Append(QuoteArg(appScript));
        for (int i = 0; i < args.Length; i++) {
            argBuilder.Append(' ').Append(QuoteArg(args[i]));
        }

        var psi = new ProcessStartInfo {
            FileName = pyExe,
            Arguments = argBuilder.ToString(),
            WorkingDirectory = Path.Combine(exeDir, "app"),
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };

        // Isolated environment pointing strictly to the bundled CPython 3.11 + writable %LOCALAPPDATA%\BagBridge
        psi.EnvironmentVariables["PYTHONHOME"] = pyDir;
        psi.EnvironmentVariables["PYTHONNOUSERSITE"] = "1";
        psi.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"] = "1";
        psi.EnvironmentVariables["PYTHONUTF8"] = "1";
        psi.EnvironmentVariables["PYTHONUNBUFFERED"] = "1";
        psi.EnvironmentVariables["APP_BUNDLE_MODE"] = "1";
        psi.EnvironmentVariables["BAGBRIDGE_APP_DIR"] = Path.Combine(exeDir, "app");

        string existingPath = Environment.GetEnvironmentVariable("PATH") ?? "";
        string pyDlls = Path.Combine(pyDir, "DLLs");
        string pyScripts = Path.Combine(pyDir, "Scripts");
        string ortCapi = Path.Combine(pyDir, "Lib", "site-packages", "onnxruntime", "capi");
        psi.EnvironmentVariables["PATH"] = pyDir + ";" + pyDlls + ";" + pyScripts + ";" + ortCapi + ";" + existingPath;

        var stderrBuf = new StringBuilder();
        var stdoutBuf = new StringBuilder();
        try {
            using (var proc = new Process { StartInfo = psi }) {
                proc.OutputDataReceived += (s, ev) => {
                    if (ev.Data != null && stdoutBuf.Length < 16384) stdoutBuf.AppendLine(ev.Data);
                };
                proc.ErrorDataReceived += (s, ev) => {
                    if (ev.Data != null && stderrBuf.Length < 32768) stderrBuf.AppendLine(ev.Data);
                };
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                proc.WaitForExit();

                if (proc.ExitCode != 0) {
                    string errText = stderrBuf.ToString().Trim();
                    string outText = stdoutBuf.ToString().Trim();
                    WriteErrorLog(proc.ExitCode, outText, errText);
                    string preview = errText.Length > 0 ? errText : outText;
                    if (preview.Length > 1200) preview = preview.Substring(preview.Length - 1200);
                    MessageBox.Show(
                        "BagBridge exited unexpectedly (code " + proc.ExitCode + ").\n\n"
                        + (preview.Length > 0 ? preview : "No diagnostic output captured.")
                        + "\n\nFull log saved to:\n" + GetLogPath(),
                        "BagBridge — Runtime Error",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                return proc.ExitCode;
            }
        } catch (Exception ex) {
            WriteErrorLog(-1, "", ex.ToString());
            MessageBox.Show(
                "Unable to start BagBridge:\n" + ex.Message,
                "BagBridge — Startup Error",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 2;
        }
    }

    static string QuoteArg(string a) {
        if (string.IsNullOrEmpty(a)) return "\"\"";
        if (a.IndexOfAny(new[] { ' ', '\t', '"', '\n' }) < 0) return a;
        return "\"" + a.Replace("\"", "\\\"") + "\"";
    }

    static string GetLogPath() {
        string dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "BagBridge"
        );
        try { Directory.CreateDirectory(dir); } catch { }
        return Path.Combine(dir, "launch_error.log");
    }

    static void WriteErrorLog(int exitCode, string stdoutText, string stderrText) {
        try {
            string body = "=== BagBridge Launch Error (" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + ") ===\r\n"
                + "ExitCode: " + exitCode + "\r\n"
                + "--- STDOUT ---\r\n" + stdoutText + "\r\n"
                + "--- STDERR ---\r\n" + stderrText + "\r\n";
            File.WriteAllText(GetLogPath(), body, Encoding.UTF8);
        } catch { }
    }
}
