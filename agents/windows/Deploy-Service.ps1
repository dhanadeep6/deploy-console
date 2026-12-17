# v2.5 - Blue/green deploy of a Node.js or Python service under PM2, zero downtime.
#   <deployRoot>\blue (BluePort)  <deployRoot>\green (GreenPort)  <deployRoot>\shared (.env ...)
#   <deployRoot>\gateway (gateway.js + active-port.txt)  <deployRoot>\target.json (gateway port, workers, protocol)
# Flow: check PM2 -> ensure gateway -> clear idle slot -> copy -> install -> start idle slot
#       -> health check -> switch gateway -> drain old slot (DrainSeconds, default 60) -> stop old slot.
# Anything failing before the switch leaves the live slot untouched and removes the new slot.
# Every line is also written to <AgentRoot>\logs\Deploy-Service-<job>-<time>.log on the target server.
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

function Install-Dependencies($P, [string]$Dir) {
    if ($P.runtime -eq 'python') {
        $py = $P.pythonExe
        if (-not $py) { $py = 'python' }
        $venvDir = Join-Path $Dir '.venv'
        $venvPy = Join-Path $venvDir 'Scripts\python.exe'
        $req = Join-Path $Dir 'requirements.txt'

        # a venv that exists but cannot run is rebuilt (the deploy keeps .venv between releases)
        if (Test-Path -LiteralPath $venvPy) {
            $probe = Invoke-CmdCapture ('"' + $venvPy + '" --version')
            if ($probe.code -ne 0) {
                Log "The existing virtual environment does not run - rebuilding it"
                Remove-Item -LiteralPath $venvDir -Recurse -Force -ErrorAction Stop
            }
        }
        $snap = Get-EnvSnapshot @('TEMP', 'TMP', 'PIP_CACHE_DIR', 'PIP_NO_INPUT', 'PIP_DISABLE_PIP_VERSION_CHECK', 'PYTHONIOENCODING', 'PYTHONUTF8')
        try {
            Set-PythonBuildEnv
            if (-not (Test-Path -LiteralPath $venvPy)) { Invoke-Cmd ('"' + $py + '" -m venv .venv') $Dir }
            $env:VIRTUAL_ENV = $venvDir
            $env:Path = (Join-Path $Dir '.venv\Scripts') + ';' + $env:Path
            if ($P.installCommand) {
                Invoke-Cmd $P.installCommand $Dir
            } elseif (Test-Path -LiteralPath $req) {
                if (Test-RequirementsSatisfied $venvPy $req) {
                    Log "All requirements are already installed in this environment - skipping pip install"
                } else {
                    Install-PipRequirements $venvPy $Dir $req
                }
            } else {
                Log "No requirements.txt - skipping pip install"
            }
        } finally {
            Restore-EnvSnapshot $snap
        }
    } else {
        if ($P.installCommand) { Invoke-Cmd $P.installCommand $Dir }
        elseif (Test-Path -LiteralPath (Join-Path $Dir 'package-lock.json')) { Invoke-Cmd 'npm ci --omit=dev --no-audit --no-fund' $Dir }
        elseif (Test-Path -LiteralPath (Join-Path $Dir 'package.json')) { Invoke-Cmd 'npm install --omit=dev --no-audit --no-fund' $Dir }
    }
}

