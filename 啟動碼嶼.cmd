@echo off
setlocal
cd /d "%~dp0"
set "COOPLAND_FAKE="
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_RENDERER_URL="
set "npm_config_prefix=%~dp0.npm\global"
set "npm_config_cache=%~dp0.npm\cache"
set "npm_config_userconfig=%~dp0.npm\user.npmrc"
set "electron_config_cache=%~dp0.cache\electron"
set "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
set "npm_config_update_notifier=false"
set "npm_config_fund=false"
set "npm_config_audit=false"
node scripts\stale.cjs deps
if errorlevel 2 goto failed
if not errorlevel 1 goto checkbuild
if not exist node_modules\electron\dist\electron.exe goto install
node scripts\stale.cjs explain-deps
if errorlevel 1 goto failed
choice /c YN /n
if errorlevel 3 goto failed
if errorlevel 2 goto checkbuild
if not errorlevel 1 goto failed
:install
if exist package-lock.json (call npm.cmd ci --no-audit --no-fund) else (call npm.cmd install --no-audit --no-fund)
if errorlevel 1 goto failed
goto build
:checkbuild
node scripts\stale.cjs build
if errorlevel 2 goto failed
if not errorlevel 1 goto run
:build
call npm.cmd run build
if errorlevel 1 goto failed
:run
start "" "node_modules\electron\dist\electron.exe" .
exit /b
:failed
pause
exit /b 1
