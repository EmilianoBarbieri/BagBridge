// BagLabelHelper.cs — Helper nativo ultra-veloce (~15ms) per il menu contestuale classico di Esplora Risorse Windows 11/10.
// Sincronizza in tempo reale etichette colore su:
//   - Cartelle: .bagbridge_folder.json + SHGetSetFolderCustomSettings (refresh LIVE icona colorata in Esplora Risorse!)
//   - Collegamenti (.lnk): cambia subito l'icona del collegamento (salvando l'originale per ripristino) + etichetta il bersaglio!
//   - File: embedding lossless Adobe XMP in JPG/PNG oppure sidecar .xmp standard Bridge, sincronizzato con BagBridge & macOS Finder.
// Compilazione con csc.exe integrato in Windows:
//   csc /nologo /target:winexe /optimize+ /out:BagLabelHelper.exe BagLabelHelper.cs

using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

static class Program {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern void SHChangeNotify(int wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHGetSetFolderCustomSettings(ref SHFOLDERCUSTOMSETTINGS pfcs, string pszPath, uint dwReadWrite);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFOLDERCUSTOMSETTINGS {
        public uint dwSize;
        public uint dwMask;
        public IntPtr pvid;
        public string pszWebViewTemplate;
        public uint cchWebViewTemplate;
        public string pszWebViewTemplateVersion;
        public string pszInfoTip;
        public uint cchInfoTip;
        public IntPtr pclsid;
        public uint dwFlags;
        public string pszIconFile;
        public uint cchIconFile;
        public int iIconIndex;
        public string pszLogo;
        public uint cchLogo;
    }

    const uint FCSM_INFOTIP = 0x00000004;
    const uint FCSM_ICONFILE = 0x00000010;
    const uint FCS_FORCEWRITE = 0x00000002;

    const int SHCNE_UPDATEDIR = 0x00001000;
    const int SHCNE_UPDATEITEM = 0x00002000;
    const int SHCNE_ATTRIBUTES = 0x00000800;
    const uint SHCNF_PATHW = 0x0005;
    const uint SHCNF_FLUSH = 0x1000;

    static readonly Dictionary<string, string> ItalianNames = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { "Red", "Rosso" }, { "Orange", "Arancione" }, { "Yellow", "Giallo" },
        { "Green", "Verde" }, { "Blue", "Blu" }, { "Purple", "Viola" }, { "Gray", "Grigio" }
    };

    static string LocalDataDir() {
        string d = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BagBridge");
        if (!Directory.Exists(d)) Directory.CreateDirectory(d);
        return d;
    }

    static void AppendLog(string msg) {
        try {
            string logFile = Path.Combine(LocalDataDir(), "explorer_helper.log");
            if (File.Exists(logFile) && new FileInfo(logFile).Length > 65536) {
                File.WriteAllText(logFile, "", Encoding.UTF8);
            }
            File.AppendAllText(logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " | " + msg + "\r\n", Encoding.UTF8);
        } catch { }
    }

    static string CleanTargetPath(string raw) {
        if (string.IsNullOrEmpty(raw)) return "";
        string t = raw.Trim().Trim('"');
        // Gestisce il caso "O:\" in cui Windows CommandLineToArgvW può lasciare virgolette residue
        if (t.EndsWith("\"")) t = t.TrimEnd('"');
        if (t.Length == 2 && t[1] == ':') t += "\\";
        return t;
    }

