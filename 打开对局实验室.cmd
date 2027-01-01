@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist ".venv\Scripts\python.exe" (
    echo Please run .\prepare.ps1 in PowerShell first.
    pause
    popd
    exit /b 1
)
".venv\Scripts\python.exe" -I -B -X utf8 -m weishu_env.viewer --open %*
set "result=%errorlevel%"
if not "%result%"=="0" pause
popd
exit /b %result%
