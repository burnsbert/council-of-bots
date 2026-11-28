#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js (>= 22.13.0) is required but was not found on PATH. Install it from https://nodejs.org/ and re-run this script."
  exit 1
}

& node -e 'const [M=0,m=0]=process.versions.node.split(`.`).map(Number);if(M<22||(M===22&&m<13)){console.error(`Error: Node.js >= 22.13.0 is required (detected ${process.version}).`);process.exit(1)}'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$needsInstall = -not (Test-Path (Join-Path $PSScriptRoot "node_modules\.package-lock.json"))
if (-not $needsInstall) {
  $pkg = Get-Content (Join-Path $PSScriptRoot "package.json") -Raw | ConvertFrom-Json
  if ($pkg.dependencies) {
    foreach ($prop in $pkg.dependencies.PSObject.Properties) {
      $depPkg = Join-Path $PSScriptRoot ("node_modules\" + $prop.Name.Replace("/", "\") + "\package.json")
      if (-not (Test-Path $depPkg)) {
        $needsInstall = $true
        break
      }
    }
  }
}

if ($needsInstall) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Error "npm is required to install dependencies but was not found on PATH."
    exit 1
  }
  & node (Join-Path $PSScriptRoot "scripts\install.mjs") --yes
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

& node (Join-Path $PSScriptRoot "bin\council-of-bots.js") launch @args
exit $LASTEXITCODE
