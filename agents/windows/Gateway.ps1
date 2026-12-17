# v2.4 - Install / start / restart / status of the gateway of one backend target.
#   op = install | start : copy gateway.js, start it if not running (never restarts a running gateway)
#   op = restart         : recreate the gateway process (short interruption - use at a quiet time);
#                          required after the protocol (http/https) or the certificate files were changed
#   op = status          : return gateway status
#   op = checkcert       : validate certFile/keyFile (params, or the target) - valid, key matches, not expired
#   op = securecert      : restrict the folder of keyFile to SYSTEM + Administrators (used after the console copies a certificate)
# Target (target.json): protocol = 'http' | 'https', certFile, keyFile (full paths on THIS server).
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')
try {
    $P = Read-Params $ParamsFile
    Set-Pm2Home $P.pm2Home

    # Certificate operations do not need PM2 or a running gateway
    if ($P.op -eq 'checkcert') {
        $Tc = Read-TargetJson $P.deployRoot
        $cert = [string]$P.certFile
        $key = [string]$P.keyFile
        if (-not $cert -and $Tc) { $cert = [string]$Tc.certFile }
        if (-not $key -and $Tc) { $key = [string]$Tc.keyFile }
        $res = $null
        try { $res = Assert-Certificate $cert $key } catch { $res = @{ ok = $false; error = $_.Exception.Message } }
        Save-Result $ParamsFile @{ ok = $true; certificate = $res; server = $env:COMPUTERNAME }
        exit 0
    }
    if ($P.op -eq 'securecert') {
        $dir = Split-Path -Parent ([string]$P.keyFile)
        if (-not $dir -or -not (Test-Path -LiteralPath $dir -PathType Container)) { throw "Folder not found: $dir" }
        $global:LASTEXITCODE = 0
        $o = & icacls.exe $dir /inheritance:r /grant:r 'NT AUTHORITY\SYSTEM:(OI)(CI)F' 'BUILTIN\Administrators:(OI)(CI)F' 2>&1
        $code = $LASTEXITCODE
        $global:LASTEXITCODE = 0
        if ($code -ne 0) { throw "icacls failed (exit $code): $(($o | Out-String).Trim())" }
        Log "Permissions on $dir restricted to SYSTEM and Administrators"
        Save-Result $ParamsFile @{ ok = $true; folder = $dir }
        exit 0
    }

    Assert-Pm2
    $T = Read-TargetJson $P.deployRoot
    if (-not $T -or -not $T.gatewayPort) { throw "target.json with gatewayPort not found in $($P.deployRoot) - save the deploy target in the console first" }
    $gw = [int]$T.gatewayPort
    $bind = [string]$T.gatewayBind
    $state = Read-State $P.deployRoot
    $initial = 0
    if ($state -and $state.activePort) { $initial = [int]$state.activePort }
    $name = "$($P.processPrefix)-gateway"
    $scheme = Get-TargetScheme $T

    switch ($P.op) {
        'install' { Ensure-Gateway $P $gw $initial $bind | Out-Null }
        'start'   { Ensure-Gateway $P $gw $initial $bind | Out-Null }
        'restart' { Restart-Gateway $P $gw $initial $bind | Out-Null }
        default   { }
    }

    $st = Get-GatewayStatusSafe $gw $scheme
    if (-not $st) { $st = @{ running = $false; error = "not answering as $scheme on port $gw" } }
    $proc = Get-Pm2Process $name
    $pm2Status = 'not in PM2'
    if ($proc) { $pm2Status = $proc.pm2_env.status }
    Log "Gateway $name (PM2: $pm2Status) : $(($st | ConvertTo-Json -Compress))"
    Invoke-Cmd 'pm2 save --force' -AllowFail
    Save-Result $ParamsFile @{ ok = $true; gateway = $st; name = $name; port = $gw; protocol = $scheme; pm2Status = $pm2Status }
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
