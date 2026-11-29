# Installs showby on Windows, with no admin rights. Works in Windows PowerShell 5.1 and later.
#
#   irm https://raw.githubusercontent.com/tyrannyme/showby/main/scripts/install.ps1 | iex
#
# SHOWBY_VERSION      a release such as v0.1.0 (default: the latest release)
# SHOWBY_INSTALL_DIR  where to put showby.exe (default: %LOCALAPPDATA%\Programs\showby)

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $repo = 'tyrannyme/showby'

  # Throw rather than exit, so a failure does not close the window when run through iex.
  function Fail([string]$message) { throw "showby install: $message" }

  if ([Environment]::OSVersion.Platform -ne 'Win32NT') {
    Fail 'this script is for Windows. On Linux and macOS, use install.sh.'
  }

  $machine = $env:PROCESSOR_ARCHITEW6432
  if (-not $machine) { $machine = $env:PROCESSOR_ARCHITECTURE }
  switch ($machine) {
    'AMD64' { }
    'ARM64' { Write-Host 'This is an ARM64 machine; installing the x64 build, which Windows 11 runs under emulation.' }
    default { Fail "there is no showby binary for $machine processors. Binaries exist for x64." }
  }
  $asset = 'showby-windows-x64.exe'

  $version = $env:SHOWBY_VERSION
  if (-not $version -or $version -eq 'latest') {
    $version = 'latest'
    $base = "https://github.com/$repo/releases/latest/download"
  } else {
    if (-not $version.StartsWith('v')) { $version = "v$version" }
    $base = "https://github.com/$repo/releases/download/$version"
  }

  $dir = $env:SHOWBY_INSTALL_DIR
  if (-not $dir) { $dir = Join-Path $env:LOCALAPPDATA 'Programs\showby' }

  # Windows PowerShell 5.1 may not offer TLS 1.2 by default, and GitHub requires it.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("showby-" + [Guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Write-Host "Downloading $asset ($version)"
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$asset" -OutFile (Join-Path $tmp $asset)
      Invoke-WebRequest -UseBasicParsing -Uri "$base/checksums.txt" -OutFile (Join-Path $tmp 'checksums.txt')
    } catch {
      Fail "could not download from $base. Check that release $version exists and has a $asset file. ($($_.Exception.Message))"
    }

    $expected = $null
    foreach ($line in Get-Content (Join-Path $tmp 'checksums.txt')) {
      $parts = $line.Trim() -split '\s+'
      if ($parts.Count -eq 2 -and $parts[1] -eq $asset) { $expected = $parts[0].ToLowerInvariant() }
    }
    if (-not $expected) { Fail "checksums.txt has no line for $asset, so the download cannot be checked." }
    $actual = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $tmp $asset)).Hash.ToLowerInvariant()
    if ($actual -ne $expected) {
      Fail "the SHA-256 of $asset is $actual but checksums.txt says $expected. Nothing was installed; try again, and report it if it happens twice."
    }

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $target = Join-Path $dir 'showby.exe'
    try {
      Move-Item -Force -Path (Join-Path $tmp $asset) -Destination $target
    } catch {
      Fail "could not write $target. If showby is running, stop it and run this again."
    }
    Write-Host "Installed showby $version to $target"
  } finally {
    Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
  }

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $onPath = @(($userPath + ';' + $env:Path) -split ';' | Where-Object { $_.TrimEnd('\') -eq $dir.TrimEnd('\') }).Count -gt 0
  if ($onPath) {
    Write-Host 'Start it with: showby serve'
  } else {
    Write-Host ''
    Write-Host "$dir is not on your PATH. To add it for your user, run this once and open a new terminal:"
    Write-Host "  [Environment]::SetEnvironmentVariable('Path', `"$dir;`" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')"
    Write-Host "Until then, start it with: & '$target' serve"
  }
}
