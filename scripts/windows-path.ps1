# Checks, adds or removes one folder in the current user's PATH. Used by
# install.mjs on Windows.
#
# Input:  $env:COUNCIL_PATH_MODE (check, add or remove) and $env:COUNCIL_PATH_DIR.
# Output: present, absent, added or removed.
#
# It reads the raw registry value so entries such as %USERPROFILE%\bin keep
# their variables, and it only touches the user PATH, never the system one.
# Keep this file ASCII: Windows PowerShell 5.1 reads scripts without a BOM in
# the ANSI code page.
$ErrorActionPreference = 'Stop'
$mode = $env:COUNCIL_PATH_MODE
$dir = $env:COUNCIL_PATH_DIR.TrimEnd('\')
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $entries = @($raw -split ';' | Where-Object { $_ -ne '' })
  $others = @($entries | Where-Object { $_.TrimEnd('\') -ne $dir })
  $present = $others.Count -ne $entries.Count
  if ($mode -eq 'check') {
    if ($present) { 'present' } else { 'absent' }
    return
  }
  if ($mode -eq 'add') {
    $result = 'added'
    $new = @($dir) + $others
  } elseif ($mode -eq 'remove') {
    if (-not $present) { 'absent'; return }
    $result = 'removed'
    $new = $others
  } else {
    throw "Unknown mode: $mode"
  }
  $key.SetValue('Path', ($new -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
} finally {
  $key.Close()
}
# Changing any user variable through .NET announces the change to Windows, so
# terminals opened from now on see the new PATH.
[Environment]::SetEnvironmentVariable('COUNCIL_PATH_REFRESH', $null, 'User')
$result
