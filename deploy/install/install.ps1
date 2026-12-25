# SSDiskDB installer for Windows (PowerShell 5.1 or newer).
#
#   irm https://ssdiskdb.js.org/install.ps1 | iex                                       # engine, dashboard and CLI
#   & ([scriptblock]::Create((irm https://ssdiskdb.js.org/install.ps1))) -Cli           # only the CLI, to work with servers elsewhere
#   & ([scriptblock]::Create((irm https://ssdiskdb.js.org/install.ps1))) -Service       # also run it in the background
#
# Running it again upgrades and keeps your data and settings. The same choices as environment
# variables: SSDISKDB_CLI=1, SSDISKDB_SERVICE=1, SSDISKDB_VERSION=1.0.0; also SSDISKDB_INSTALL_ROOT,
# SSDISKDB_RELEASE_URL and SSDISKDB_NO_PATH=1 (leave the PATH of your account alone).
param([switch]$Cli, [switch]$Service, [string]$Version = $env:SSDISKDB_VERSION)

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue' # the progress bar makes downloads many times slower
    if ($env:SSDISKDB_CLI -eq '1') { $Cli = $true }
    if ($env:SSDISKDB_SERVICE -eq '1') { $Service = $true }
    if ($Cli -and $Service) { throw '-Cli installs no server, so it cannot be used with -Service' }
    $Version = "$Version".TrimStart('v')
    if ($Version -like '0.*') { throw "SSDiskDB $Version is an npm package: npm install -g @manojgowdain/ssdiskdb@$Version" }
    if ($Version -and $Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$') { throw "$Version is not a release" }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    # Only x86_64 is built; Windows on ARM runs it too.
    $platform = 'windows-x86_64'
    $root = if ($env:SSDISKDB_INSTALL_ROOT) { $env:SSDISKDB_INSTALL_ROOT } else { Join-Path $env:LOCALAPPDATA 'ssdiskdb' }
    $releases = if ($env:SSDISKDB_RELEASE_URL) { $env:SSDISKDB_RELEASE_URL.TrimEnd('/') } else { 'https://github.com/manojgowdain/ssdiskdb/releases' }
    $current = Join-Path $root 'current'
    if ($Cli -and (Test-Path (Join-Path $current 'bin\ssdiskdb-server.exe'))) {
        throw "There is a server in $root, and its CLI with it. Run the installer without -Cli to update it."
    }

    New-Item -ItemType Directory -Force $root | Out-Null
    $work = Join-Path $root ('.download-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $work | Out-Null
    try {
        $from = if ($Version) { "$releases/download/v$Version" } else { "$releases/latest/download" }
        $sums = Join-Path $work 'SHA256SUMS'
        try { Invoke-WebRequest -UseBasicParsing "$from/SHA256SUMS" -OutFile $sums }
        catch { throw "Cannot download the list of files from $from/SHA256SUMS: $($_.Exception.Message)" }
        $kind = if ($Cli) { 'ssdiskdb-cli' } else { 'ssdiskdb' }
        $found = $null
        foreach ($line in Get-Content $sums) {
            if ($line -match "^([0-9a-f]{64}) [ *]($kind-([0-9][0-9A-Za-z.-]*)-$platform\.zip)$") { $found = $Matches; break }
        }
        if (-not $found) { throw "This release has no $kind for $platform" }
        $file = $found[2]; $release = $found[3]
        if ($Version -and $Version -ne $release) { throw "Expected $Version, but the release lists $release" }

        $target = Join-Path $root $release
        if (Test-Path (Join-Path $target 'VERSION')) {
            Write-Host "SSDiskDB $release is already in $root."
            if (-not $Cli -and -not (Test-Path (Join-Path $target 'bin\ssdiskdb-server.exe'))) { throw "$target holds only the CLI: delete that folder and run the installer again" }
        } else {
            Write-Host "Downloading $file"
            $zip = Join-Path $work $file
            Invoke-WebRequest -UseBasicParsing "$releases/download/v$release/$file" -OutFile $zip
            if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $found[1]) { throw "$file does not have the published checksum; nothing was installed" }
            Expand-Archive $zip (Join-Path $work 'unpacked')
            $unpacked = Join-Path $work "unpacked\$kind-$release-$platform"
            if ((Get-Content (Join-Path $unpacked 'VERSION') -TotalCount 1) -ne $release) { throw "$file does not hold version $release; nothing was installed" }
        }

        # SSDiskDB 0.x, the npm package: stop its service and copy its data before 1.0 opens it.
        # Both versions keep it in the same folder, and the format is the same.
        $old = $null; $oldService = $null
        $oldHome = if ($env:SSDISKDB_HOME) { $env:SSDISKDB_HOME } else { Join-Path $env:USERPROFILE '.ssdiskdb' }
        $oldData = if ($env:SSDISKDB_DATA_DIR) { $env:SSDISKDB_DATA_DIR } else { Join-Path $oldHome 'data' }
        $definition = Join-Path $oldHome 'services\ssdiskdb.json'
        if (-not $Cli) {
            if (Test-Path $definition) {
                $oldService = Get-Content $definition -Raw -Encoding UTF8 | ConvertFrom-Json
                $old = @($oldService.node, $oldService.cli); $oldData = $oldService.dataPath
            } else {
                $command = Get-Command ssdiskdb.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($command) { $old = @($command.Source) }
            }
        }
        if ($old -and -not (Test-Path (Join-Path $current 'bin\ssdiskdb-server.exe'))) {
            Write-Host "Found SSDiskDB 0.x ($($old[-1]))."
            if ($oldService) {
                & $old[0] $old[1] service stop | Out-Host
                if ($LASTEXITCODE) { throw 'Cannot stop the 0.x service; nothing was installed' }
            }
            if (Test-Path (Join-Path $oldData 'CURRENT')) {
                $port = if ($oldService) { $oldService.port } else { 8971 }
                $answers = try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/health" -TimeoutSec 5 | Out-Null; $true } catch { $false }
                if ($answers) { throw "A server still answers on port $port. Stop it (Ctrl+C where 'ssdiskdb start' runs), then run this again; nothing was installed" }
                $backup = Join-Path $oldHome ('backups\pre-1.0-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
                New-Item -ItemType Directory -Force (Split-Path $backup) | Out-Null
                Copy-Item -LiteralPath $oldData $backup -Recurse
                if ($oldService) { Copy-Item -LiteralPath (Split-Path $definition) "$backup-service" -Recurse }
                Write-Host "Copied its data to $backup"
            }
        }
        if (-not (Test-Path (Join-Path $target 'VERSION'))) { Move-Item $unpacked $target }

        # 'current' is a junction to the active version: it needs no administrator, and PATH stays the same.
        # Deleting a junction this way never touches the folder it points to.
        if (Test-Path $current) {
            $item = Get-Item $current -Force
            if ($item.LinkType -ne 'Junction') { throw "$current is not a link made by this installer" }
            $before = Split-Path -Leaf @($item.Target)[0]
            # A running service goes on with the old version until it is restarted.
            if ($Service -and $before -ne $release) { try { & (Join-Path $current 'bin\ssdiskdb.exe') service stop 2>&1 | Out-Null } catch {} }
            if ($before -ne $release) { Set-Content (Join-Path $root 'previous') $before }
            $item.Delete()
        }
        New-Item -ItemType Junction -Path $current -Target $target | Out-Null
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }

    $bin = Join-Path $current 'bin'
    if ($env:SSDISKDB_NO_PATH -ne '1') {
        $path = [Environment]::GetEnvironmentVariable('Path', 'User')
        if (($path -split ';') -notcontains $bin) {
            # In front of the npm folder when 0.x is there, so that 'ssdiskdb' means 1.0.
            $path = if ($old) { "$bin;$path" } else { "$path".TrimEnd(';') + ";$bin" }
            [Environment]::SetEnvironmentVariable('Path', $path.Trim(';'), 'User')
            Write-Host "Added $bin to your PATH: open a new terminal to use it."
        }
    }
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$bin;$env:Path" }
    Write-Host "Installed SSDiskDB $release in $root"

    if ($Cli) {
        Write-Host "`nSave a server, then use it:"
        Write-Host '  ssdiskdb context add prod --ssh user@your-server             # everything, through SSH'
        Write-Host '  ssdiskdb context add app ssdiskdb://<api-key>@<host>/<app>   # data only, with an app''s key'
        Write-Host '  ssdiskdb info'
    } elseif ($Service) {
        if ($oldService) {
            # 0.x must not come back at the next sign-in and take the ports.
            & $old[0] $old[1] service uninstall | Out-Host
            if ($LASTEXITCODE) { throw "Cannot remove the 0.x service. 1.0 is in $root" }
        }
        $from = if ($old -and (Test-Path (Join-Path $oldData 'CURRENT'))) { @('--from', $oldData) } else { @() }
        & (Join-Path $bin 'ssdiskdb.exe') service install @from
        if ($LASTEXITCODE) { throw 'The background service could not be installed; the programs are in place' }
    } else {
        $start = 'ssdiskdb start'
        if ($old -and $oldData -ne (Join-Path $env:USERPROFILE '.ssdiskdb\data')) { $start += " --path `"$oldData`"" }
        Write-Host "`nStart it with: $start"
    }
    if ($old) {
        Write-Host "`nSSDiskDB 0.x stays installed. To go back to it: stop 1.0 ('ssdiskdb service uninstall'), delete $root, then:"
        Write-Host "  & `"$($old -join '" "')`" service install --path `"$oldData`""
    }
}
