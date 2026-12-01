@echo off
rem Runs restart-server.ps1 without changing PowerShell's execution policy. PowerShell 7
rem module paths break Windows PowerShell 5.1, so they are cleared first.
setlocal
set "PSModulePath="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-server.ps1" %*
exit /b %ERRORLEVEL%
