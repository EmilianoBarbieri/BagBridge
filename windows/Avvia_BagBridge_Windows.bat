@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

REM Avvia BagBridge v2.9.0 direttamente dai sorgenti sincronizzati (app\app.py)
REM con supporto GPU Sviluppo, AI ONNX (BiRefNet/SAM/SkySeg) e Ricerca Metadati EXIF!
set "PY_BIN="
if exist ".venv_win\Scripts\python.exe" set "PY_BIN=.venv_win\Scripts\python.exe"
if "%PY_BIN%"=="" (
    for /f "delims=" %%P in ('where python 2^>nul') do (
        echo %%P | findstr /i "WindowsApps" >nul
        if errorlevel 1 if "%PY_BIN%"=="" set "PY_BIN=%%P"
    )
)
if "%PY_BIN%"=="" if exist "C:\Program Files\Blender Foundation\Blender 5.0\5.0\python\bin\python.exe" (
    set "PY_BIN=C:\Program Files\Blender Foundation\Blender 5.0\5.0\python\bin\python.exe"
)

if not "%PY_BIN%"=="" (
    "%PY_BIN%" -c "import onnxruntime" 2>nul
    if errorlevel 1 (
        echo [INFO] Per accelerazione AI RTX 3070 su Windows esegui una volta: "%PY_BIN%" -m pip install onnxruntime-directml pillow rawpy
    )
    start "" "%PY_BIN%" "app\app.py" %*
    exit /b 0
)

if exist "BagBridge.exe" (
    start "" "BagBridge.exe" %*
    exit /b 0
)

echo [ERRORE] Python 3 non trovato. Installa Python 3.11+ oppure esegui build_exe_windows.ps1.
pause
exit /b 1
