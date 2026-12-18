$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$cer = Join-Path $PSScriptRoot "BagBridge_Windows_Cert.cer"
$msix = Join-Path $PSScriptRoot "BagBridge_Windows_11_v2.23.0_x64.msix"

Write-Host "=== Installazione BagBridge v2.23.0 (MSIX Windows 11) ===" -ForegroundColor Cyan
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
Write-Host "[2/2] Installazione pacchetto MSIX BagBridge v2.23.0..." -ForegroundColor Yellow
Add-AppxPackage -Path $msix -ForceApplicationShutdown
Write-Host ""
Write-Host "[OK] BagBridge v2.23.0 installato! Ora lo trovi nel Menu Start di Windows 11." -ForegroundColor Green
