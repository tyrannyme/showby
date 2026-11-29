# Installs showby on Windows, with no admin rights and no questions. Works in Windows PowerShell 5.1 and later.
#
#   irm https://showby.tyranny.me/install.ps1 | iex
#
# SHOWBY_VERSION        a release such as v0.1.0 (default: the latest release)
# SHOWBY_INSTALL_DIR    where to put showby.exe (default: %LOCALAPPDATA%\Programs\showby)
# SHOWBY_DOWNLOAD_BASE  a folder URL holding the binaries and checksums.txt, in place of
#                       the GitHub release (for a mirror, or to test against a local copy)
#
# A failure throws one error saying why, so `powershell -c "irm … | iex"` exits 1.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $repo = 'tyrannyme/showby'

  # Throw rather than exit, so a failure does not close the window when run through iex.
  function Fail([string]$message) { throw "showby install failed: $message" }

  if ([Environment]::OSVersion.Platform -ne 'Win32NT') {
    Fail 'this script is for Windows. On Linux and macOS, run: curl -fsSL https://showby.tyranny.me/install.sh | sh'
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
  if ($env:SHOWBY_DOWNLOAD_BASE) { $base = $env:SHOWBY_DOWNLOAD_BASE.TrimEnd('/') }

  $dir = $env:SHOWBY_INSTALL_DIR
  if (-not $dir) { $dir = Join-Path $env:LOCALAPPDATA 'Programs\showby' }

  # Windows PowerShell 5.1 may not offer TLS 1.2 by default, and GitHub requires it.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("showby-" + [Guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  $target = Join-Path $dir 'showby.exe'
  try {
    Write-Host "Downloading $asset ($version) from $base"
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$asset" -OutFile (Join-Path $tmp $asset)
      Invoke-WebRequest -UseBasicParsing -Uri "$base/checksums.txt" -OutFile (Join-Path $tmp 'checksums.txt')
    } catch {
      Fail "could not download from $base ($($_.Exception.Message)). Check the network and any proxy, and that the $version release has a file called $asset."
    }

    $expected = $null
    foreach ($line in Get-Content (Join-Path $tmp 'checksums.txt')) {
      $parts = $line.Trim() -split '\s+'
      if ($parts.Count -eq 2 -and $parts[1] -eq $asset) { $expected = $parts[0].ToLowerInvariant() }
    }
    if (-not $expected) { Fail "checksums.txt has no line for $asset, so the download cannot be checked." }
    $actual = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $tmp $asset)).Hash.ToLowerInvariant()
    if ($actual -ne $expected) {
      Fail "the SHA-256 of the downloaded $asset is $actual, but checksums.txt says $expected. Nothing was installed. Do not run the download; report it at https://github.com/$repo/issues."
    }
    Write-Host 'Checked its SHA-256 against checksums.txt'

    try {
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
      Move-Item -Force -Path (Join-Path $tmp $asset) -Destination $target
    } catch {
      Fail "could not write $target. If showby is running, stop it (showby serve, or its window) and run this again; or set SHOWBY_INSTALL_DIR to a folder you can write."
    }
  } finally {
    Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
  }

  try {
    $installed = (& $target --version | Out-String).Trim()
  } catch {
    $installed = $null
  }
  if (-not $installed) {
    Fail "$target was installed but did not run. If Windows Defender or SmartScreen blocked it, allow it there (it is unsigned), then run: & '$target' --version"
  }
  Write-Host "Installed showby $installed to $target"

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $onPath = @(($userPath + ';' + $env:Path) -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -eq $dir.TrimEnd('\') }).Count -gt 0
  $inSession = @($env:Path -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -eq $dir.TrimEnd('\') }).Count -gt 0
  if ($inSession) {
    Write-Host 'Next: showby --version, then showby try'
  } else {
    if (-not $onPath) {
      Write-Host ''
      Write-Host "$dir is not on PATH. To put it there for new terminals, run this once:"
      Write-Host "  [Environment]::SetEnvironmentVariable('Path', `"$dir;`" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')"
    }
    Write-Host "Next, in this terminal: & '$target' --version, then & '$target' try"
  }
}
