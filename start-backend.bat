@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Relay.ps1" -Action backend
exit /b %ERRORLEVEL%

