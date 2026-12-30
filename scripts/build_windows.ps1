# Builds the Windows app (BagBridge.exe / PixelBAG.exe) and its installer, on a Windows PC.
#   powershell -ExecutionPolicy Bypass -File scripts\build_windows.ps1 [-NoInstaller] [-NoExport]
# The same script is in both projects. Python, libraries and AI models come from the Windows zip in EXPORT
# (made by build_release.py on the Mac); the code comes from src/. Work happens outside Google Drive.
# Needs: .NET Framework 4.8 (part of Windows), Inno Setup 6 (winget install JRSoftware.InnoSetup).
param([switch]$NoInstaller, [switch]$NoExport, [string]$Zip)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = Split-Path $PSScriptRoot -Parent
if (Test-Path "$Root\src\pxb") { $App = 'PixelBAG'; $Pkg = 'pxb'; $Define = 'PIXELBAG' } else { $App = 'BagBridge'; $Pkg = 'bbc'; $Define = 'BAGBRIDGE' }
$Work = Join-Path $HOME "$($App.ToUpper())_C_build\win"
$Top = "$Work\$App"
$Wv2Version = '1.0.4443.33'
$Version = [regex]::Match([IO.File]::ReadAllText("$Root\src\$Pkg\__init__.py"), 'VERSION\s*=\s*"([^"]+)"').Groups[1].Value
if (-not $Version) { throw 'VERSION not found' }
if (-not $Zip) { $Zip = "$Root\EXPORT\${App}_Windows_x64_v$Version.zip" }

function Invoke-Tool([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Exe failed ($LASTEXITCODE)" }
}

Write-Output "=== $App $Version"
New-Item -ItemType Directory -Force $Work | Out-Null

# ---- Python, libraries, models: extracted once for each zip
$stamp = "$((Get-Item $Zip).Length) $((Get-Item $Zip).LastWriteTimeUtc.Ticks)"
if (-not (Test-Path "$Work\base.txt") -or (Get-Content "$Work\base.txt" -Raw).Trim() -ne $stamp) {
    Write-Output '=== extracting the base package'
    if (Test-Path $Top) { Remove-Item $Top -Recurse -Force }
    Invoke-Tool "$env:SystemRoot\System32\tar.exe" @('-xf', $Zip, '-C', $Work)
    Set-Content "$Work\base.txt" $stamp -Encoding ascii
}

# ---- code: everything except the models is replaced (the old .pyc are not checked against the sources)
Write-Output '=== code'
Get-ChildItem "$Top\app\src" -Force | Where-Object { $_.Name -ne 'models' } | Remove-Item -Recurse -Force
Get-ChildItem "$Root\src" -Force | Where-Object { $_.Name -notin 'models', 'bin', '__pycache__', '.DS_Store' } |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName "$Top\app\src" -Recurse -Force }
Get-ChildItem "$Top\app\src" -Recurse -Force -Directory -Filter __pycache__ | Remove-Item -Recurse -Force
Get-ChildItem "$Top\app\src" -Recurse -Force -File -Filter .DS_Store | Remove-Item -Force
Invoke-Tool "$Top\python\python.exe" @('-s', '-m', 'compileall', '-q', '-j0', '--invalidation-mode', 'unchecked-hash', "$Top\app\src")
foreach ($d in 'LEGGIMI.md', 'OPEN_SOURCE_LICENSES.md', 'LICENSE') { if (Test-Path "$Root\$d") { Copy-Item "$Root\$d" $Top -Force } }

# ---- the program
Write-Output '=== program'
$sdk = "$Work\webview2_$Wv2Version"
if (-not (Test-Path "$sdk\LICENSE.txt")) {
    Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$Wv2Version/microsoft.web.webview2.$Wv2Version.nupkg" -OutFile "$sdk.zip" -UseBasicParsing
    Expand-Archive "$sdk.zip" $sdk -Force
}
$dlls = "$sdk\lib\net462\Microsoft.Web.WebView2.Core.dll", "$sdk\lib\net462\Microsoft.Web.WebView2.WinForms.dll"
Copy-Item ($dlls + "$sdk\runtimes\win-x64\native\WebView2Loader.dll") $Top -Force
Copy-Item "$sdk\LICENSE.txt" "$Top\LICENSE_WebView2.txt" -Force
@"
using System.Reflection;
[assembly: AssemblyTitle("$App")]
[assembly: AssemblyProduct("$App")]
[assembly: AssemblyCompany("Emiliano Barbieri")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
"@ | Set-Content "$Work\version.cs" -Encoding utf8
$fw = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319"
Invoke-Tool "$fw\csc.exe" @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001', "/define:$Define",
    "/out:$Top\$App.exe", "/win32icon:$Root\native\windows\$App.ico", "/win32manifest:$Root\native\windows\app.manifest",
    "/r:$($dlls[0])", "/r:$($dlls[1])", '/r:System.dll', '/r:System.Core.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll',
    "$Root\native\windows\shell.cs", "$Work\version.cs")
Copy-Item "$Root\native\windows\$App.ico" $Top -Force
if (Test-Path "$Top\$App.bat") { Remove-Item "$Top\$App.bat" -Force }     # replaced by the .exe; the console one stays for diagnosis
Write-Output "$Top\$App.exe"

# ---- installer
if ($NoInstaller) { return }
Write-Output '=== installer'
$iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 not found: winget install JRSoftware.InnoSetup' }
Invoke-Tool $iscc @('/Qp', "/DVersion=$Version", "/DSourceTree=$Top", "/O$Work", "$Root\native\windows\installer.iss")
$setup = "$Work\${App}_Setup_x64_v$Version.exe"
Get-Item $setup | ForEach-Object { Write-Output "$($_.FullName) $([math]::Round($_.Length / 1MB)) MB" }
if (-not $NoExport) {
    Copy-Item $setup "$Root\EXPORT" -Force
    $sums = "$Root\EXPORT\SHA256SUMS.txt"
    $name = Split-Path $setup -Leaf
    $lines = @(if (Test-Path $sums) { Get-Content $sums | Where-Object { $_ -and $_ -notlike "*$name" } })
    $lines += "$((Get-FileHash $setup).Hash.ToLower())  $name"
    [IO.File]::WriteAllText($sums, ($lines -join "`n") + "`n")
}
