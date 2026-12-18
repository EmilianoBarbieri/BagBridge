<#
.SYNOPSIS
  Builds the 100% self-contained Windows 11 (x64) BagBridge packages:
    1. Native C# launcher BagBridge.exe + isolated CPython 3.11.18 (PSF-2.0) + Pillow/HEIF/LibRaw/PDF/DirectML AI + 4 ONNX models
    2. Signed Universal Windows 11 MSIX Package (BagBridge_Windows_11_v<ver>_x64.msix) + 1-click installer
    3. Zero-cert Portable Standalone ZIP (BagBridge_Windows_11_v<ver>_Standalone.zip)
#>
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$Version = "2.24.0"
$MsixVersion = "2.24.0.0"
$Publisher = "CN=Emiliano Barbieri"
$ReleaseOutDir = (Join-Path $PSScriptRoot "dist")
if (-not (Test-Path $ReleaseOutDir)) { New-Item -ItemType Directory -Force -Path $ReleaseOutDir | Out-Null }

Write-Host "=== BagBridge v$Version — Build Integrato Windows 11 (Standalone + MSIX) ===" -ForegroundColor Cyan

$BuildRoot = Join-Path $env:TEMP "bagbridge_win_standalone"
$PySrc     = Join-Path $BuildRoot "python"
$StageDir  = Join-Path $BuildRoot "stage_pkg"
$MsixStage = Join-Path $BuildRoot "stage_msix"

if (-not (Test-Path "$PySrc\python.exe")) {
    throw "Standalone CPython 3.11 non trovato in $PySrc. Esegui prima il download CPython."
}

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "csc.exe (.NET 4.x) non trovato!" }

$makeappx = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin" -Filter "makeappx.exe" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1 -ExpandProperty FullName
$signtool = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin" -Filter "signtool.exe" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1 -ExpandProperty FullName

if (-not $makeappx -or -not $signtool) {
    throw "Windows SDK x64 makeappx.exe / signtool.exe non trovati!"
}

# 1. Sync codice sorgente da 01_MAC_ARM -> 02_MAC_INTEL & 03_WINDOWS
Write-Host "[1/6] Sincronizzazione piattaforme..." -ForegroundColor Yellow
& "$PySrc\python.exe" "$PSScriptRoot\..\sync_piattaforme.py"
if ($LASTEXITCODE -ne 0) { throw "sync_piattaforme.py fallito" }

# 2. Compila BagBridgeLauncher.cs -> BagBridge.exe (GUI nativa zero-console con icona alta risoluzione)
Write-Host "[2/6] Compilazione launcher nativo BagBridge.exe..." -ForegroundColor Yellow
$launcherExe = Join-Path $BuildRoot "BagBridge.exe"
& $csc /nologo /target:winexe /optimize+ "/win32icon:$PSScriptRoot\BagBridge.ico" /r:System.Windows.Forms.dll "/out:$launcherExe" "$PSScriptRoot\BagBridgeLauncher.cs"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $launcherExe)) { throw "Compilazione BagBridgeLauncher.cs fallita!" }

# 3. Prepara directory di staging pulita (BagBridge.exe + python/ trimmed + app/ + explorer_extension/)
Write-Host "[3/6] Staging pacchetto autonomo (CPython 3.11.18 + DirectML + app + 4 modelli ONNX)..." -ForegroundColor Yellow
$stagePy = @'
import os, shutil, stat, sys
from pathlib import Path

def _rm_ro(fn, path, _exc):
    os.chmod(path, stat.S_IWRITE)
    fn(path)

py_src = Path(sys.argv[1])
app_src = Path(sys.argv[2])
stage_dir = Path(sys.argv[3])
launcher_exe = Path(sys.argv[4])
win_root = Path(sys.argv[5])

if stage_dir.exists():
    shutil.rmtree(stage_dir, onerror=_rm_ro)
stage_dir.mkdir(parents=True, exist_ok=True)

shutil.copy2(launcher_exe, stage_dir / "BagBridge.exe")
shutil.copy2(win_root / "BagBridge.ico", stage_dir / "BagBridge.ico")

ext_src = win_root / "explorer_extension" / "BagLabelHelper.exe"
if ext_src.is_file():
    ext_dst = stage_dir / "explorer_extension"
    ext_dst.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ext_src, ext_dst / "BagLabelHelper.exe")