    [STAThread]
    static int Main(string[] args) {
        string label = "";
        string target = "";
        try {
            for (int i = 0; i < args.Length; i++) {
                if (args[i] == "--clear") {
                    label = "";
                } else if (args[i] == "--label" && i + 1 < args.Length) {
                    label = (args[++i] ?? "").Trim().Trim('"');
                    if (string.Equals(label, "none", StringComparison.OrdinalIgnoreCase) || string.Equals(label, "clear", StringComparison.OrdinalIgnoreCase)) {
                        label = "";
                    }
                } else if (!args[i].StartsWith("--")) {
                    target = CleanTargetPath(args[i]);
                }
            }
            if (string.IsNullOrEmpty(target)) {
                AppendLog("ERR empty target");
                return 1;
            }

            // 1. Collegamenti Windows (.lnk): colora sia l'icona del collegamento sia il bersaglio reale!
            if (File.Exists(target) && string.Equals(Path.GetExtension(target), ".lnk", StringComparison.OrdinalIgnoreCase)) {
                ApplyShortcutLabel(target, label);
                AppendLog("OK LNK label='" + label + "' target='" + target + "'");
                return 0;
            }

            if (Directory.Exists(target)) {
                ApplyFolderLabel(target, label);
                AppendLog("OK DIR label='" + label + "' target='" + target + "'");
                return 0;
            }
            if (File.Exists(target)) {
                ApplyFileLabel(target, label);
                AppendLog("OK FILE label='" + label + "' target='" + target + "'");
                return 0;
            }
            AppendLog("MISS not found: '" + target + "'");
            return 1;
        } catch (Exception ex) {
            AppendLog("EXC label='" + label + "' target='" + target + "' err=" + ex.Message);
            return 2;
        }
    }

