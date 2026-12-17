@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

REM 1. Preferenza assoluta: pacchetto integrato con CPython 3.11 standalone (zero dipendenze di sistema!)
if exist "BagBridge.exe" if exist "python\python.exe" (
    start "" "BagBridge.exe" %*
    exit /b 0
)

if exist "BagBridge_Portable\BagBridge.exe" (
    start "" "BagBridge_Portable\BagBridge.exe" %*
    exit /b 0
)

REM 2. Fallback: Python 3.11 standalone locale (es. Blender 5.0 o venv dedicato, MAI WindowsApps stub o Python 3.15 senza wheel!)
set "PY_BIN="
if exist ".venv_win\Scripts\python.exe" set "PY_BIN=.venv_win\Scripts\python.exe"
if "%PY_BIN%"=="" if exist "%TEMP%\bagbridge_win_standalone\python\python.exe" (
    set "PY_BIN=%TEMP%\bagbridge_win_standalone\python\python.exe"
)
if "%PY_BIN%"=="" if exist "C:\Program Files\Blender Foundation\Blender 5.0\5.0\python\bin\python.exe" (
    set "PY_BIN=C:\Program Files\Blender Foundation\Blender 5.0\5.0\python\bin\python.exe"
)

if not "%PY_BIN%"=="" (
    set "PYTHONNOUSERSITE=1"
    set "APP_BUNDLE_MODE=1"
    start "" "%PY_BIN%" -s "app\app.py" %*
    exit /b 0
)

echo [ERRORE] Runtime Python 3.11 integrato non trovato.
echo Avvia BagBridge dal pacchetto MSIX oppure dal pacchetto Standalone (BagBridge.exe).
pause
exit /b 1
