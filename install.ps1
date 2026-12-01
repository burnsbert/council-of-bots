#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

# Council runs on its own copy of Node.js in .council\node, so the Node.js on
# your PATH (if any) is never changed or required.
. (Join-Path $PSScriptRoot "scripts\ensure-node.ps1")
try { $node = Find-CouncilNode $PSScriptRoot } catch { Write-Host $_.Exception.Message -ForegroundColor Red; exit 1 }

& $node (Join-Path $PSScriptRoot "scripts\install.mjs") @args
exit $LASTEXITCODE