skip_top = {"__pycache__", "test", "tests", "idlelib", "tkinter", "turtledemo", "ensurepip", "pip", "venv", "lib2to3", "tcl", "include", "libs", "Scripts"}

def ignore_py(d, names):
    p = Path(d)
    ignored = set()
    for n in names:
        if n in skip_top and (p == py_src or p.name in ("Lib", "site-packages", "python")):
            ignored.add(n)
        elif n == "__pycache__" or n.endswith((".pyc", ".pyo", ".pdb", ".lib")):
            ignored.add(n)
        elif n.startswith("pip-") and n.endswith(".dist-info"):
            ignored.add(n)
    return ignored

shutil.copytree(py_src, stage_dir / "python", ignore=ignore_py)
shutil.copytree(app_src, stage_dir / "app", ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo", ".DS_Store", "native"))

py_mb = sum(p.stat().st_size for p in (stage_dir / "python").rglob("*") if p.is_file()) / (1024 * 1024)
print(f"[OK] Staged standalone package (trimmed CPython+DirectML={py_mb:.1f} MB)")
'@
$stagePyFile = Join-Path $BuildRoot "do_stage.py"
[System.IO.File]::WriteAllText($stagePyFile, $stagePy, (New-Object System.Text.UTF8Encoding($false)))
& "$PySrc\python.exe" $stagePyFile $PySrc "$PSScriptRoot\app" $StageDir $launcherExe $PSScriptRoot
if ($LASTEXITCODE -ne 0) { throw "Staging pacchetto fallito" }

$readmeTxt = @"
BagBridge v$Version — Windows 11 (x64) All-in-One Standalone
By Emiliano Barbieri · MIT License (Bundled CPython 3.11.18 under PSF-2.0)

ZERO SETUP REQUIRED:
- Includes isolated CPython 3.11.18, Pillow, HEIC/AVIF, LibRaw (RAW), PDFium,
  ONNX Runtime DirectML (GPU accelerated on NVIDIA / AMD / Intel), and all 4 offline AI models.
- Never depends on system Python or Microsoft Store Python Manager!
- Safe to place anywhere (Desktop, C:\Program Files\BagBridge, or USB drive):
  all settings and cache are stored in %LOCALAPPDATA%\BagBridge\.

HOW TO RUN:
- Double-click BagBridge.exe
"@
Set-Content -Path (Join-Path $StageDir "README_WINDOWS.txt") -Value $readmeTxt -Encoding UTF8

# 4. Verifica E2E del pacchetto isolato PRIMA di impacchettare MSIX e ZIP!
Write-Host "[4/6] Test E2E isolato (PATH svuotato, simulando Windows 11 vergine)..." -ForegroundColor Yellow
$e2ePy = @'
import json, os, subprocess, sys, time, urllib.request
from pathlib import Path

exe = Path(sys.argv[1])
expected_ver = sys.argv[2]
env = {
    "SystemRoot": os.environ.get("SystemRoot", r"C:\Windows"),
    "WINDIR": os.environ.get("WINDIR", r"C:\Windows"),
    "TEMP": os.environ.get("TEMP", r"C:\Windows\Temp"),
    "TMP": os.environ.get("TMP", r"C:\Windows\Temp"),
    "LOCALAPPDATA": os.environ.get("LOCALAPPDATA", ""),
    "APPDATA": os.environ.get("APPDATA", ""),
    "USERPROFILE": os.environ.get("USERPROFILE", ""),
    "PATH": r"C:\Windows\System32;C:\Windows",
}
port = 18799
p = subprocess.Popen([str(exe), "--no-open", "--port", str(port)], env=env)
try:
    info = None
    for _ in range(60):
        if p.poll() is not None:
            raise RuntimeError(f"BagBridge.exe exited early with code {p.returncode}")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/info", timeout=2) as r:
                info = json.loads(r.read().decode("utf-8"))
                break
        except Exception:
            time.sleep(0.25)
    assert info is not None, "Server did not respond on /api/info!"
    assert info.get("version") == expected_ver, info
    assert "workspaces" in info and "startupWorkspace" in info, "Missing workspace fields in /api/info"
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ai/status", timeout=5) as r:
        ai = json.loads(r.read().decode("utf-8"))
    assert ai.get("nativeOnnx") is True and ai.get("birefnetBundled") is True, ai
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5) as r:
        html = r.read().decode("utf-8")
    assert 'data-card-id="card-scopes"' in html and 'data-card-id="card-layers"' in html
    assert 'data-always-visible="1"' in html and 'data-card-id="tether-layers"' in html
    assert 'id="btn-ws-menu"' in html and 'id="ws-dropdown"' in html
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/develop.js", timeout=5) as r:
        djs = r.read().decode("utf-8")
    assert "wireUnifiedCardDrag" in djs and "dev-drop-indicator" in djs
    assert "initWorkspaceManager" in djs and "initTetherReorderableCards" in djs
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/i18n.js", timeout=5) as r:
        ijs = r.read().decode("utf-8")
    assert "Area di lavoro" in ijs and "Area di lavoro di avvio" in ijs

    # Round-trip test Workspace REST API (and restore original startupWorkspace cleanly!)
    orig_startup = info.get("startupWorkspace")
    def post_json(ep, payload):
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{ep}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode("utf-8"))

    test_layout = {"format": "bagbridge-workspace-v1", "activeWorkspace": "develop", "theme": "dark"}
    r_save = post_json("/api/workspaces/save", {"name": "__e2e_test_ws__", "layout": test_layout})
    assert r_save.get("ok") is True and any(w.get("name") == "__e2e_test_ws__" for w in r_save.get("workspaces", []))
    r_st = post_json("/api/workspaces/set-startup", {"startupWorkspace": {"name": "__e2e_test_ws__", "layout": test_layout}})
    assert r_st.get("ok") is True and (r_st.get("startupWorkspace") or {}).get("name") == "__e2e_test_ws__"
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/workspaces/list", timeout=5) as r:
        wl = json.loads(r.read().decode("utf-8"))
    assert wl.get("ok") is True and (wl.get("startupWorkspace") or {}).get("name") == "__e2e_test_ws__"
    r_del = post_json("/api/workspaces/delete", {"name": "__e2e_test_ws__"})
    assert r_del.get("ok") is True and not any(w.get("name") == "__e2e_test_ws__" for w in r_del.get("workspaces", []))
    post_json("/api/workspaces/set-startup", {"startupWorkspace": orig_startup})

    print(f"[E2E PASSED] v{info['version']} | nativeOnnx={ai['nativeOnnx']} | models={ai['onnxSizeMB']}MB | PinnedLayers+WorkspacesAPI=OK")
