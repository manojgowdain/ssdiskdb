# Runs the conformance suites against a server. See conformance/run.mjs for the inputs.
#   $env:SSDISKDB_URL = "ssdiskdb://<key>@host:8971/<id>"; $env:SSDISKDB_API_KEY = "<key>"; .\conformance\run.ps1
#   .\conformance\run.ps1 -Local
param([switch]$Local)
$runner = Join-Path $PSScriptRoot "run.mjs"
if ($Local) { node $runner --local } else { node $runner }
exit $LASTEXITCODE
