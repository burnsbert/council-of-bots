#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "scripts\ensure-node.ps1")
try { $node = Find-CouncilNode $PSScriptRoot } catch { Write-Host $_.Exception.Message -ForegroundColor Red; exit 1 }

$needsInstall = -not (Test-Path (Join-Path $PSScriptRoot "node_modules\.package-lock.json"))
if (-not (Test-Path (Join-Path $PSScriptRoot ".council\bin\council.cmd"))) { $needsInstall = $true }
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
  & $node (Join-Path $PSScriptRoot "scripts\install.mjs") --yes
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

& $node (Join-Path $PSScriptRoot "bin\council-of-bots.js") launch @args
exit $LASTEXITCODE