finally:
    p.terminate()
    try:
        p.wait(timeout=5)
    except Exception:
        p.kill()
'@
$e2ePyFile = Join-Path $BuildRoot "do_e2e.py"
[System.IO.File]::WriteAllText($e2ePyFile, $e2ePy, (New-Object System.Text.UTF8Encoding($false)))
& "$PySrc\python.exe" $e2ePyFile "$StageDir\BagBridge.exe" $Version
if ($LASTEXITCODE -ne 0) { throw "Test E2E isolato fallito!" }

# 5. Crea pacchetto MSIX firmato (Universal Windows 11 App Package)
Write-Host "[5/6] Creazione pacchetto MSIX Windows 11 ($MsixVersion)..." -ForegroundColor Yellow
$msixPrepPy = @'
import os, shutil, stat, sys
from pathlib import Path
from PIL import Image

def _rm_ro(fn, path, _exc):
    os.chmod(path, stat.S_IWRITE)
    fn(path)

stage_dir = Path(sys.argv[1])
msix_stage = Path(sys.argv[2])
src_png = Path(sys.argv[3])

if msix_stage.exists():
    shutil.rmtree(msix_stage, onerror=_rm_ro)
shutil.copytree(stage_dir, msix_stage)
assets = msix_stage / "Assets"
assets.mkdir(parents=True, exist_ok=True)
im = Image.open(src_png).convert("RGBA")

for name, sz in [("StoreLogo.png", 50), ("Square44x44Logo.png", 44), ("Square150x150Logo.png", 150)]:
    im.resize((sz, sz), Image.Resampling.LANCZOS).save(assets / name, format="PNG")

