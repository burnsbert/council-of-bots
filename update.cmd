@echo off
rem Runs update.ps1 without changing PowerShell's execution policy. PowerShell 7
rem module paths break Windows PowerShell 5.1, so they are cleared first.
rem git can rewrite this file while it runs, and cmd reads it line by line,
rem so PowerShell and the exit share the last line. "if errorlevel" is read
rem when it runs, so it passes on update.ps1's exit code (0, 1 or 2).
setlocal
set "PSModulePath="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1" %* & if errorlevel 2 (exit /b 2) else if errorlevel 1 (exit /b 1) else exit /b 0
