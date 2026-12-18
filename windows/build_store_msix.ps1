<#
.SYNOPSIS
  Fast 1-click builder on ANY Windows 11 PC: creates the official Microsoft Store MSIX package
  (unsigned, exact Partner Center Identity & Publisher UUID) directly into TEST_APP/.
  Automatically downloads official Microsoft.Windows.SDK.BuildTools (makeappx.exe, 21 MB)
  if Windows SDK is not installed on this machine!
#>
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$Version     = "2.23.0"
$MsixVersion = "2.23.0.0"
$StoreName   = "EmilianoBarbieri.BagBridge"
$StorePub    = "CN=C6A6A43F-A3DB-4FEA-A8B4-955FEC459EAE"
$StorePubDis = "Emiliano Barbieri"

$SrcMsix = Join-Path $PSScriptRoot "BagBridge_Windows_11_v${Version}_x64.msix"
$OutDir  = (Join-Path $PSScriptRoot "dist")
if (-not (Test-Path $OutDir)) { $OutDir = $PSScriptRoot }
$OutMsix = Join-Path $OutDir "BagBridge_v${MsixVersion}_MicrosoftStore_x64.msix"

Write-Host "=== BagBridge v$MsixVersion — Creazione MSIX Ufficiale Microsoft Store ===" -ForegroundColor Cyan

if (-not (Test-Path $SrcMsix)) {
    throw "MSIX sorgente non trovato: $SrcMsix"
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
    Write-Host "[1/3] Estrazione pacchetto sorgente ($SrcMsix)..." -ForegroundColor Yellow
    & $makeappx unpack /p $SrcMsix /d $WorkDir /o | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "makeappx unpack fallito!" }

    # Rimuovi firma e metadata locali (Microsoft Store firma il pacchetto col certificato ufficiale Microsoft!)
    foreach ($oldMeta in @("AppxSignature.p7x", "AppxBlockMap.xml", "[Content_Types].xml", "AppxMetadata")) {
        $mp = Join-Path $WorkDir $oldMeta
        if (Test-Path $mp) { Remove-Item $mp -Recurse -Force }
    }

    Write-Host "[2/3] Scrittura AppxManifest.xml ufficiale Microsoft Store ($StoreName | $StorePub)..." -ForegroundColor Yellow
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
    Write-Host "     Caricalo direttamente in Microsoft Partner Center -> BagBridge -> Start submission -> Packages!" -ForegroundColor Cyan
}
finally {
    if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue }
}
