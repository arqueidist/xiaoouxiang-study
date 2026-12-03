@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist logs mkdir logs
set "PYTHONUTF8=1"
set "PYTHONDONTWRITEBYTECODE=1"
call :run >>"logs\daily.log" 2>&1
set "exit_code=%ERRORLEVEL%"
popd
exit /b %exit_code%

:run
echo [%DATE% %TIME%] Starting Mond update
if not exist ".mond-venv\Scripts\python.exe" (
    echo Python not found in .mond-venv\Scripts.
    exit /b 1
)
".mond-venv\Scripts\python.exe" mond_crawler.py --graphql-only
if errorlevel 1 echo [%DATE% %TIME%] Mond source unavailable, continuing with the existing archive.
".mond-venv\Scripts\python.exe" feed_crawler.py
if errorlevel 1 exit /b %ERRORLEVEL%
".mond-venv\Scripts\python.exe" build_site.py
if errorlevel 1 exit /b %ERRORLEVEL%
echo [%DATE% %TIME%] Mond update complete
exit /b 0
