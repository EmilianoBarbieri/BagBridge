$ErrorActionPreference = "Stop"
Write-Host "=== Rimozione Menu Contestuale «Etichetta BagBridge» da Esplora Risorse Windows ===" -ForegroundColor Cyan
foreach ($k in @(
    "HKCU:\Software\Classes\*\shell\BagBridgeLabel",
    "HKCU:\Software\Classes\Directory\shell\BagBridgeLabel",
    "HKCU:\Software\Classes\Directory\Background\shell\BagBridgeLabel",
    "HKCU:\Software\Classes\lnkfile\shell\BagBridgeLabel",
    "HKCU:\Software\Classes\BagBridge.LabelMenu",
    "HKCU:\Software\Classes\BagBridge.LabelMenuBg"
)) {
    if (Test-Path -LiteralPath $k) {
        Remove-Item -LiteralPath $k -Recurse -Force
        Write-Host "[OK] Rimosso: $k" -ForegroundColor Green
    }
}
Write-Host "[DONE] Menu contestuale rimosso pulitamente." -ForegroundColor Cyan
