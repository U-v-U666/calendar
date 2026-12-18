@echo off
cd /d "%~dp0"
if exist "%~dp0release\Calender\Calender.exe" (
  start "" "%~dp0release\Calender\Calender.exe"
  exit /b 0
)
where pnpm >nul 2>nul
if errorlevel 1 (
  echo Please run release\Calender\Calender.exe, or install Node.js and pnpm first.
  pause
  exit /b 1
)
call pnpm start
