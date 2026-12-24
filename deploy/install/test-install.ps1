# install.ps1 against a local release server, in a temporary folder (step 14.3).
#   ./test-install.ps1 -Releases http://127.0.0.1:18090 -Older 1.0.0-rc1 -Newer 1.0.0-rc2
# The server also has release 9.9.9 whose published checksum is wrong. Your PATH and data are not touched.
param([string]$Releases, [string]$Older, [string]$Newer)
$installer = Join-Path $PSScriptRoot 'install.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('ssdb-install-' + [guid]::NewGuid().ToString('N'))
$env:SSDISKDB_RELEASE_URL = $Releases; $env:SSDISKDB_NO_PATH = '1'; $env:SSDISKDB_VERSION = ''; $env:SSDISKDB_CLI = ''; $env:SSDISKDB_SERVICE = ''
$env:SSDISKDB_CONTEXTS_FILE = Join-Path $root 'contexts.json'
$script:fail = 0; $script:pass = 0
function Test-Step($label, $pattern, [scriptblock]$run) {
    $text = try { (& $run *>&1 | Out-String) } catch { "ERROR $($_.Exception.Message)" }
    if ($text -match $pattern) { $script:pass++; "PASS $label" } else { $script:fail++; "FAIL ${label}: $text" }
}
try {
    $env:SSDISKDB_INSTALL_ROOT = Join-Path $root 'cli'
    $exe = Join-Path $root 'cli\current\bin\ssdiskdb.exe'
    Test-Step 'cli: older release' "Installed SSDiskDB $Older" { & $installer -Cli -Version $Older }
    Test-Step 'cli: runs' "ssdiskdb $Older" { & $exe --version }
    Test-Step 'cli: no server came with it' 'False' { Test-Path (Join-Path $root 'cli\current\bin\ssdiskdb-server.exe') }
    Test-Step 'cli: contexts work' 'Saved prod' { & $exe context add prod --ssh me@example.com }
    Test-Step 'cli: run again to upgrade' "Installed SSDiskDB $Newer" { & $installer -Cli }
    Test-Step 'cli: the newer one runs' "ssdiskdb $Newer" { & $exe --version }
    Test-Step 'cli: the older one is kept' 'True' { Test-Path (Join-Path $root "cli\$Older\bin\ssdiskdb.exe") }
    Test-Step 'cli: wrong checksum installs nothing' 'ERROR.*published checksum' { & $installer -Cli -Version 9.9.9 }
    Test-Step 'cli: and changes nothing' "ssdiskdb $Newer" { & $exe --version }
    Test-Step 'cli: no download is left behind' '^\s*$' { Get-ChildItem (Join-Path $root 'cli') -Filter '.download-*' -Force }
    Test-Step 'cli: no such release' 'ERROR.*Cannot download' { & $installer -Cli -Version 8.8.8 }
    Test-Step 'cli and service together' 'ERROR.*cannot be used with' { & $installer -Cli -Service }
    $env:SSDISKDB_INSTALL_ROOT = Join-Path $root 'server'
    Test-Step 'server: through iex, as documented' "Installed SSDiskDB $Newer" { Get-Content $installer -Raw | Invoke-Expression }
    Test-Step 'server: all three programs' '^3\s*$' { @(Get-ChildItem (Join-Path $root 'server\current\bin') -Filter 'ssdiskdb*.exe').Count }
    Test-Step 'server: the engine runs' '--path' { & (Join-Path $root 'server\current\bin\ssdiskdb-server.exe') --help }
    Test-Step 'server: -Cli is refused' 'ERROR.*There is a server' { & $installer -Cli }
} finally {
    if ($root -like '*ssdb-install-*') { cmd /c rmdir /s /q "$root" }
}
"install.ps1: $($script:pass) passed, $($script:fail) failed"
exit $script:fail
