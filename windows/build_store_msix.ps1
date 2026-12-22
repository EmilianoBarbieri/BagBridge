<#
.SYNOPSIS
  Fast 1-click builder on ANY Windows 11 PC: creates the official Microsoft Store MSIX package
  (unsigned, exact Partner Center Identity & Publisher UUID) directly into TEST_APP/.
  Works directly from BagBridge_Windows_11_v<Version>_Standalone.zip (synced from Mac) OR an existing MSIX!
  Automatically downloads official Microsoft.Windows.SDK.BuildTools (makeappx.exe, 21 MB)
  if Windows SDK is not installed on this machine!
#>
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$Version     = "2.26.0"
$MsixVersion = "2.26.0.0"
$StoreName   = "EmilianoBarbieri.BagBridge"
$StorePub    = "CN=C6A6A43F-A3DB-4FEA-A8B4-955FEC459EAE"
$StorePubDis = "Emiliano Barbieri"

$SrcZip  = Join-Path $PSScriptRoot "BagBridge_Windows_11_v${Version}_Standalone.zip"
$SrcMsix = Join-Path $PSScriptRoot "BagBridge_Windows_11_v${Version}_x64.msix"
$OutDir  = (Join-Path $PSScriptRoot "dist")
$OutMsix = Join-Path $OutDir "BagBridge_v${MsixVersion}_MicrosoftStore_x64.msix"

Write-Host "=== BagBridge v$MsixVersion — Creazione MSIX Ufficiale Microsoft Store ===" -ForegroundColor Cyan

$UseZip = Test-Path $SrcZip
$UseMsix = (-not $UseZip) -and (Test-Path $SrcMsix)
if (-not $UseZip -and -not $UseMsix) {
    throw "Nessun pacchetto sorgente v$Version trovato! Cercati:`n  $SrcZip`n  $SrcMsix"
}

function Find-MakeAppx {
    $sdkCache = Join-Path $env:TEMP "msix_sdk_tools"
    $roots = @(
        "C:\Program Files (x86)\Windows Kits\10\bin",
        "C:\Program Files (x86)\Windows Kits\10\App Certification Kit",
        $sdkCache
    )
    foreach ($r in $roots) {
        if (Test-Path $r) {
            $hit = Get-ChildItem $r -Filter "makeappx.exe" -Recurse -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -match '\\x64\\' } |
                Sort-Object FullName -Descending |
                Select-Object -First 1 -ExpandProperty FullName
            if ($hit) { return $hit }
        }
    }
    $cmd = Get-Command makeappx.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$makeappx = Find-MakeAppx
