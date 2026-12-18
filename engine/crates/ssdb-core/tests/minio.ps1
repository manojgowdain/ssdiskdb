# Run the ignored integration test against a disposable, loopback-only container.
$ErrorActionPreference = 'Stop'
$previousPort = $env:SSDB_MINIO_PORT
$container = docker run --detach --rm --publish 127.0.0.1::9000 `
    --env MINIO_ROOT_USER=ssdb-test --env MINIO_ROOT_PASSWORD=local-fixture-only `
    --env MINIO_BROWSER=off minio/minio:RELEASE.2025-09-07T16-13-09Z server /data
if ($LASTEXITCODE -ne 0 -or !$container) { throw 'Could not start MinIO' }
try {
    $address = docker port $container 9000/tcp
    if ($address -notmatch '^127\.0\.0\.1:(\d+)$') { throw 'Expected a loopback port' }
    $env:SSDB_MINIO_PORT = $Matches[1]
    $ready = $false
    foreach ($attempt in 1..60) {
        try {
            $probe = Invoke-WebRequest "http://$address/minio/health/live" -UseBasicParsing -TimeoutSec 2
            if ($probe.StatusCode -eq 200) { $ready = $true; break }
        } catch {
            Start-Sleep -Seconds 1
        }
    }
    if (!$ready) { throw 'MinIO health check timed out' }
    cargo test --manifest-path "$PSScriptRoot/../Cargo.toml" --lib object_storage_minio -- --ignored
    if ($LASTEXITCODE -ne 0) { throw 'Object storage test failed' }
} finally {
    $env:SSDB_MINIO_PORT = $previousPort
    docker stop $container | Out-Null
}
