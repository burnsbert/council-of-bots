#!/usr/bin/env pwsh
# Updates Council of Bots: pulls the latest code, reinstalls without asking
# (keeping your port and PATH choice) and restarts the server if it was
# running. Usage: .\update.cmd [--yes]
#
# PowerShell reads this whole file before running it, so git rewriting it
# mid-run is safe. Keep this file ASCII: Windows PowerShell 5.1 reads scripts
# without a BOM in the ANSI code page.
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

$yes = $false
foreach ($arg in $args) {
  if ($arg -eq "--yes" -or $arg -eq "-y") { $yes = $true }
  else { Write-Host "Usage: .\update.cmd [--yes]"; exit 2 }
}

function Fail([string]$Message) {
  Write-Host "Error: $Message" -ForegroundColor Red
  exit 1
}
function Get-CouncilVersion {
  (Get-Content -Raw -LiteralPath (Join-Path $root "package.json") | ConvertFrom-Json).version
}
# Runs git in the Council folder. Windows PowerShell 5.1 stops on native
# stderr under "Stop", and git reports progress there.
function Invoke-Git {
  $ErrorActionPreference = "Continue"
  & git -C $root @args
}
function Test-CouncilRunning([string]$Council) {
  if (-not (Test-Path -LiteralPath $Council)) { return $false }
  $ErrorActionPreference = "Continue"
  $status = & $Council status 2>$null
  return [bool]($status -match "running at")
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail "git is needed to update Council of Bots." }
$upstream = Invoke-Git rev-parse --abbrev-ref --symbolic-full-name "@{u}" 2>$null
if ($LASTEXITCODE -ne 0 -or -not $upstream) {
  Fail "this copy isn't on a branch that tracks the online repository, so there is nothing to update from."
}

Write-Host "Checking for updates..."
Invoke-Git fetch --quiet
if ($LASTEXITCODE -ne 0) { Fail "could not reach the repository to check for updates." }
$head = Invoke-Git rev-parse HEAD
$remote = Invoke-Git rev-parse "@{u}"
if ($head -eq $remote) {
  Write-Host "Council of Bots is already up to date (version $(Get-CouncilVersion))."
  exit 0
}
Invoke-Git merge-base --is-ancestor HEAD "@{u}"
if ($LASTEXITCODE -ne 0) {
  Fail "this copy has commits that aren't on $upstream, so it can't be updated automatically. Update it with git yourself."
}

$council = Join-Path $root ".council\bin\council.cmd"
$wasRunning = Test-CouncilRunning $council
if ($wasRunning -and -not $yes) {
  if ([Console]::IsInputRedirected) {
    Write-Host "Council of Bots is running. Run .\update.cmd --yes to restart it as part of the update."
    exit 1
  }
  $answer = Read-Host "Council of Bots is running. Updating restarts it, which ends agents in active conversations. Continue? [y/N]"
  if ($answer -notmatch "^(y|yes)$") {
    Write-Host "Update cancelled. Nothing was changed."
    exit 1
  }
}

$oldVersion = Get-CouncilVersion
Invoke-Git merge --ff-only --quiet "@{u}"
if ($LASTEXITCODE -ne 0) {
  Fail "git could not apply the update, usually because of local changes to the same files. Nothing else was changed."
}
if ($wasRunning) {
  Write-Host "Stopping Council of Bots..."
  & $council stop | Out-Null
}
& (Join-Path $root "install.ps1") --yes --no-path
if ($LASTEXITCODE -ne 0) {
  Fail "the code was updated, but reinstalling failed (see above). Fix the problem, then run .\install.cmd."
}
$newVersion = Get-CouncilVersion
Write-Host ""
if ($wasRunning) {
  & $council start
  Write-Host "Council of Bots updated from $oldVersion to $newVersion and restarted."
} elseif (Test-CouncilRunning $council) {
  Write-Host "Council of Bots updated from $oldVersion to $newVersion. It is still running the previous version; restart it with: council restart"
} else {
  Write-Host "Council of Bots updated from $oldVersion to $newVersion. Start it with: council"
}
exit 0