if (-not $makeappx) {
    $sdkCache = Join-Path $env:TEMP "msix_sdk_tools"
    $nupkg    = Join-Path $env:TEMP "ms_sdk_buildtools.zip"
    $sdkUrl   = "https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/10.0.28000.3231/microsoft.windows.sdk.buildtools.10.0.28000.3231.nupkg"
    Write-Host "[0/3] Windows SDK non trovato su questo PC: scarico makeappx.exe ufficiale Microsoft (21 MB)..." -ForegroundColor Yellow
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $sdkUrl -OutFile $nupkg -UseBasicParsing
    if (Test-Path $sdkCache) { Remove-Item $sdkCache -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($nupkg, $sdkCache)
    Remove-Item $nupkg -Force -ErrorAction SilentlyContinue
    $makeappx = Find-MakeAppx
    if (-not $makeappx) {
        throw "Impossibile trovare makeappx.exe anche dopo il download del pacchetto Microsoft SDK BuildTools!"
    }
    Write-Host "[OK] makeappx.exe pronto: $makeappx" -ForegroundColor Green
} else {
    Write-Host "[OK] Trovato makeappx.exe: $makeappx" -ForegroundColor Green
}

$WorkDir = Join-Path $env:TEMP "bagbridge_store_msix_stage"
if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

try {
    if ($UseZip) {
        Write-Host "[1/3] Estrazione pacchetto Standalone ZIP ($SrcZip)..." -ForegroundColor Yellow
        $ZipTmp = Join-Path $env:TEMP "bagbridge_store_zip_unpack"
        if (Test-Path $ZipTmp) { Remove-Item $ZipTmp -Recurse -Force }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($SrcZip, $ZipTmp)
        $topDirs = Get-ChildItem -Path $ZipTmp -Directory
        $payloadRoot = if ($topDirs.Count -eq 1 -and (Test-Path (Join-Path $topDirs[0].FullName "BagBridge.exe"))) { $topDirs[0].FullName } else { $ZipTmp }
        Get-ChildItem -Path $payloadRoot -Force | ForEach-Object {
            Move-Item -Path $_.FullName -Destination $WorkDir -Force
        }
        if (Test-Path $ZipTmp) { Remove-Item $ZipTmp -Recurse -Force -ErrorAction SilentlyContinue }

        # Genera le 4 icone ufficiali Store Assets\ direttamente da app\ui\icon_512.png usando il Python integrato!
        $pyExe = Join-Path $WorkDir "python\python.exe"
        $iconSrc = Join-Path $WorkDir "app\ui\icon_512.png"
        $assetsDir = Join-Path $WorkDir "Assets"
        New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
        $genPy = @"
import sys
from pathlib import Path
from PIL import Image

src = Path(sys.argv[1])
out_dir = Path(sys.argv[2])
im = Image.open(src).convert("RGBA")
specs = [
    ("StoreLogo.png", 50, 50, 44),
    ("Square44x44Logo.png", 44, 44, 40),
    ("Square150x150Logo.png", 150, 150, 124),
    ("Wide310x150Logo.png", 310, 150, 124),
]
for name, w, h, ico_sz in specs:
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 255))
    r = im.resize((ico_sz, ico_sz), Image.Resampling.LANCZOS)
    canvas.alpha_composite(r, ((w - ico_sz) // 2, (h - ico_sz) // 2))
    canvas.save(out_dir / name, "PNG")
print("[OK] Store Assets PNG generati.")
"@
        $genScript = Join-Path $env:TEMP "bb_gen_store_assets.py"
        [System.IO.File]::WriteAllText($genScript, $genPy, (New-Object System.Text.UTF8Encoding($false)))
        & $pyExe -s -I $genScript $iconSrc $assetsDir
        Remove-Item $genScript -Force -ErrorAction SilentlyContinue
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path (Join-Path $assetsDir "StoreLogo.png"))) {
            throw "Generazione Store Assets PNG fallita!"
        }
    } else {
        Write-Host "[1/3] Estrazione pacchetto MSIX sorgente ($SrcMsix)..." -ForegroundColor Yellow
        & $makeappx unpack /p $SrcMsix /d $WorkDir /o | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "makeappx unpack fallito!" }
        foreach ($oldMeta in @("AppxSignature.p7x", "AppxBlockMap.xml", "[Content_Types].xml", "AppxMetadata")) {
            $mp = Join-Path $WorkDir $oldMeta
            if (Test-Path $mp) { Remove-Item $mp -Recurse -Force }
        }
    }

    Write-Host "[2/3] Scrittura AppxManifest.xml ufficiale Microsoft Store ($StoreName | $StorePub | v$MsixVersion)..." -ForegroundColor Yellow
    $manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">

  <Identity
    Name="$StoreName"
    Publisher="$StorePub"
    Version="$MsixVersion"
    ProcessorArchitecture="x64" />

  <Properties>
    <DisplayName>BagBridge</DisplayName>
    <PublisherDisplayName>$StorePubDis</PublisherDisplayName>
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
        Description="By a photographer, for photographers — catalog-free GPU RAW developer, offline AI masking, USB tethering &amp; portable XMP DAM"
        BackgroundColor="#000000"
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
    [System.IO.File]::WriteAllText((Join-Path $WorkDir "AppxManifest.xml"), $manifestXml, (New-Object System.Text.UTF8Encoding($false)))

    Write-Host "[3/3] Impacchettamento MSIX Store (non firmato, pronto per Partner Center)..." -ForegroundColor Yellow
    if (Test-Path $OutMsix) { Remove-Item $OutMsix -Force }
    & $makeappx pack /d $WorkDir /p $OutMsix /o
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $OutMsix)) { throw "makeappx pack Store MSIX fallito!" }

    $mb = [math]::Round((Get-Item $OutMsix).Length / 1MB, 1)
    Write-Host ""
    Write-Host "[OK] Pacchetto Microsoft Store pronto ($mb MB):" -ForegroundColor Green
    Write-Host "     $OutMsix" -ForegroundColor Green
    Write-Host "     Caricalo direttamente in Microsoft Partner Center -> BagBridge -> Update -> Packages!" -ForegroundColor Cyan
}
finally {
    if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue }
}