    static void NotifyShell(string path) {
        try {
            SHChangeNotify(SHCNE_UPDATEITEM | SHCNE_ATTRIBUTES, SHCNF_PATHW | SHCNF_FLUSH, path, IntPtr.Zero);
            string parent = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(parent)) {
                SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW | SHCNF_FLUSH, parent, IntPtr.Zero);
            }
        } catch { }
    }

    // ==================== GESTIONE COLLEGAMENTI (.lnk) ====================
    static string LnkOrigStorePath() {
        return Path.Combine(LocalDataDir(), "lnk_orig_icons.txt");
    }

    static Dictionary<string, string> LoadLnkOrigMap() {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string fp = LnkOrigStorePath();
        if (!File.Exists(fp)) return map;
        try {
            foreach (string line in File.ReadAllLines(fp, Encoding.UTF8)) {
                int sep = line.IndexOf('|');
                if (sep > 0) {
                    map[line.Substring(0, sep)] = line.Substring(sep + 1);
                }
            }
        } catch { }
        return map;
    }

    static void SaveLnkOrigMap(Dictionary<string, string> map) {
        try {
            var lines = new List<string>(map.Count);
            foreach (var kv in map) lines.Add(kv.Key + "|" + kv.Value);
            File.WriteAllLines(LnkOrigStorePath(), lines.ToArray(), new UTF8Encoding(false));
        } catch { }
    }

    static void ApplyShortcutLabel(string lnkPath, string label) {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) return;
        object shell = Activator.CreateInstance(shellType);
        object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
        Type scType = shortcut.GetType();

        string resolvedTarget = Convert.ToString(scType.InvokeMember("TargetPath", BindingFlags.GetProperty, null, shortcut, null)) ?? "";
        string curIcon = Convert.ToString(scType.InvokeMember("IconLocation", BindingFlags.GetProperty, null, shortcut, null)) ?? "";

        bool targetIsDir = !string.IsNullOrEmpty(resolvedTarget) && Directory.Exists(resolvedTarget);
        bool targetIsFile = !string.IsNullOrEmpty(resolvedTarget) && File.Exists(resolvedTarget);

        // 1. Aggiorna l'icona del collegamento .lnk così diventa colorato SUBITO su Desktop / Esplora Risorse!
        var origMap = LoadLnkOrigMap();
        string iconsDir = Path.Combine(LocalDataDir(), "icons");

        if (string.IsNullOrEmpty(label)) {
            string restoreIcon = ",0";
            if (origMap.ContainsKey(lnkPath)) {
                restoreIcon = origMap[lnkPath];
                origMap.Remove(lnkPath);
                SaveLnkOrigMap(origMap);
            }
            scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { restoreIcon });
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        } else {
            // Salva l'icona originale solo se non è già un'icona di BagBridge
            if (!origMap.ContainsKey(lnkPath) && curIcon.IndexOf("BagBridge\\icons\\", StringComparison.OrdinalIgnoreCase) < 0) {
                origMap[lnkPath] = curIcon;
                SaveLnkOrigMap(origMap);
            }
            string prefix = targetIsDir ? "folder_" : "dot_";
            string icoPath = Path.Combine(iconsDir, prefix + label.ToLowerInvariant() + ".ico");
            if (!File.Exists(icoPath)) icoPath = Path.Combine(iconsDir, "folder_" + label.ToLowerInvariant() + ".ico");
            if (File.Exists(icoPath)) {
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { icoPath + ",0" });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
        }
        NotifyShell(lnkPath);

        // 2. Sincronizza l'etichetta anche sul bersaglio reale (cartella o file) per BagBridge & macOS Finder!
        try {
            if (targetIsDir) {
                // Evita di scrivere desktop.ini su una root di unità (es. O:\)
                string root = Path.GetPathRoot(resolvedTarget);
                if (!string.Equals(resolvedTarget.TrimEnd('\\'), (root ?? "").TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) {
                    ApplyFolderLabel(resolvedTarget, label);
                }
            } else if (targetIsFile) {
                ApplyFileLabel(resolvedTarget, label);
            }
        } catch { }
    }

    // ==================== GESTIONE CARTELLE ====================
    static string JsonEscape(string s) {
        return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "\\n");
    }

    static bool ApplyWindowsFolderCustomSettings(string folder, string icoPath, string infoTip) {
        try {
            var fcs = new SHFOLDERCUSTOMSETTINGS();
            fcs.dwSize = (uint)Marshal.SizeOf(typeof(SHFOLDERCUSTOMSETTINGS));
            fcs.dwMask = FCSM_ICONFILE | FCSM_INFOTIP;
            fcs.pszIconFile = icoPath ?? "";
            fcs.cchIconFile = 0;
            fcs.iIconIndex = 0;
            fcs.pszInfoTip = infoTip ?? "";
            fcs.cchInfoTip = 0;
            int hr = SHGetSetFolderCustomSettings(ref fcs, folder, FCS_FORCEWRITE);
            return hr == 0;
        } catch {
            return false;
        }
    }

    static string ReadIniSmart(string iniPath, out bool isUtf16) {
        byte[] raw = File.ReadAllBytes(iniPath);
        if (raw.Length >= 2 && ((raw[0] == 0xFF && raw[1] == 0xFE) || (raw[0] == 0xFE && raw[1] == 0xFF))) {
            isUtf16 = true;
            return Encoding.Unicode.GetString(raw, 2, raw.Length - 2);
        }
        isUtf16 = false;
        return Encoding.UTF8.GetString(raw);
    }

    static void ApplyFolderLabel(string folder, string label) {
        // 1. Aggiorna .bagbridge_folder.json preservando rating/tags/notes esistenti
        string metaFile = Path.Combine(folder, ".bagbridge_folder.json");
        int rating = 0;
        string tagsRaw = "[]";
        string notes = "";
        if (File.Exists(metaFile)) {
            try {
                string txt = File.ReadAllText(metaFile, Encoding.UTF8);
                var mr = Regex.Match(txt, "\"rating\"\\s*:\\s*(-?\\d+)");
                if (mr.Success) int.TryParse(mr.Groups[1].Value, out rating);
                var mt = Regex.Match(txt, "\"tags\"\\s*:\\s*(\\[[^\\]]*\\])");
                if (mt.Success) tagsRaw = mt.Groups[1].Value;
                var mn = Regex.Match(txt, "\"notes\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                if (mn.Success) notes = mn.Groups[1].Value;
            } catch { }
        }

        string nowIso = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss");
        string json = "{\n"
            + "  \"rating\": " + rating + ",\n"
            + "  \"label\": \"" + JsonEscape(label) + "\",\n"
            + "  \"tags\": " + tagsRaw + ",\n"
            + "  \"notes\": \"" + notes + "\",\n"
            + "  \"updatedAt\": \"" + nowIso + "\",\n"
            + "  \"app\": \"BagBridge Explorer 1.3\"\n"
            + "}\n";

        if (File.Exists(metaFile)) File.SetAttributes(metaFile, FileAttributes.Normal);
        File.WriteAllText(metaFile, json, new UTF8Encoding(false));
        File.SetAttributes(metaFile, FileAttributes.Hidden);

        // 2. Aggiorna icona cartella Windows 11 tramite API ufficiale SHGetSetFolderCustomSettings (refresh LIVE!)
        string iniPath = Path.Combine(folder, "desktop.ini");
        if (string.IsNullOrEmpty(label)) {
            ApplyWindowsFolderCustomSettings(folder, "", "");
            if (File.Exists(iniPath)) {
                bool u16;
                string oldIni = ReadIniSmart(iniPath, out u16);
                if (oldIni.IndexOf("BagBridge", StringComparison.OrdinalIgnoreCase) >= 0
                    || oldIni.IndexOf("folder_", StringComparison.OrdinalIgnoreCase) >= 0
                    || string.IsNullOrWhiteSpace(oldIni)) {
                    File.SetAttributes(iniPath, FileAttributes.Normal);
                    File.Delete(iniPath);
                    var attr = File.GetAttributes(folder);
                    File.SetAttributes(folder, attr & ~FileAttributes.ReadOnly);
                }
            }
            NotifyShell(folder);
            return;
        }

        string iconsDir = Path.Combine(LocalDataDir(), "icons");
        string icoPath = Path.Combine(iconsDir, "folder_" + label.ToLowerInvariant() + ".ico");
        if (File.Exists(icoPath)) {
            string itName = ItalianNames.ContainsKey(label) ? ItalianNames[label] : label;
            string tip = "Etichetta BagBridge: " + itName;
            bool apiOk = ApplyWindowsFolderCustomSettings(folder, icoPath, tip);

            if (!apiOk || !File.Exists(iniPath)) {
                string ini = "[.ShellClassInfo]\r\n"
                    + "IconResource=" + icoPath + ",0\r\n"
                    + "InfoTip=" + tip + "\r\n"
                    + ";BagBridgeLabel=" + label + "\r\n";
                if (File.Exists(iniPath)) File.SetAttributes(iniPath, FileAttributes.Normal);
                File.WriteAllText(iniPath, ini, Encoding.Unicode);
                File.SetAttributes(iniPath, FileAttributes.Hidden | FileAttributes.System);
                var attr = File.GetAttributes(folder);
                File.SetAttributes(folder, attr | FileAttributes.ReadOnly);
            } else {
                try {
                    bool u16;
                    string curTxt = ReadIniSmart(iniPath, out u16);
                    curTxt = Regex.Replace(curTxt, "(?m)^;BagBridgeLabel=.*\\r?\\n?", "").TrimEnd() + "\r\n;BagBridgeLabel=" + label + "\r\n";
                    File.SetAttributes(iniPath, FileAttributes.Normal);
                    File.WriteAllText(iniPath, curTxt, u16 ? Encoding.Unicode : new UTF8Encoding(false));
                    File.SetAttributes(iniPath, FileAttributes.Hidden | FileAttributes.System);
                } catch { }
            }
        }
        NotifyShell(folder);
    }

    // ==================== GESTIONE FILE (XMP LOSSLESS + SIDECAR) ====================
    static string XmlEscape(string s) {
        return (s ?? "").Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");
    }

    static string BuildXmpXml(int rating, string label, string innerChildren) {
        string nowIso = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss");
        var sb = new StringBuilder();
        sb.Append("<?xpacket begin=\"\ufeff\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n");
        sb.Append("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"BagBridge Explorer 1.3\">\n");
        sb.Append(" <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n");
        sb.Append("  <rdf:Description rdf:about=\"\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmp:Rating=\"" + rating + "\" xmp:MetadataDate=\"" + nowIso + "\"");
        if (!string.IsNullOrEmpty(label)) sb.Append(" xmp:Label=\"" + XmlEscape(label) + "\"");
        if (!string.IsNullOrEmpty(innerChildren)) {
            sb.Append(">\n").Append(innerChildren).Append("\n  </rdf:Description>\n");
        } else {
            sb.Append("/>\n");
        }
        sb.Append(" </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>");
        return sb.ToString();
    }

    static void ExtractExistingXmpFields(string rawText, out int rating, out string inner) {
        rating = 0;
        inner = "";
        if (string.IsNullOrEmpty(rawText)) return;
        var mr = Regex.Match(rawText, "(?:xmp|xap):Rating\\s*=\\s*[\"'](-?\\d+)[\"']");
        if (mr.Success) int.TryParse(mr.Groups[1].Value, out rating);
        var parts = new List<string>();
        var ms = Regex.Match(rawText, "<dc:subject[^>]*>.*?</dc:subject>", RegexOptions.Singleline);
        if (ms.Success) parts.Add("   " + ms.Value);
        var md = Regex.Match(rawText, "<dc:description[^>]*>.*?</dc:description>", RegexOptions.Singleline);
        if (md.Success) parts.Add("   " + md.Value);
        inner = string.Join("\n", parts.ToArray());
    }

    static void ApplyFileLabel(string filePath, string label) {
        string ext = (Path.GetExtension(filePath) ?? "").ToLowerInvariant();
        string sidecar = Path.ChangeExtension(filePath, ".xmp");
        string existingText = "";

        if (File.Exists(sidecar) && !string.Equals(sidecar, filePath, StringComparison.OrdinalIgnoreCase)) {
            existingText = File.ReadAllText(sidecar, Encoding.UTF8);
        } else if (ext == ".jpg" || ext == ".jpeg" || ext == ".png") {
            byte[] bytes = File.ReadAllBytes(filePath);
            string ascii = Encoding.UTF8.GetString(bytes, 0, Math.Min(bytes.Length, 256 * 1024));
            int a = ascii.IndexOf("<x:xmpmeta", StringComparison.Ordinal);
            int b = a >= 0 ? ascii.IndexOf("</x:xmpmeta>", a, StringComparison.Ordinal) : -1;
            if (a >= 0 && b > a) existingText = ascii.Substring(a, (b - a) + 12);
        }

        int rating;
        string inner;
        ExtractExistingXmpFields(existingText, out rating, out inner);
        byte[] xmpBytes = Encoding.UTF8.GetBytes(BuildXmpXml(rating, label, inner));

        if (ext == ".jpg" || ext == ".jpeg") {
            if (TryEmbedJpegXmp(filePath, xmpBytes)) {
                NotifyShell(filePath);
                return;
            }
        } else if (ext == ".png") {
            if (TryEmbedPngXmp(filePath, xmpBytes)) {
                NotifyShell(filePath);
                return;
            }
        }

        // Sidecar Adobe XMP standard per RAW, PDF, Video, WebP, TIFF, PSD e altri file
        string scTarget = string.Equals(sidecar, filePath, StringComparison.OrdinalIgnoreCase) ? (filePath + ".xmp") : sidecar;
        string tmp = scTarget + ".tmp";
        File.WriteAllBytes(tmp, xmpBytes);
        if (File.Exists(scTarget)) File.Delete(scTarget);
        File.Move(tmp, scTarget);
        NotifyShell(filePath);
    }

    static bool TryEmbedJpegXmp(string path, byte[] xmpBytes) {
        byte[] data = File.ReadAllBytes(path);
        if (data.Length < 4 || data[0] != 0xFF || data[1] != 0xD8) return false;
        byte[] hdr = Encoding.ASCII.GetBytes("http://ns.adobe.com/xap/1.0/\0");
        int payLen = hdr.Length + xmpBytes.Length;
        if (payLen + 2 > 65535) return false;

        var seg = new MemoryStream();
        seg.WriteByte(0xFF); seg.WriteByte(0xE1);
        seg.WriteByte((byte)(((payLen + 2) >> 8) & 0xFF));
        seg.WriteByte((byte)((payLen + 2) & 0xFF));
        seg.Write(hdr, 0, hdr.Length);
        seg.Write(xmpBytes, 0, xmpBytes.Length);
        byte[] newSeg = seg.ToArray();

        var outMs = new MemoryStream(data.Length + newSeg.Length);
        outMs.WriteByte(0xFF); outMs.WriteByte(0xD8);
        int pos = 2;
        bool inserted = false;
        while (pos < data.Length) {
            if (data[pos] != 0xFF) { outMs.Write(data, pos, data.Length - pos); break; }
            byte marker = pos + 1 < data.Length ? data[pos + 1] : (byte)0;
            if (marker == 0xDA || marker == 0xD9) {
                if (!inserted) { outMs.Write(newSeg, 0, newSeg.Length); inserted = true; }
                outMs.Write(data, pos, data.Length - pos);
                break;
            }
            if (marker == 0x00 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
                outMs.Write(data, pos, 2); pos += 2; continue;
            }
            if (pos + 4 > data.Length) { outMs.Write(data, pos, data.Length - pos); break; }
            int segLen = (data[pos + 2] << 8) | data[pos + 3];
            int segEnd = Math.Min(data.Length, pos + 2 + segLen);
            bool isOldXmp = (marker == 0xE1 && segEnd - (pos + 4) >= hdr.Length && StartsWith(data, pos + 4, hdr));
            if (isOldXmp) {
                if (!inserted) { outMs.Write(newSeg, 0, newSeg.Length); inserted = true; }
            } else {
                outMs.Write(data, pos, segEnd - pos);
                if (!inserted && (marker == 0xE0 || marker == 0xE1)) {
                    outMs.Write(newSeg, 0, newSeg.Length); inserted = true;
                }
            }
            pos = segEnd;
        }
        if (!inserted) outMs.Write(newSeg, 0, newSeg.Length);
        string tmp = path + ".bagtmp";
        File.WriteAllBytes(tmp, outMs.ToArray());
        File.Replace(tmp, path, null);
        return true;
    }

    static bool StartsWith(byte[] buf, int offset, byte[] pat) {
        if (offset + pat.Length > buf.Length) return false;
        for (int i = 0; i < pat.Length; i++) if (buf[offset + i] != pat[i]) return false;
        return true;
    }

    static uint Crc32(byte[] type, byte[] data) {
        uint crc = 0xFFFFFFFFu;
        for (int pass = 0; pass < 2; pass++) {
            byte[] src = pass == 0 ? type : data;
            for (int i = 0; i < src.Length; i++) {
                crc ^= src[i];
                for (int b = 0; b < 8; b++) crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : (crc >> 1);
            }
        }
        return ~crc;
    }

    static byte[] MakePngChunk(string typeStr, byte[] data) {
        byte[] t = Encoding.ASCII.GetBytes(typeStr);
        uint crc = Crc32(t, data);
        var ms = new MemoryStream(12 + data.Length);
        ms.WriteByte((byte)((data.Length >> 24) & 0xFF));
        ms.WriteByte((byte)((data.Length >> 16) & 0xFF));
        ms.WriteByte((byte)((data.Length >> 8) & 0xFF));
        ms.WriteByte((byte)(data.Length & 0xFF));
        ms.Write(t, 0, 4);
        ms.Write(data, 0, data.Length);
        ms.WriteByte((byte)((crc >> 24) & 0xFF));
        ms.WriteByte((byte)((crc >> 16) & 0xFF));
        ms.WriteByte((byte)((crc >> 8) & 0xFF));
        ms.WriteByte((byte)(crc & 0xFF));
        return ms.ToArray();
    }

    static bool TryEmbedPngXmp(string path, byte[] xmpBytes) {
        byte[] data = File.ReadAllBytes(path);
        byte[] sig = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
        if (!StartsWith(data, 0, sig)) return false;

        byte[] kw = Encoding.ASCII.GetBytes("XML:com.adobe.xmp\0\0\0\0\0");
        byte[] kwCheck = Encoding.ASCII.GetBytes("XML:com.adobe.xmp\0");
        byte[] cdata = new byte[kw.Length + xmpBytes.Length];
        Buffer.BlockCopy(kw, 0, cdata, 0, kw.Length);
        Buffer.BlockCopy(xmpBytes, 0, cdata, kw.Length, xmpBytes.Length);
        byte[] newChunk = MakePngChunk("iTXt", cdata);

        var outMs = new MemoryStream(data.Length + newChunk.Length);
        outMs.Write(sig, 0, 8);
        int pos = 8;
        bool inserted = false;
        while (pos + 8 <= data.Length) {
            int len = (data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3];
            string ctype = Encoding.ASCII.GetString(data, pos + 4, 4);
            int cend = Math.Min(data.Length, pos + 12 + len);
            if (ctype == "iTXt" && StartsWith(data, pos + 8, kwCheck)) {
                pos = cend; continue;
            }
            if (ctype == "IEND" && !inserted) { outMs.Write(newChunk, 0, newChunk.Length); inserted = true; }
            outMs.Write(data, pos, cend - pos);
            if (ctype == "IHDR" && !inserted) { outMs.Write(newChunk, 0, newChunk.Length); inserted = true; }
            pos = cend;
        }
        if (!inserted) outMs.Write(newChunk, 0, newChunk.Length);
        string tmp = path + ".bagtmp";
        File.WriteAllBytes(tmp, outMs.ToArray());
        File.Replace(tmp, path, null);
        return true;
    }
}