wide = Image.new("RGBA", (310, 150), (14, 14, 18, 255))
icon_small = im.resize((112, 112), Image.Resampling.LANCZOS)
wide.alpha_composite(icon_small, ((310 - 112) // 2, (150 - 112) // 2))
wide.save(assets / "Wide310x150Logo.png", format="PNG")
print("[OK] MSIX visual assets generated")
'@
$msixPrepFile = Join-Path $BuildRoot "do_msix_prep.py"
[System.IO.File]::WriteAllText($msixPrepFile, $msixPrepPy, (New-Object System.Text.UTF8Encoding($false)))
& "$PySrc\python.exe" $msixPrepFile $StageDir $MsixStage "$PSScriptRoot\app\ui\icon_512.png"
if ($LASTEXITCODE -ne 0) { throw "Generazione assets MSIX fallita" }

$manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">

  <Identity
    Name="EmilianoBarbieri.BagBridge"
    Publisher="$Publisher"
    Version="$MsixVersion"
    ProcessorArchitecture="x64" />

  <Properties>
    <DisplayName>BagBridge</DisplayName>
    <PublisherDisplayName>Emiliano Barbieri</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
  </Properties>

  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>

  <Resources>
    <Resource Language="en-us" />
    <Resource Language="it-it" />
  </Resources>

  <Applications>
    <Application
      Id="BagBridge"
      Executable="BagBridge.exe"
      EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="BagBridge"
        Description="BagBridge — Studio RAW GPU Developer, AI Offline Masking, Tether &amp; XMP Browser"
        BackgroundColor="#0E0E12"
        Square150x150Logo="Assets\Square150x150Logo.png"
        Square44x44Logo="Assets\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Assets\Wide310x150Logo.png" ShortName="BagBridge" />
      </uap:VisualElements>
    </Application>
  </Applications>

  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"@
[System.IO.File]::WriteAllText((Join-Path $MsixStage "AppxManifest.xml"), $manifestXml, (New-Object System.Text.UTF8Encoding($false)))

$msixOut = Join-Path $PSScriptRoot "BagBridge_Windows_11_v${Version}_x64.msix"
if (Test-Path $msixOut) { Remove-Item $msixOut -Force }
& $makeappx pack /d $MsixStage /p $msixOut /o
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $msixOut)) { throw "makeappx pack fallito!" }

# Certificato di firma codice locale (riusa se già presente in CurrentUser\My)
$cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $Publisher -and $_.EnhancedKeyUsageList.ObjectId -contains "1.3.6.1.5.5.7.3.3" } | Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type Custom -Subject $Publisher -KeyUsage DigitalSignature -FriendlyName "BagBridge Code Signing" -CertStoreLocation "Cert:\CurrentUser\My" -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}") -NotAfter (Get-Date).AddYears(5)
}
$cerOut = Join-Path $PSScriptRoot "BagBridge_Windows_Cert.cer"
Export-Certificate -Cert $cert -FilePath $cerOut -Force | Out-Null

$pfxTmp = Join-Path $BuildRoot "bagbridge_sign.pfx"
$secPwd = ConvertTo-SecureString -String "BagBridgeLocalSign2026!" -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath $pfxTmp -Password $secPwd -Force | Out-Null

& $signtool sign /fd SHA256 /f $pfxTmp /p "BagBridgeLocalSign2026!" $msixOut
$signRc = $LASTEXITCODE
Remove-Item $pfxTmp -Force -ErrorAction SilentlyContinue
if ($signRc -ne 0) { throw "signtool sign fallito (exit $signRc)!" }

# Script 1-clic per installare Certificato + MSIX su Windows 11
$installMsixPs1 = @'
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$cer = Join-Path $PSScriptRoot "BagBridge_Windows_Cert.cer"
$msix = Join-Path $PSScriptRoot "BagBridge_Windows_11_v__VER___x64.msix"

