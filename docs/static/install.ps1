# SSDiskDB installer for Windows PowerShell
#
#   irm https://ssdiskdb.js.org/install.ps1 | iex
#
# Installs Node.js with winget if there is none, installs the ssdiskdb command,
# and runs the server hidden in the background, now and at every sign-in. It
# needs no administrator rights of its own. Running it again upgrades SSDiskDB
# and keeps your data and settings.
#
# Settings, as environment variables:
#   SSDISKDB_NO_SERVICE=1    only install the command, run nothing
#   SSDISKDB_VERSION=0.5.1   install this version instead of the latest 0.5
#   SSDISKDB_SERVICE_ARGS    options for 'ssdiskdb service install', such as "--port 9000"
#
# Windows PowerShell 5.1 reads a script without a byte order mark as ANSI, so
# this file stays plain ASCII.

function Install-SSDiskDB {
  $ErrorActionPreference = 'Stop'
  $minNode = [version]'20.19.0'
  $version = if ($env:SSDISKDB_VERSION) { $env:SSDISKDB_VERSION } else { '0.5' }
  $package = if ($env:SSDISKDB_PACKAGE) { $env:SSDISKDB_PACKAGE } else { "@manojgowdain/ssdiskdb@$version" }

  function Write-Step($text) { Write-Host "`n$text" -ForegroundColor Cyan }
  function Write-Done($text) { Write-Host "ok  $text" -ForegroundColor Green }
  function Find-Program($name) { Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 }
  function Update-Path {
    $env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path) | Where-Object { $_ }) -join ';'
  }
  # The .cmd files work whatever the script execution policy is; the .ps1 ones npm also writes may not.
  function Test-Service { [bool]((& ssdiskdb.cmd --help) -match '^\s*service ') }

  Write-Host 'SSDiskDB installer' -ForegroundColor White

  if (-not (Find-Program 'node.exe')) {
    if (-not (Find-Program 'winget.exe')) { throw 'Node.js is missing. Install it from https://nodejs.org/ and run this again.' }
    Write-Step 'Installing Node.js with winget'
    winget.exe install --id OpenJS.NodeJS.LTS --exact --accept-source-agreements --accept-package-agreements | Out-Host
    Update-Path
    if (-not (Find-Program 'node.exe')) { throw 'Node.js was installed but this window cannot see it yet. Open a new PowerShell window and run this again.' }
  }
  $node = (& node.exe -v).Trim()
  if ([version]($node.TrimStart('v') -replace '-.*$') -lt $minNode) { throw "SSDiskDB needs Node.js $minNode or newer, and this is $node. Upgrade it from https://nodejs.org/ and run this again." }
  Write-Done "Node.js $node"

  Write-Step 'Installing SSDiskDB'
  $prefix = (& npm.cmd prefix -g).Trim()
  if (($env:Path -split ';') -notcontains $prefix) { $env:Path = "$prefix;$env:Path" }
  if ((Find-Program 'ssdiskdb.cmd') -and (Test-Service)) {
    # Windows cannot replace files that a running server has open.
    & ssdiskdb.cmd service status | Out-Null
    if ($LASTEXITCODE -eq 0) {
      & ssdiskdb.cmd service stop | Out-Null
      Write-Done 'Stopped the running service for the upgrade'
    }
  }
  & npm.cmd install -g $package --no-fund --no-audit | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'npm could not install SSDiskDB. The reason is above.' }
  if (-not (Find-Program 'ssdiskdb.cmd')) { throw "npm finished, but the ssdiskdb command is missing from $prefix." }
  Write-Done (& ssdiskdb.cmd --version)

  if ($env:SSDISKDB_NO_SERVICE -eq '1') {
    Write-Host "`nStart it when you like:`n  ssdiskdb start             in this window`n  ssdiskdb service install   in the background, and at every sign-in"
  } elseif (-not (Test-Service)) {
    Write-Host "`nThis version cannot run in the background by itself. Start it with: ssdiskdb start" -ForegroundColor Yellow
  } else {
    Write-Step 'Starting SSDiskDB in the background'
    $options = @("$env:SSDISKDB_SERVICE_ARGS" -split '\s+' | Where-Object { $_ })
    & ssdiskdb.cmd service install @options | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'SSDiskDB is installed but did not start. Fix the problem above, then run: ssdiskdb service install' }
  }
  Write-Host "`nGuide: https://ssdiskdb.js.org/guides/how-to-install-ssdiskdb/"
}

# In a function, so that a download cut short runs nothing. An error ends the
# script, not the window it runs in.
try { Install-SSDiskDB } catch { Write-Host "`nerror  $($_.Exception.Message)" -ForegroundColor Red; $global:LASTEXITCODE = 1 }
