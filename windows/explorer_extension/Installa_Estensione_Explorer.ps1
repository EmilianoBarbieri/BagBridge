$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
Write-Host "=== Installazione Menu Contestuale «Etichetta BagBridge» in Esplora Risorse Windows ===" -ForegroundColor Cyan

$pyReal = $null
$candidates = @(
    "C:\Program Files\Blender Foundation\Blender 5.0\5.0\python\bin\python.exe"
)
$candidates += (Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python*\python.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
$candidates += (Get-Command python -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch 'WindowsApps' } | Select-Object -ExpandProperty Source)
foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { $pyReal = $c; break } }

if ($pyReal) {
    $appDir = (Resolve-Path "..\app").Path
    & $pyReal -c "import sys; sys.path.insert(0, r'$appDir'); from explorer_extension import install_explorer_extension; print(install_explorer_extension())"
    Write-Host "[OK] Estensione installata! Fai tasto destro su qualsiasi file o cartella -> Etichetta BagBridge (su Windows 11 anche in Mostra altre opzioni)." -ForegroundColor Green
} else {
    Write-Host "[INFO] Apri BagBridge.exe e clicca il pulsante '+ Menu Esplora Risorse' nella barra superiore." -ForegroundColor Yellow
}