Write-Host "=== Installazione BagBridge v__VER__ (MSIX Windows 11) ===" -ForegroundColor Cyan
$thumb = (New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($cer)).Thumbprint
$trustedPeople = Test-Path "Cert:\LocalMachine\TrustedPeople\$thumb"
$trustedRoot   = Test-Path "Cert:\LocalMachine\Root\$thumb"
if (-not ($trustedPeople -and $trustedRoot)) {
    Write-Host "[1/2] Installazione certificato di firma locale (conferma SI al popup UAC una sola volta)..." -ForegroundColor Yellow
    $cmd = "Import-Certificate -FilePath '$cer' -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null; Import-Certificate -FilePath '$cer' -CertStoreLocation 'Cert:\LocalMachine\Root' | Out-Null"
    $enc = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($cmd))
    $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $enc
    if ($p.ExitCode -ne 0) { throw "Installazione certificato annullata o fallita (exit $($p.ExitCode))." }
}
Write-Host "[2/2] Installazione pacchetto MSIX BagBridge v__VER__..." -ForegroundColor Yellow
Add-AppxPackage -Path $msix -ForceApplicationShutdown
Write-Host ""
Write-Host "[OK] BagBridge v__VER__ installato! Ora lo trovi nel Menu Start di Windows 11." -ForegroundColor Green
'@.Replace("__VER__", $Version)
Set-Content -Path (Join-Path $PSScriptRoot "Installa_BagBridge_MSIX.ps1") -Value $installMsixPs1 -Encoding UTF8

$installMsixBat = @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Installa_BagBridge_MSIX.ps1"
pause
"@
Set-Content -Path (Join-Path $PSScriptRoot "Installa_BagBridge_MSIX.bat") -Value $installMsixBat -Encoding ASCII

# 6. Crea pacchetto Portable Standalone ZIP direttamente nella cartella di default TEST_APP (pronto per GitHub Releases!)
Write-Host "[6/6] Creazione pacchetto Standalone Portable ZIP in TEST_APP..." -ForegroundColor Yellow
$zipOut = Join-Path $ReleaseOutDir "BagBridge_Windows_11_v${Version}_Standalone.zip"
if (Test-Path $zipOut) { Remove-Item $zipOut -Force }
$zipPy = @'
import sys, zipfile
from pathlib import Path

stage = Path(sys.argv[1])
zip_out = Path(sys.argv[2])
prefix = sys.argv[3]
with zipfile.ZipFile(zip_out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as zf:
    for p in sorted(stage.rglob("*")):
        if p.is_file():
            zf.write(p, f"{prefix}/{p.relative_to(stage).as_posix()}")
print(f"[OK] Portable ZIP created: {zip_out.name} ({zip_out.stat().st_size / (1024 * 1024):.1f} MB)")
'@
$zipPyFile = Join-Path $BuildRoot "do_zip.py"
[System.IO.File]::WriteAllText($zipPyFile, $zipPy, (New-Object System.Text.UTF8Encoding($false)))
& "$PySrc\python.exe" $zipPyFile $StageDir $zipOut "BagBridge_Windows_11_v$Version"
if ($LASTEXITCODE -ne 0) { throw "Creazione ZIP Portable fallita!" }

$msixMb = [math]::Round((Get-Item $msixOut).Length / 1MB, 1)
$zipMb  = [math]::Round((Get-Item $zipOut).Length / 1MB, 1)

# 7. Genera automaticamente anche il pacchetto MSIX ufficiale Microsoft Store (non firmato, Publisher Partner Center)
$storeBuilder = Join-Path $PSScriptRoot "build_store_msix.ps1"
if (Test-Path $storeBuilder) {
    Write-Host "[7/7] Generazione pacchetto MSIX Microsoft Store..." -ForegroundColor Yellow
    & $storeBuilder
}

Write-Host ""
Write-Host "[DONE] Pacchetti Windows 11 v$Version pronti!" -ForegroundColor Green
Write-Host "  1. MSIX Universale firmato (locale): $msixOut ($msixMb MB) -> installa con Installa_BagBridge_MSIX.bat" -ForegroundColor Green
Write-Host "  2. Portable Standalone ZIP: $zipOut ($zipMb MB) -> estrai ovunque e clicca BagBridge.exe (zero Python, zero cert!)" -ForegroundColor Green
Write-Host "  3. MSIX Microsoft Store: $ReleaseOutDir\BagBridge_v${MsixVersion}_MicrosoftStore_x64.msix -> carica in Partner Center!" -ForegroundColor Green
