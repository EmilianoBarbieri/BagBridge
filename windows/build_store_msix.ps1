<#
.SYNOPSIS
  Fast 15-second converter on Windows 11: builds the official Microsoft Store MSIX package
  (unsigned, exact Partner Center Identity & Publisher UUID) directly into TEST_APP/.
  Reuses your existing BagBridge_Windows_11_v2.22.3_x64.msix (no Python re-download needed!).
#>
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$Version     = "2.22.3"
$MsixVersion = "2.22.3.0"
$StoreName   = "EmilianoBarbieri.BagBridge"
$StorePub    = "CN=C6A6A43F-A3DB-4FEA-A8B4-955FEC459EAE"
$StorePubDis = "Emiliano Barbieri"

$SrcMsix = Join-Path $PSScriptRoot "BagBridge_Windows_11_v${Version}_x64.msix"
$OutDir  = "O:\GDrive\_PROGETTI_ANTIGRAVITY\TEST_APP"
if (-not (Test-Path $OutDir)) { $OutDir = $PSScriptRoot }
$OutMsix = Join-Path $OutDir "BagBridge_v${MsixVersion}_MicrosoftStore_x64.msix"

Write-Host "=== BagBridge v$MsixVersion — Creazione MSIX Ufficiale Microsoft Store ===" -ForegroundColor Cyan

if (-not (Test-Path $SrcMsix)) {
    throw "MSIX sorgente non trovato: $SrcMsix. Esegui prima build_windows_packages.ps1."
}

$makeappx = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin" -Filter "makeappx.exe" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
if (-not $makeappx) {
    throw "Windows SDK x64 makeappx.exe non trovato! Installa Windows 11 SDK."
}

$WorkDir = Join-Path $env:TEMP "bagbridge_store_msix_stage"
if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

try {
    Write-Host "[1/3] Estrazione pacchetto sorgente ($SrcMsix)..." -ForegroundColor Yellow
    & $makeappx unpack /p $SrcMsix /d $WorkDir /o | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "makeappx unpack fallito!" }

    # Rimuovi eventuale firma/metadata di pacchettizzazione precedente (Microsoft Store ri-firma il pacchetto!)
    foreach ($oldMeta in @("AppxSignature.p7x", "AppxBlockMap.xml", "[Content_Types].xml", "AppxMetadata")) {
        $mp = Join-Path $WorkDir $oldMeta
        if (Test-Path $mp) { Remove-Item $mp -Recurse -Force }
    }

    Write-Host "[2/3] Scrittura AppxManifest.xml ufficiale Microsoft Store ($StoreName | $StorePub)..." -ForegroundColor Yellow
    $manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/uap"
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
    # Nota XML namespace corretto uap: http://schemas.microsoft.com/appx/manifest/uap/windows10
    $manifestXml = $manifestXml.Replace(
        'xmlns:uap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/uap"',
        'xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"'
    )
    [System.IO.File]::WriteAllText((Join-Path $WorkDir "AppxManifest.xml"), $manifestXml, (New-Object System.Text.UTF8Encoding($false)))

    Write-Host "[3/3] Impacchettamento MSIX Store (non firmato, pronto per Partner Center)..." -ForegroundColor Yellow
    if (Test-Path $OutMsix) { Remove-Item $OutMsix -Force }
    & $makeappx pack /d $WorkDir /p $OutMsix /o
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $OutMsix)) { throw "makeappx pack Store MSIX fallito!" }

    $mb = [math]::Round((Get-Item $OutMsix).Length / 1MB, 1)
    Write-Host ""
    Write-Host "[OK] Pacchetto Microsoft Store pronto ($mb MB):" -ForegroundColor Green
    Write-Host "     $OutMsix" -ForegroundColor Green
    Write-Host "     Caricalo direttamente in Microsoft Partner Center -> BagBridge -> Start submission -> Packages!" -ForegroundColor Cyan
}
finally {
    if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue }
}
