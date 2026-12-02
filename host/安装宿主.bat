@echo off
rem Install the native messaging host for Edge/Chrome (no admin needed).
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_host.ps1"
echo.
pause
