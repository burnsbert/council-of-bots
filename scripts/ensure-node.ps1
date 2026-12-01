# Dot-sourced by install.ps1, start.ps1 and restart-server.ps1.
#
# Find-CouncilNode ROOT returns the path of a Node.js that can run Council of
# Bots, meaning one with node:sqlite (Node 22.13 or newer). It prefers
# Council's own copy in ROOT\.council\node and downloads the version pinned in
# scripts\node-runtime.txt when that copy is missing or out of date. Without a
# download it falls back to the Node.js on PATH. Setting $env:COUNCIL_NODE to a
# node.exe path skips all of this.
#
# Keep this file ASCII: Windows PowerShell 5.1 reads scripts without a BOM in
# the ANSI code page.

function Test-CouncilNode([string]$Node) {
  if (-not $Node -or -not (Test-Path -LiteralPath $Node)) { return $false }
  # Windows PowerShell 5.1 stops on redirected native stderr under "Stop".
  $ErrorActionPreference = 'Continue'
  & $Node -e "require('node:sqlite')" 2>$null | Out-Null
  return $LASTEXITCODE -eq 0
}

function Get-CouncilNodeAsset([string]$Root) {
  $arch = $env:PROCESSOR_ARCHITEW6432
  if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  $platform = switch ($arch) { 'AMD64' { 'win-x64' } 'ARM64' { 'win-arm64' } default { '' } }
  if (-not $platform) { return $null }
  $manifest = Join-Path $Root 'scripts\node-runtime.txt'
  if (-not (Test-Path -LiteralPath $manifest)) { return $null }
  $line = Get-Content -LiteralPath $manifest | Where-Object { $_ -like "*-$platform.zip" } | Select-Object -First 1
  if (-not $line) { return $null }
  $sum, $file = $line -split '\s+'
  $name = $file -replace '\.zip$', ''
  $version = ($name -replace '^node-', '') -replace "-$platform$", ''
  return @{ Sum = $sum; File = $file; Name = $name; Version = $version }
}

function Install-CouncilNode([string]$Root, $Asset) {
  $council = Join-Path $Root '.council'
  $tmp = Join-Path $council 'download'
  $dest = Join-Path $council 'node'
  $old = Join-Path $council 'node.old'
  $ErrorActionPreference = 'Continue'
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null
  $url = "https://nodejs.org/dist/$($Asset.Version)/$($Asset.File)"
  Write-Host "Downloading Node.js $($Asset.Version) for Council of Bots..."
  # Work inside the download folder with relative names: tar.exe cannot open
  # absolute paths that contain characters outside the ANSI code page.
  Push-Location -LiteralPath $tmp
  try {
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    $downloaded = $false
    if (Test-Path -LiteralPath $curl) {
      & $curl -fL --progress-bar --retry 2 -o $Asset.File $url
      $downloaded = $LASTEXITCODE -eq 0
    }
    if (-not $downloaded) {
      # PowerShell's own download follows the Windows proxy settings, which
      # curl.exe ignores.
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $Asset.File -ErrorAction Stop
    }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Asset.File -ErrorAction Stop).Hash
    if ($actual -ne $Asset.Sum) { throw "The Node.js download failed its checksum check, so it was not used." }
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (Test-Path -LiteralPath $tar) {
      & $tar -xf $Asset.File
      if ($LASTEXITCODE -ne 0) { throw "Could not unpack the Node.js download." }
    } else {
      Expand-Archive -LiteralPath $Asset.File -DestinationPath . -Force -ErrorAction Stop
    }
    if (-not (Test-CouncilNode (Join-Path $tmp "$($Asset.Name)\node.exe"))) {
      throw "The downloaded Node.js does not run on this system."
    }
  } catch {
    Write-Warning $_.Exception.Message
    Pop-Location
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }
  Pop-Location

  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
  try {
    if (Test-Path -LiteralPath $dest) { Rename-Item -LiteralPath $dest -NewName 'node.old' -ErrorAction Stop }
    Move-Item -LiteralPath (Join-Path $tmp $Asset.Name) -Destination $dest -ErrorAction Stop
  } catch {
    Write-Warning "Could not replace $dest. If the Council server is running, stop it and run this script again. ($($_.Exception.Message))"
    if (-not (Test-Path -LiteralPath $dest) -and (Test-Path -LiteralPath $old)) { Rename-Item -LiteralPath $old -NewName 'node' }
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }
  Remove-Item -LiteralPath $tmp, $old -Recurse -Force -ErrorAction SilentlyContinue
  return $true
}

function Find-CouncilNode([string]$Root) {
  if ($env:COUNCIL_NODE) {
    if (Test-CouncilNode $env:COUNCIL_NODE) { return $env:COUNCIL_NODE }
    throw "COUNCIL_NODE ($env:COUNCIL_NODE) is not Node.js 22.13 or newer."
  }
  $own = Join-Path $Root '.council\node\node.exe'
  $asset = Get-CouncilNodeAsset $Root
  if ($asset) {
    $have = ''
    if (Test-Path -LiteralPath $own) { try { $have = & $own -v } catch { $have = '' } }
    if ($have -eq $asset.Version) { return $own }
    if (Install-CouncilNode $Root $asset) { return $own }
  }
  # An older copy from an earlier install still works while offline.
  if (Test-CouncilNode $own) { return $own }
  $system = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($system -and (Test-CouncilNode $system.Source)) {
    Write-Host "Using the Node.js on your PATH ($($system.Source))."
    return $system.Source
  }
  throw "Council of Bots needs Node.js 22.13 or newer. It could not download its own copy, and the Node.js on your PATH is missing or older. Install Node.js 22.13 or newer (24 recommended) from https://nodejs.org/ and run this script again."
}
