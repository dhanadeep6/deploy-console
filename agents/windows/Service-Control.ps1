# Start / stop / restart PM2 processes, IIS app pools and IIS sites.
# kind: pm2 | apppool | site      op: start | stop | restart | recycle
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

try {
    $P = Read-Params $ParamsFile
    $name = [string]$P.name
    switch ($P.kind) {
        'pm2' {
            Set-Pm2Home $P.pm2Home
            if (-not (Get-Pm2Process $name)) { throw "PM2 process '$name' not found" }
            switch ($P.op) {
                'start'   { Invoke-Cmd "pm2 restart `"$name`" --update-env" }
                'restart' { Invoke-Cmd "pm2 restart `"$name`" --update-env" }
                'stop'    { Invoke-Cmd "pm2 stop `"$name`"" }
                default   { throw "Unsupported op $($P.op) for pm2" }
            }
            if ($P.op -ne 'stop' -and $P.healthPort) {
                Wait-Healthy -Port ([int]$P.healthPort) -Path $P.healthPath -TimeoutSec ([int]$(if ($P.healthTimeoutSec) { $P.healthTimeoutSec } else { 60 })) -Pm2Name $name
            }
            Invoke-Cmd 'pm2 save --force' -AllowFail
        }
        'apppool' {
            $verb = @{ start = 'start'; stop = 'stop'; recycle = 'recycle'; restart = 'recycle' }[$P.op]
            if (-not $verb) { throw "Unsupported op $($P.op) for app pool" }
            Invoke-Cmd "`"$script:AppCmd`" $verb apppool /apppool.name:`"$name`""
        }
        'site' {
            if ($P.op -eq 'restart') {
                Invoke-Cmd "`"$script:AppCmd`" stop site /site.name:`"$name`"" -AllowFail
                Invoke-Cmd "`"$script:AppCmd`" start site /site.name:`"$name`""
            } elseif ($P.op -in @('start', 'stop')) {
                Invoke-Cmd "`"$script:AppCmd`" $($P.op) site /site.name:`"$name`""
            } else { throw "Unsupported op $($P.op) for site" }
        }
        default { throw "Unknown kind '$($P.kind)'" }
    }
    Log "$($P.kind) '$name' $($P.op) done"
    Save-Result $ParamsFile @{ ok = $true }
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
