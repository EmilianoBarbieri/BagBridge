$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "=== Build BagBridge.exe Mono-Icona Portatile (Windows 11) ===" -ForegroundColor Cyan

$pyReal = $null
$candidates = @(
    "$PSScriptRoot\.venv_win\Scripts\python.exe",
    "C:\Program Files\Blender Foundation\Blender 5.0\5.0\python\bin\python.exe"
)
$candidates += (Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python*\python.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
$candidates += (Get-Command python -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch 'WindowsApps' } | Select-Object -ExpandProperty Source)

foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { $pyReal = $c; break }
}
if (-not $pyReal) { throw "Nessun Python 3 reale rilevato." }

$buildRoot = Join-Path $env:TEMP "bagbridge_win_build"
$venvDir = Join-Path $buildRoot "venv"
if (-not (Test-Path $venvDir)) {
    & $pyReal -m venv $venvDir
}

$vPy = Join-Path $venvDir "Scripts\python.exe"
$vPip = Join-Path $venvDir "Scripts\pip.exe"
$vPyInst = Join-Path $venvDir "Scripts\pyinstaller.exe"

& $vPy -m pip install --upgrade pip
& $vPip install pyinstaller pillow pillow-heif pypdfium2 rawpy onnxruntime-directml numpy

$icoArg = @()
if (Test-Path "$PSScriptRoot\BagBridge.ico") {
    $icoArg += @("--icon", "$PSScriptRoot\BagBridge.ico")
}
if (Test-Path "$PSScriptRoot\explorer_extension\BagLabelHelper.exe") {
    $icoArg += @("--add-data", "$PSScriptRoot\explorer_extension\BagLabelHelper.exe;.")
}

& $vPyInst `
    --noconfirm `
    --clean `
    --onefile `
    --windowed `
    --name "BagBridge" `
    @icoArg `
    --add-data "$PSScriptRoot\app\ui;ui" `
    --add-data "$PSScriptRoot\app\icc;icc" `
    --add-data "$PSScriptRoot\app\models;models" `
    --paths "$PSScriptRoot\app" `
    --collect-all "pillow_heif" `
    --collect-all "pypdfium2" `
    --collect-all "pypdfium2_raw" `
    --collect-all "rawpy" `
    --collect-all "onnxruntime" `
    --distpath "$PSScriptRoot" `
    --workpath "$buildRoot\work" `
    --specpath "$buildRoot\spec" `
    "$PSScriptRoot\app\app.py"

if ($LASTEXITCODE -ne 0 -or -not (Test-Path "$PSScriptRoot\BagBridge.exe")) {
    throw "PyInstaller fallito (exit code $LASTEXITCODE)."
}

Write-Host "[OK] BagBridge.exe mono-icona pronto in: $PSScriptRoot\BagBridge.exe" -ForegroundColor Green
