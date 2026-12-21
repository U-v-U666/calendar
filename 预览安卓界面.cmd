@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if not errorlevel 1 (
  node scripts\preview-mobile.cjs --open
) else if exist "%~dp0node_modules\electron\dist\electron.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%~dp0node_modules\electron\dist\electron.exe" scripts\preview-mobile.cjs --open
) else (
  echo Please install Node.js 24 or newer, then run pnpm install.
  pause
  exit /b 1
)
if errorlevel 1 pause
