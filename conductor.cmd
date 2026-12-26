@echo off
setlocal
set "runner=node.exe"
if exist "%~dp0.council\node\node.exe" set "runner=%~dp0.council\node\node.exe"
if defined COUNCIL_NODE set "runner=%COUNCIL_NODE%"
"%runner%" "%~dp0scripts\conductor.mjs" %*
if errorlevel 1 (
  if "%~1"=="" pause
  exit /b 1
)
