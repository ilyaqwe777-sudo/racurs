@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "process.exit(Number(process.versions.node.split('.')[0]) < 24 ? 1 : 0)"
if errorlevel 1 (
    echo Node.js 24 or newer is required.
    goto failed
)
if not exist "node_modules\.package-lock.json" (
    call npm.cmd ci --no-audit --no-fund
    if errorlevel 1 goto failed
)
call npm.cmd start
if errorlevel 1 goto failed
exit /b 0
:failed
pause
exit /b 1
