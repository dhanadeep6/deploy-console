# v2.2 - Switch a component back to its previous slot (previous release is still on disk).
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

try {
    $P = Read-Params $ParamsFile
    $root = $P.deployRoot
    $T = Read-TargetJson $root

    if ($P.hostingMode -eq 'iis-static') {
        $urlPath = ''
        if ($T -and $T.urlPath -and $T.urlPath.Trim('/')) { $urlPath = '/' + $T.urlPath.Trim('/') }
        $vdirId = "$($P.siteName)$urlPath/"
        $currentPath = Get-CmdOutput "`"$script:AppCmd`" list vdir `"$vdirId`" /text:physicalPath"
        if (-not $currentPath) { throw "IIS path '$vdirId' not found" }
        $currentPath = [Environment]::ExpandEnvironmentVariables($currentPath.Trim()).TrimEnd('\')
        if ($currentPath -ieq (Join-Path $root 'blue')) { $cur = 'blue' }
        elseif ($currentPath -ieq (Join-Path $root 'green')) { $cur = 'green' }
        else { throw "IIS points to '$currentPath', which is not a blue/green slot - nothing to roll back to" }
        $prev = Get-OtherSlot $cur
        $prevDir = Join-Path $root $prev
        if (-not (Test-Path -LiteralPath (Join-Path $prevDir 'index.html')) -and
            -not (Test-Path -LiteralPath (Join-Path $prevDir '.deploy\release.json'))) { throw "Previous slot '$prev' has no release" }
        Invoke-Cmd "`"$script:AppCmd`" set vdir `"$vdirId`" /physicalPath:`"$prevDir`""
        Write-State $root ([ordered]@{ activeSlot = $prev; previousSlot = $cur; urlPath = $urlPath; rolledBackAt = (Get-Date).ToString('s') })
        Log "Rolled back $vdirId to $prev"
        Save-Result $ParamsFile @{ ok = $true; activeSlot = $prev; previousSlot = $cur; path = $prevDir }
        exit 0
    }

    Set-Pm2Home $P.pm2Home
    $state = Read-State $root
    if (-not $state -or -not $state.activeSlot) { throw "No state.json in $root - nothing to roll back" }
    $cur = $state.activeSlot
    $prev = Get-OtherSlot $cur
    $prevDir = Join-Path $root $prev
    $specFile = Join-Path $prevDir '.deploy\start.json'
    if (-not (Test-Path -LiteralPath $specFile)) { throw "Previous slot '$prev' has never been deployed" }
    $spec = Get-Content -LiteralPath $specFile -Raw | ConvertFrom-Json
    $prevName = $spec.name
    $curName = "$($P.processPrefix)-$cur"

    $proc = Get-Pm2Process $prevName
    if ($proc -and $proc.pm2_env.status -eq 'online') { Log "$prevName already online" }
    elseif ($proc) { Invoke-Cmd "pm2 restart `"$prevName`" --update-env" }
    else { Start-FromSpec $spec }
    Wait-Healthy -Port ([int]$spec.port) -Path $P.healthPath -TimeoutSec ([int]$P.healthTimeoutSec) -Pm2Name $prevName

    Switch-Traffic $P ([int]$spec.port)
    Write-State $root ([ordered]@{ activeSlot = $prev; activePort = [int]$spec.port; previousSlot = $cur; rolledBackAt = (Get-Date).ToString('s') })

    $drain = [int]$P.drainSeconds
    if ($drain -ge 0 -and (Get-Pm2Process $curName)) {
        Log "Draining $curName for $drain s"
        Start-Sleep -Seconds $drain
        Invoke-Cmd "pm2 stop `"$curName`"" -AllowFail
    }
    Invoke-Cmd 'pm2 save --force' -AllowFail
    Save-Result $ParamsFile @{ ok = $true; activeSlot = $prev; previousSlot = $cur; port = [int]$spec.port; process = $prevName }
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
