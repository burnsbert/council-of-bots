#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js (>= 22.13.0) is required but was not found on PATH. Install it from https://nodejs.org/ and re-run this script."
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Error "npm is required but was not found on PATH."
  exit 1
}

& node (Join-Path $PSScriptRoot "scripts\install.mjs") @args
exit $LASTEXITCODE