# Builds the pm2 start command line for a slot and stores it in <slot>\.deploy\start.json (used by rollback)
function Get-StartSpec($P, [string]$Dir, [string]$Slot, [int]$Port, [int]$Workers) {
    $name = "$($P.processPrefix)-$Slot"
    $args2 = Expand-Template $P.startArgs $Port $Slot
    if ($P.runtime -eq 'python') {
        $exe = Join-Path $Dir '.venv\Scripts\python.exe'
        $tail = (@($P.entryPoint, $args2) | Where-Object { $_ }) -join ' '
        if (-not $tail) { throw "Python component needs EntryPoint (e.g. app.py) or StartArgs (e.g. -m uvicorn main:app --port {port})" }
        $cmd = "pm2 start `"$exe`" --name `"$name`" --cwd `"$Dir`" --interpreter none --time -- $tail"
    } else {
        $entry = $P.entryPoint
        if (-not $entry) { $entry = 'server.js' }
        $cmd = "pm2 start `"$entry`" --name `"$name`" --cwd `"$Dir`" --time"
        if ($Workers -gt 1) { $cmd += " -i $Workers" }
        if ($args2) { $cmd += " -- $args2" }
    }
    # fleet-V30-GO-START - Go: run the compiled executable directly (no interpreter)
    if ($P.runtime -eq 'go') {
        $goExe = [string]$P.entryPoint
        if (-not $goExe) { throw "Go component needs EntryPoint = the built executable, e.g. app.exe" }
        if (-not [System.IO.Path]::IsPathRooted($goExe)) { $goExe = Join-Path $Dir $goExe }
        if (-not (Test-Path -LiteralPath $goExe)) { throw "Go executable not found in the release: $goExe (check BuildCommand / BuildOutputDir)" }
        $cmd = "pm2 start `"$goExe`" --name `"$name`" --cwd `"$Dir`" --interpreter none --time"
        if ($args2) { $cmd += " -- $args2" }
    }
    # fleet-V30-GO-END
    $envVars = [ordered]@{ PORT = "$Port"; DEPLOY_SLOT = $Slot }
    if ($P.envVars) { foreach ($prop in $P.envVars.PSObject.Properties) { $envVars[$prop.Name] = (Expand-Template ([string]$prop.Value) $Port $Slot) } }
    $spec = [ordered]@{ name = $name; cmd = $cmd; cwd = $Dir; port = $Port; workers = $Workers; env = $envVars }
    Ensure-Dir (Join-Path $Dir '.deploy')
    [System.IO.File]::WriteAllText((Join-Path $Dir '.deploy\start.json'), ($spec | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
    return $spec
}

function Get-SlotPort($P, [string]$Slot) {
    if ($Slot -eq 'blue') { return [int]$P.bluePort }
    return [int]$P.greenPort
}

try {
    $P = Read-Params $ParamsFile
    Set-Pm2Home $P.pm2Home
    Assert-Pm2

    $root = $P.deployRoot
    foreach ($d in @($root, (Join-Path $root 'blue'), (Join-Path $root 'green'), (Join-Path $root 'shared'))) { Ensure-Dir $d }
    $T = Read-TargetJson $root
    $workers = 1
    if ($T -and $T.workers) {
        $workers = [int]$T.workers
        if ($workers -lt 1) { $workers = 1 }
        if ($workers -gt 16) { $workers = 16 }
    }
    if ($P.runtime -eq 'python' -and $workers -gt 1) { Log "Workers > 1 is applied to Node only; for Python set workers in StartArgs (e.g. --workers 2)"; $workers = 1 }

    # 1. slots
    $state = Read-State $root
    $activeSlot = $null
    if ($state) { $activeSlot = $state.activeSlot }
    if ($activeSlot) { $newSlot = Get-OtherSlot $activeSlot } else { $newSlot = 'blue' }
    $newPort = Get-SlotPort $P $newSlot
    $newDir  = Join-Path $root $newSlot
    $newName = "$($P.processPrefix)-$newSlot"
    $activeDir = $null
    $activeName = $null
    $activePort = 0
    $liveText = 'none (first deploy)'
    if ($activeSlot) {
        $activeDir  = Join-Path $root $activeSlot
        $activeName = "$($P.processPrefix)-$activeSlot"
        if ($state.activePort) { $activePort = [int]$state.activePort } else { $activePort = Get-SlotPort $P $activeSlot }
        $liveText = "$activeSlot on port $activePort"
    }
    Log "Live slot: $liveText  ->  new slot: $newSlot on port $newPort"

    # 2. gateway first - if it cannot run, stop here before any slot is touched
    if ($P.switchMode -eq 'gateway') {
        if (-not $T -or -not $T.gatewayPort) { throw "Gateway port not configured - save the deploy target in the console (writes target.json)" }
        Log "Mode: gateway $(Get-TargetScheme $T) :$($T.gatewayPort)  workers per slot: $workers  drain: $($P.drainSeconds)s"
        Ensure-Gateway $P ([int]$T.gatewayPort) $activePort ([string]$T.gatewayBind) | Out-Null
    }

    # 3. clear the idle slot completely (PM2 entry + leftover python child)
    Remove-Pm2Slot $newName $newPort $newDir
    if (Test-PortListening $newPort) {
        throw "Port $newPort is still in use by $(Get-PortOwnerText $newPort) - it is not a $newSlot process of this app; free it or change the $newSlot port"
    }

    # 4. copy + shared files
    Invoke-Robocopy -Source $P.incomingPath -Dest $newDir -Mirror -ExcludeDirs @('node_modules', '.venv')
    Sync-SharedFiles -DeployRoot $root -ActiveDir $activeDir -NewDir $newDir -Names $P.sharedFiles

    # 5. dependencies
    Install-Dependencies $P $newDir

    # 6. start + health (directly on the new port, before any traffic reaches it)
    $spec = Get-StartSpec $P $newDir $newSlot $newPort $workers
    Start-FromSpec $spec
    try {
        Wait-Healthy -Port $newPort -Path $P.healthPath -TimeoutSec ([int]$P.healthTimeoutSec) -Pm2Name $newName
    } catch {
        Log "New release is not healthy - last log lines:"
        Show-Pm2LogTail $newName 40
        Remove-Pm2Slot $newName $newPort $newDir
        throw "Deployment aborted, live slot untouched: $($_.Exception.Message)"
    }

    # 7. switch traffic (gateway verifies itself and restores the old port on failure)
    try {
        Switch-Traffic $P $newPort
    } catch {
        Remove-Pm2Slot $newName $newPort $newDir
        throw "Traffic switch failed, live slot untouched: $($_.Exception.Message)"
    }
    $newState = [ordered]@{ activeSlot = $newSlot; activePort = $newPort; previousSlot = $activeSlot; release = $P.release; switchedAt = (Get-Date).ToString('s') }
    Write-State $root $newState
    Log "Live slot is now $newSlot (port $newPort)"

    # 8. drain: old slot keeps serving the requests it already has, then stops (kept in PM2 for rollback)
    if ($activeName) {
        $drain = [int]$P.drainSeconds
        if ($drain -lt 0) {
            Log "Old slot $activeName kept running (DrainSeconds = -1)"
        } else {
            if (Get-Pm2Process $activeName) {
                Log "Draining old slot $activeName for $drain s (in-flight requests finish there)"
                Start-Sleep -Seconds $drain
                Invoke-Cmd "pm2 stop `"$activeName`"" -AllowFail
            }
            Stop-SlotProcesses -Port $activePort -Dir $activeDir
        }
    }
    Invoke-Cmd 'pm2 save --force' -AllowFail

    Save-Result $ParamsFile @{ ok = $true; activeSlot = $newSlot; previousSlot = $activeSlot; port = $newPort; process = $newName; workers = $workers }
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
