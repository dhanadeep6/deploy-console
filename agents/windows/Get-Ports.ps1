# v2.2.1 - List TCP ports that are listening on this server (read-only).
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')
try {
    $ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique | Sort-Object)
    Save-Result $ParamsFile @{ ok = $true; ports = $ports; host = $env:COMPUTERNAME }
    exit 0
} catch {
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
