#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "scripts\ensure-node.ps1")
try { $node = Find-CouncilNode $PSScriptRoot } catch { Write-Host $_.Exception.Message -ForegroundColor Red; exit 1 }

& $node (Join-Path $PSScriptRoot "bin\council-of-bots.js") restart @args
exit $LASTEXITCODE
