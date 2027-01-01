@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist ".venv\Scripts\python.exe" (
    echo Run uv sync --frozen in this folder to enable the read-only monitor.
    pause
    popd
    exit /b 1
)
".venv\Scripts\python.exe" -I -B -X utf8 -m weishu_env.viewer --monitor-only --port 0 --open %*
set "result=%errorlevel%"
if not "%result%"=="0" pause
popd
exit /b %result%
