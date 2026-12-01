@echo off
rem Runs update.ps1 without changing PowerShell's execution policy. PowerShell 7
rem module paths break Windows PowerShell 5.1, so they are cleared first.
rem git can rewrite this file while it runs, and cmd reads it line by line,
rem so PowerShell and the exit share the last line.
setlocal
set "PSModulePath="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1" %* & exit /b
