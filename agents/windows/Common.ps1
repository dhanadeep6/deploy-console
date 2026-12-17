# ======================================================================
#  Deploy Console - shared helpers for agent scripts  (v2.5)
#  Windows PowerShell 5.1 compatible. Copied to <AgentRoot>\scripts on
#  every server by the console before each job (console = source of truth).
#
#  v2.3: PM2 is always run as `node <npm>\node_modules\pm2\bin\pm2` (never pm2.cmd),
#        pm2 jlist is parsed through pm2-jlist.js (PS 5.1 duplicate-key safe),
#        gateway is ensured before any slot starts, slots are cleaned completely.
#  v2.4: per-target protocol (http | https). target.json: protocol, certFile, keyFile.
#        The gateway terminates TLS; backends stay plain HTTP on 127.0.0.1.
#  v2.5: every agent script writes a full log file to <AgentRoot>\logs (the console job
#        log can miss lines), Python installs skip pip when the requirements are already
#        installed, and pip runs with a fixed TEMP / cache folder and retries.
# ======================================================================
$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# Make sure user + machine PATH are present (PsExec sessions can have a short PATH)
$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$userPath    = [Environment]::GetEnvironmentVariable('Path', 'User')
$npmDir      = $null
if ($env:APPDATA) { $npmDir = Join-Path $env:APPDATA 'npm' }
$extra = @("$env:ProgramFiles\nodejs", "$env:ProgramFiles\Git\cmd", "$env:windir\system32\inetsrv")
$env:Path = (@($npmDir, $machinePath, $userPath) + $extra | Where-Object { $_ }) -join ';'

$script:AppCmd = Join-Path $env:windir 'system32\inetsrv\appcmd.exe'
$script:Pm2Bin = $null
$script:LogFile = $null

# All logging goes to stdout (never into the PowerShell pipeline), so functions can log and
# still return clean values. Every line is also appended to the agent log file (see Set-LogFile).
function Out-Line([string]$Text) {
    [Console]::Out.WriteLine($Text)
    if ($script:LogFile) {
        try { [System.IO.File]::AppendAllText($script:LogFile, $Text + "`r`n", (New-Object System.Text.UTF8Encoding($false))) } catch {}
    }
}
function Log([string]$Message) {
    Out-Line ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $Message)
}

# <AgentRoot>\logs\<script>-<params file>-<time>.log   (files older than 14 days are removed)
function Set-LogFile([string]$ParamsPath) {
    try {
        $agentRoot = Split-Path -Parent $PSScriptRoot
        $dir = Join-Path $agentRoot 'logs'
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $who = 'agent'
        foreach ($frame in (Get-PSCallStack)) {
            if ($frame.ScriptName -and ([System.IO.Path]::GetFileName($frame.ScriptName) -ne 'Common.ps1')) {
                $who = [System.IO.Path]::GetFileNameWithoutExtension($frame.ScriptName)
                break
            }
        }
        $job = [System.IO.Path]::GetFileNameWithoutExtension($ParamsPath)
        $script:LogFile = Join-Path $dir ("{0}-{1}-{2:yyyyMMdd-HHmmss}.log" -f $who, $job, (Get-Date))
        Get-ChildItem -LiteralPath $dir -Filter '*.log' -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
            Remove-Item -Force -ErrorAction SilentlyContinue
        Log "Agent log file: $($script:LogFile)  (user $env:USERNAME on $env:COMPUTERNAME)"
    } catch { $script:LogFile = $null }
}

function Read-Params([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { throw "Params file not found: $Path" }
    Set-LogFile $Path
    return (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json)
}

function Save-Result([string]$ParamsFile, $Object) {
    $json = $Object | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText("$ParamsFile.result.json", $json, (New-Object System.Text.UTF8Encoding($false)))
}

# ---------------------------------------------------------------- PM2 resolution
# Finds pm2's JS entry point. Never uses a pm2.cmd wrapper (C:\Windows\System32\pm2.cmd is broken on web-host).
function Resolve-Pm2Bin {
    if ($script:Pm2Bin) { return $script:Pm2Bin }
    $cands = @()
    if ($env:PM2_BIN) { $cands += $env:PM2_BIN }
    if ($env:APPDATA) { $cands += (Join-Path $env:APPDATA 'npm\node_modules\pm2\bin\pm2') }
    $cands += (Join-Path $env:ProgramFiles 'nodejs\node_modules\pm2\bin\pm2')
    foreach ($c in $cands) {
        if ($c -and (Test-Path -LiteralPath $c)) { $script:Pm2Bin = $c; break }
    }
    if ($script:Pm2Bin) { $env:PM2_BIN = $script:Pm2Bin }
    return $script:Pm2Bin
}

# "pm2 <args>" -> "node "<pm2 bin>" <args>"; any other command is returned unchanged.
function Convert-Pm2Command([string]$Command) {
    if ($Command -match '^\s*pm2(?:\.cmd)?\s+(.*)$') {
        $bin = Resolve-Pm2Bin
        if (-not $bin) { throw "PM2 not found on $env:COMPUTERNAME - install it with 'npm i -g pm2' as the deploy account or run 'Set up server'" }
        return ('node "' + $bin + '" ' + $Matches[1])
    }
    return $Command
}

function Set-Pm2Home([string]$Pm2Home) {
    if ($Pm2Home) { Ensure-Dir $Pm2Home; $env:PM2_HOME = $Pm2Home }
}

function Get-Pm2HomeDir {
    if ($env:PM2_HOME) { return $env:PM2_HOME }
    return (Join-Path $env:USERPROFILE '.pm2')
}

# PS-5.1-safe `pm2 jlist` (array), or one process when -Name is given. $null on failure / not found.
function Get-Pm2Json([string]$Name = '') {
    if (-not (Resolve-Pm2Bin)) { return $null }
    $js = Join-Path $PSScriptRoot 'pm2-jlist.js'
    if (-not (Test-Path -LiteralPath $js)) { throw "pm2-jlist.js missing in $PSScriptRoot - sync the agent scripts" }
    $cmd = 'node "' + $js + '"'
    if ($Name) { $cmd += ' "' + $Name + '"' }
    try {
        $global:LASTEXITCODE = 0
        $out = & cmd.exe /d /s /c ($cmd + ' 2>nul')
        $code = $LASTEXITCODE
        $global:LASTEXITCODE = 0
        if ($code -ne 0 -or -not $out) { return $null }
        return (($out -join '').Trim())
    } catch { return $null }
}

function Get-Pm2Process([string]$Name) {
    $json = Get-Pm2Json $Name
    if (-not $json) { return $null }
    try { return ($json | ConvertFrom-Json) } catch { return $null }
}

function Assert-Pm2 {
    $bin = Resolve-Pm2Bin
    if (-not $bin) { throw "PM2 is not installed on $env:COMPUTERNAME - run 'npm i -g pm2' as the deploy account or 'Set up server'" }
    $j = Get-Pm2Json
    if (-not $j -or -not $j.StartsWith('[')) { throw "PM2 did not return its process list (node `"$bin`" jlist, PM2_HOME=$(Get-Pm2HomeDir))" }
    Log "PM2: node $bin  (PM2_HOME=$(Get-Pm2HomeDir))"
}

# ---------------------------------------------------------------- command helpers
# Run a command line through cmd.exe (stderr merged so PowerShell does not treat it as an error).
# "pm2 ..." commands are run through node + pm2 bin automatically.
function Invoke-Cmd([string]$Command, [string]$WorkDir = $null, [switch]$AllowFail) {
    $Command = Convert-Pm2Command $Command
    Log "> $Command"
    if ($WorkDir) { Push-Location -LiteralPath $WorkDir }
    try {
        $global:LASTEXITCODE = 0
        & cmd.exe /d /s /c "$Command 2>&1" | ForEach-Object { Out-Line "    $_" }
        $code = $LASTEXITCODE
        $script:LastCmdExit = $code
        if ($code -ne 0 -and -not $AllowFail) { throw "Command failed (exit $code): $Command" }
    } finally {
        if ($WorkDir) { Pop-Location }
    }
}

# Like Invoke-Cmd, but never throws and returns @{ code; lines } so the caller can use the output.
function Invoke-CmdCapture([string]$Command, [string]$WorkDir = $null) {
    Log "> $Command"
    $lines = New-Object System.Collections.ArrayList
    $code = 1
    if ($WorkDir) { Push-Location -LiteralPath $WorkDir }
    try {
        $global:LASTEXITCODE = 0
        & cmd.exe /d /s /c "$Command 2>&1" | ForEach-Object { Out-Line "    $_"; [void]$lines.Add([string]$_) }
        $code = $LASTEXITCODE
    } finally {
        if ($WorkDir) { Pop-Location }
    }
    $global:LASTEXITCODE = 0
    return @{ code = $code; lines = @($lines) }
}

# Capture output of a command (returns string, $null on failure).
# 'pm2 jlist' returns the PS-5.1-safe list, so Get-Status.ps1 / Preflight.ps1 work unchanged.
function Get-CmdOutput([string]$Command) {
    if ($Command.Trim() -eq 'pm2 jlist') { return (Get-Pm2Json) }
    try {
        $Command = Convert-Pm2Command $Command
        $global:LASTEXITCODE = 0
        $out = & cmd.exe /d /s /c "$Command 2>&1"
        if ($LASTEXITCODE -ne 0) { return $null }
        return (($out | Out-String).Trim())
    } catch { return $null }
}

function Test-Command([string]$Name) {
    if ($Name -eq 'pm2') { return [bool](Resolve-Pm2Bin) }
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

# robocopy wrapper - exit codes >= 8 are failures
function Invoke-Robocopy([string]$Source, [string]$Dest, [switch]$Mirror, [string[]]$ExcludeDirs = @(), [string[]]$ExcludeFiles = @()) {
    if (-not (Test-Path -LiteralPath $Source)) { throw "robocopy source missing: $Source" }
    $rcArgs = @($Source, $Dest)
    if ($Mirror) { $rcArgs += '/MIR' } else { $rcArgs += '/E' }
    $rcArgs += @('/MT:16', '/R:2', '/W:2', '/NP', '/NFL', '/NDL', '/NJH', '/XJ')
    if ($ExcludeDirs.Count -gt 0)  { $rcArgs += '/XD'; $rcArgs += $ExcludeDirs }
    if ($ExcludeFiles.Count -gt 0) { $rcArgs += '/XF'; $rcArgs += $ExcludeFiles }
    Log ("robocopy {0} -> {1}{2}" -f $Source, $Dest, $(if ($Mirror) { ' (mirror)' } else { '' }))
    $global:LASTEXITCODE = 0
    & robocopy.exe @rcArgs | ForEach-Object { if ($_.Trim()) { Out-Line "    $($_.Trim())" } }
    $code = $LASTEXITCODE
    $global:LASTEXITCODE = 0
    if ($code -ge 8) { throw "robocopy failed with exit code $code" }
}

function Ensure-Dir([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
}

function Get-OtherSlot([string]$Slot) { if ($Slot -eq 'blue') { return 'green' } else { return 'blue' } }

function Read-State([string]$DeployRoot) {
    $f = Join-Path $DeployRoot 'state.json'
    if (Test-Path -LiteralPath $f) { return (Get-Content -LiteralPath $f -Raw | ConvertFrom-Json) }
    return $null
}

function Write-State([string]$DeployRoot, $State) {
    $f = Join-Path $DeployRoot 'state.json'
    [System.IO.File]::WriteAllText($f, ($State | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
}

function Read-TargetJson([string]$DeployRoot) {
    $f = Join-Path $DeployRoot 'target.json'
    if (Test-Path -LiteralPath $f) { return (Get-Content -LiteralPath $f -Raw -Encoding UTF8 | ConvertFrom-Json) }
    return $null
}

# Shared files: <DeployRoot>\shared is the source of truth for .env / web.config / appsettings.
# On first use, missing names are seeded from the currently active folder.
function Sync-SharedFiles([string]$DeployRoot, [string]$ActiveDir, [string]$NewDir, $Names) {
    $shared = Join-Path $DeployRoot 'shared'
    Ensure-Dir $shared
    foreach ($n in @($Names)) {
        if (-not $n) { continue }
        $inShared = Join-Path $shared $n
        if (-not (Test-Path -LiteralPath $inShared) -and $ActiveDir -and (Test-Path -LiteralPath (Join-Path $ActiveDir $n))) {
            Ensure-Dir (Split-Path -Parent $inShared)
            Copy-Item -LiteralPath (Join-Path $ActiveDir $n) -Destination $inShared -Recurse -Force
            Log "Seeded shared/$n from active release"
        }
    }
    if ((Get-ChildItem -LiteralPath $shared -Force | Measure-Object).Count -gt 0) {
        Log "Applying shared files"
        Invoke-Robocopy -Source $shared -Dest $NewDir
    }
}

# ---------------------------------------------------------------- python dependencies
# Saves the environment variables that Set-PythonBuildEnv changes, so they can be put back
function Get-EnvSnapshot([string[]]$Names) {
    $snap = @{}
    foreach ($n in $Names) { $snap[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }
    return $snap
}
function Restore-EnvSnapshot($Snap) {
    foreach ($n in @($Snap.Keys)) { [Environment]::SetEnvironmentVariable($n, $Snap[$n], 'Process') }
}

# pip and big wheels (onnxruntime, opencv ...) need a writable TEMP and cache. A PsExec session can
# have a different profile / TEMP than an interactive login, so use fixed folders under <AgentRoot>.
function Set-PythonBuildEnv {
    $agentRoot = Split-Path -Parent $PSScriptRoot
    $tmp = Join-Path $agentRoot 'tmp'
    $cache = Join-Path $agentRoot 'pip-cache'
    Ensure-Dir $tmp
    Ensure-Dir $cache
    $env:TEMP = $tmp
    $env:TMP = $tmp
    $env:PIP_CACHE_DIR = $cache
    $env:PIP_NO_INPUT = '1'
    $env:PIP_DISABLE_PIP_VERSION_CHECK = '1'
    $env:PYTHONIOENCODING = 'utf-8'
    $env:PYTHONUTF8 = '1'
    Log "Python build environment: TEMP=$tmp  PIP_CACHE_DIR=$cache"
}

# $true when every requirement is already installed in the venv with an allowed version
function Test-RequirementsSatisfied([string]$VenvPy, [string]$ReqFile) {
    $chk = Join-Path $PSScriptRoot 'check-requirements.py'
    if (-not (Test-Path -LiteralPath $chk)) { Log "check-requirements.py missing - running pip install"; return $false }
    $r = Invoke-CmdCapture ('"' + $VenvPy + '" "' + $chk + '" "' + $ReqFile + '"')
    return ($r.code -eq 0)
}

# pip install -r requirements.txt with retries; the real pip output goes to the log and the error message
function Install-PipRequirements([string]$VenvPy, [string]$Dir, [string]$ReqFile) {
    $cmd = '"' + $VenvPy + '" -m pip install --disable-pip-version-check --no-input --progress-bar off --retries 5 --timeout 60 -r "' + $ReqFile + '"'
    $code = 1
    $tail = @()
    for ($i = 1; $i -le 3; $i++) {
        Log "pip install (attempt $i of 3)"
        $r = Invoke-CmdCapture $cmd $Dir
        $code = $r.code
        $tail = @($r.lines | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 6)
        if ($code -eq 0) { Log "pip install finished"; return }
        Log "pip install failed (exit $code)"
        if ($i -lt 3) { Start-Sleep -Seconds (5 * $i) }
    }
    $msg = "pip install failed after 3 attempts (exit $code): " + ($tail -join ' | ')
    throw $msg
}

# ---------------------------------------------------------------- ports / processes
function Test-PortListening([int]$Port) {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    return [bool]$c
}

function Get-PortOwnerText([int]$Port) {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $c) { return $null }
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
    $cl = 'unknown'
    if ($p -and $p.CommandLine) { $cl = $p.CommandLine }
    return "PID $($c.OwningProcess) ($cl)"
}

# Stops processes that belong to a slot folder: listeners on $Port started from $Dir, and any
# python.exe/pythonw.exe whose command line points into $Dir (the venv launcher leaves the real
# python.exe running after pm2 delete/stop). Never touches processes of other folders.
function Stop-SlotProcesses([int]$Port, [string]$Dir) {
    if (-not $Dir) { return }
    $dirMatch = '*' + $Dir.TrimEnd('\') + '\*'
    $ids = @()
    if ($Port -gt 0) {
        foreach ($c in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
            $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
            if ($p -and $p.CommandLine -like $dirMatch) { $ids += [int]$p.ProcessId }
        }
    }
    foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue)) {
        if ($p.CommandLine -like $dirMatch) { $ids += [int]$p.ProcessId }
    }
    $ids = @($ids | Select-Object -Unique)
    foreach ($id in $ids) {
        Log "Stopping leftover PID $id ($Dir)"
        Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    }
    if ($ids.Count -gt 0) { Start-Sleep -Seconds 2 }
}

# Removes a slot completely: PM2 entry + leftover child processes on its port / in its folder
function Remove-Pm2Slot([string]$Name, [int]$Port, [string]$Dir) {
    Invoke-Cmd "pm2 delete `"$Name`"" -AllowFail
    Start-Sleep -Seconds 1
    Stop-SlotProcesses -Port $Port -Dir $Dir
}

# Prints the PM2 log files of a process into the job log (works even after the process was deleted)
function Show-Pm2LogTail([string]$Name, [int]$Lines = 40) {
    $logDir = Join-Path (Get-Pm2HomeDir) 'logs'
    $files = @(Get-ChildItem -LiteralPath $logDir -Filter "$Name-*.log" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
    if ($files.Count -eq 0) { Log "No PM2 log files for $Name in $logDir"; return }
    foreach ($f in $files) {
        Log "---- $($f.Name)"
        Get-Content -LiteralPath $f.FullName -Tail $Lines -ErrorAction SilentlyContinue | ForEach-Object { Out-Line "    $_" }
    }
}

# Wait for HTTP(S) health. Any response < 500 counts as "up"; process must stay online.
# Fails fast if PM2 never registers the process.
function Wait-Healthy([int]$Port, [string]$Path, [int]$TimeoutSec, [string]$Pm2Name, [string]$Scheme = 'http') {
    if (-not $Path) { $Path = '/' }
    if (-not $Path.StartsWith('/')) { $Path = '/' + $Path }
    if ($TimeoutSec -le 0) { $TimeoutSec = 90 }
    if ($Scheme -eq 'https') { Enable-LoopbackTls }
    $url = "${Scheme}://127.0.0.1:$Port$Path"
    $started = Get-Date
    $deadline = $started.AddSeconds($TimeoutSec)
    $seen = $false
    Log "Health check $url (timeout ${TimeoutSec}s)"
    while ((Get-Date) -lt $deadline) {
        if ($Pm2Name) {
            $p = Get-Pm2Process $Pm2Name
            if ($p) {
                $seen = $true
                if ($p.pm2_env.status -eq 'errored') { throw "Process $Pm2Name is in errored state" }
                if ($p.pm2_env.status -eq 'stopped') { throw "Process $Pm2Name stopped" }
                if ($p.pm2_env.restart_time -ge 5) { throw "Process $Pm2Name is crash-looping (restarts: $($p.pm2_env.restart_time))" }
            } elseif (-not $seen -and (((Get-Date) - $started).TotalSeconds -gt 15)) {
                throw "PM2 has no process named '$Pm2Name' 15s after start - pm2 start did not register it (PM2_HOME=$(Get-Pm2HomeDir))"
            }
        }
        $code = 0
        try {
            $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5 -MaximumRedirection 0 -ErrorAction Stop
            $code = [int]$r.StatusCode
        } catch {
            if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
        }
        if ($code -gt 0 -and $code -lt 500) { Log "Healthy (HTTP $code)"; return }
        Start-Sleep -Seconds 2
    }
    throw "Health check failed: $url did not answer within ${TimeoutSec}s"
}

# ---------------------------------------------------------------- IIS helpers
function Get-ServerManager {
    Add-Type -Path (Join-Path $env:windir 'system32\inetsrv\Microsoft.Web.Administration.dll')
    return (New-Object Microsoft.Web.Administration.ServerManager)
}

# Point ARR web farm <FarmName> at 127.0.0.1:<Port> (creates the farm if missing)
function Set-ArrFarmPort([string]$FarmName, [int]$Port) {
    $sm = Get-ServerManager
    $cfg = $sm.GetApplicationHostConfiguration()
    $farms = $cfg.GetSection('webFarms').GetCollection()
    $farm = $null
    foreach ($f in $farms) { if ($f['name'] -eq $FarmName) { $farm = $f; break } }
    if (-not $farm) {
        Log "Creating ARR web farm '$FarmName'"
        $farm = $farms.CreateElement('webFarm')
        $farm['name'] = $FarmName
        $farm['enabled'] = $true
        $farms.Add($farm) | Out-Null
    }
    $servers = $farm.GetCollection()
    $srv = $null
    foreach ($s in $servers) { if ($s['address'] -eq '127.0.0.1') { $srv = $s; break } }
    if (-not $srv) {
        $srv = $servers.CreateElement('server')
        $srv['address'] = '127.0.0.1'
        $srv['enabled'] = $true
        $servers.Add($srv) | Out-Null
    }
    $srv.GetChildElement('applicationRequestRouting')['httpPort'] = $Port
    $sm.CommitChanges()
    Log "ARR farm '$FarmName' -> 127.0.0.1:$Port"
}

# Change the host:port inside the action url of a rewrite rule in a web.config
function Set-WebConfigRulePort([string]$WebConfigPath, [string]$RuleName, [int]$Port) {
    if (-not (Test-Path -LiteralPath $WebConfigPath)) { throw "web.config not found: $WebConfigPath" }
    [xml]$xml = Get-Content -LiteralPath $WebConfigPath -Raw
    $rule = $xml.SelectSingleNode("//rewrite/rules/rule[@name='$RuleName']")
    if (-not $rule) { throw "Rewrite rule '$RuleName' not found in $WebConfigPath" }
    $action = $rule.SelectSingleNode('action')
    $old = $action.GetAttribute('url')
    $new = [regex]::Replace($old, '(?i)(127\.0\.0\.1|localhost):\d+', "127.0.0.1:$Port")
    if ($new -eq $old -and $old -notmatch ":$Port") { throw "Rule '$RuleName' url has no host:port to replace ($old)" }
    Copy-Item -LiteralPath $WebConfigPath -Destination "$WebConfigPath.bak" -Force
    $action.SetAttribute('url', $new)
    $tmp = "$WebConfigPath.tmp"
    $xml.Save($tmp)
    Move-Item -LiteralPath $tmp -Destination $WebConfigPath -Force
    Log "web.config rule '$RuleName': $old -> $new"
}

# ---------------------------------------------------------------- gateway
function Write-ActivePort([string]$File, [int]$Port) {
    $tmp = "$File.tmp"
    [System.IO.File]::WriteAllText($tmp, "$Port", (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $File -Force
}

# Lets this agent process talk HTTPS to the local gateway (127.0.0.1) even though the certificate
# is issued for the configured hostname. Only loopback requests are accepted this way.
function Enable-LoopbackTls {
    if (-not ('fleetLoopbackTls' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
public static class fleetLoopbackTls {
    public static bool Validate(object sender, X509Certificate cert, X509Chain chain, SslPolicyErrors errors) {
        if (errors == SslPolicyErrors.None) return true;
        HttpWebRequest req = sender as HttpWebRequest;
        if (req == null) return false;
        string h = req.RequestUri.Host;
        return h == "127.0.0.1" || h == "localhost" || h == "::1";
    }
    public static void Enable() {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        ServicePointManager.ServerCertificateValidationCallback = new RemoteCertificateValidationCallback(Validate);
    }
}
'@
    }
    [fleetLoopbackTls]::Enable()
}

# 'https' only when the target says so; everything else is plain http
function Get-TargetScheme($T) {
    if ($T -and ([string]$T.protocol).ToLower() -eq 'https') { return 'https' }
    return 'http'
}

function Get-GatewayStatus([int]$GatewayPort, [switch]$Reload, [string]$Scheme = 'http') {
    $path = '/__gateway/status'
    if ($Reload) { $path = '/__gateway/reload' }
    if ($Scheme -eq 'https') { Enable-LoopbackTls }
    return (Invoke-RestMethod -Uri "${Scheme}://127.0.0.1:$GatewayPort$path" -Method Post -TimeoutSec 5)
}

# Gateway status, or $null if nothing answers as a gateway on that port with that scheme
function Get-GatewayStatusSafe([int]$GatewayPort, [string]$Scheme = 'http') {
    try {
        $st = Get-GatewayStatus $GatewayPort -Scheme $Scheme
        if ($st -and $st.gatewayPort) { return $st }
        return $null
    } catch { return $null }
}

# Validates the certificate/key pair of an https target (readable, valid PEM, key matches, not expired).
# Returns the details object; throws a clear message when the pair cannot be used.
function Assert-Certificate([string]$CertFile, [string]$KeyFile) {
    if (-not $CertFile -or -not $KeyFile) { throw "HTTPS needs a certificate file (fullchain.pem) and a key file - set them on the deploy target" }
    if (-not (Test-Path -LiteralPath $CertFile -PathType Leaf)) { throw "Certificate file not found on $($env:COMPUTERNAME): $CertFile" }
    if (-not (Test-Path -LiteralPath $KeyFile -PathType Leaf)) { throw "Key file not found on $($env:COMPUTERNAME): $KeyFile" }
    $js = Join-Path $PSScriptRoot 'cert-check.js'
    if (-not (Test-Path -LiteralPath $js)) { throw "cert-check.js missing in $PSScriptRoot - sync the agent scripts" }
    $global:LASTEXITCODE = 0
    $raw = & cmd.exe /d /s /c ('node "' + $js + '" "' + $CertFile + '" "' + $KeyFile + '" 2>&1')
    $global:LASTEXITCODE = 0
    $info = $null
    try { $info = (($raw | Out-String).Trim() | ConvertFrom-Json) } catch { throw "Certificate check gave no usable answer: $(($raw | Out-String).Trim())" }
    if (-not $info.ok) { throw "Certificate cannot be used: $($info.error)" }
    Log "Certificate OK: $($info.subject) - valid until $($info.validTo) ($($info.daysLeft) days left); names: $($info.names -join ', ')"
    if ([int]$info.daysLeft -lt 30) { Log "WARNING: certificate expires in $($info.daysLeft) days - renew it (the gateway picks up the new files automatically)" }
    return $info
}

# Makes sure the gateway of this component is installed, running and answering.
#  - answering as this app's gateway -> reused, never restarted (zero downtime)
#  - answering as another app's gateway -> clear error
#  - PM2 entry exists but not answering -> log shown, entry recreated
#  - port held by a process that is not a gateway -> clear error with PID + command line
#  - otherwise -> started under PM2 and verified (log shown on failure)
function Ensure-Gateway($P, [int]$GatewayPort, [int]$InitialPort, [string]$Bind) {
    if (-not $Bind) { $Bind = '127.0.0.1' }
    $dir = Join-Path $P.deployRoot 'gateway'
    Ensure-Dir $dir
    $src = Join-Path $PSScriptRoot 'gateway.js'
    $dst = Join-Path $dir 'gateway.js'
    if (-not (Test-Path -LiteralPath $src)) { throw "gateway.js missing in $PSScriptRoot - sync the agent scripts" }
    $newer = $false
    if (-not (Test-Path -LiteralPath $dst)) { Copy-Item -LiteralPath $src -Destination $dst -Force }
    elseif ((Get-FileHash -LiteralPath $src).Hash -ne (Get-FileHash -LiteralPath $dst).Hash) { $newer = $true }

    $activeFile = Join-Path $dir 'active-port.txt'
    if (-not (Test-Path -LiteralPath $activeFile) -and $InitialPort -gt 0) { Write-ActivePort $activeFile $InitialPort }

    $name = "$($P.processPrefix)-gateway"
    $T = Read-TargetJson $P.deployRoot
    $scheme = Get-TargetScheme $T
    $certFile = ''
    $keyFile = ''
    if ($scheme -eq 'https') {
        $certFile = [string]$T.certFile
        $keyFile = [string]$T.keyFile
        Assert-Certificate $certFile $keyFile | Out-Null
    }
    $env:GATEWAY_PORT = "$GatewayPort"
    $env:GATEWAY_HOST = $Bind
    $env:GATEWAY_ACTIVE_FILE = $activeFile
    $env:GATEWAY_NAME = $name
    $env:GATEWAY_PROTOCOL = $scheme
    if ($scheme -eq 'https') { $env:GATEWAY_CERT = $certFile; $env:GATEWAY_KEY = $keyFile }
    else { Remove-Item Env:GATEWAY_CERT -ErrorAction SilentlyContinue; Remove-Item Env:GATEWAY_KEY -ErrorAction SilentlyContinue }

    # a) already answering with the configured protocol
    $st = Get-GatewayStatusSafe $GatewayPort $scheme
    if ($st) {
        if ($st.name -and $st.name -ne $name) { throw "Port $GatewayPort is already served by gateway '$($st.name)' of another app - choose another gateway port" }
        if ($newer) { Log "NOTE: a newer gateway.js is available; it is used after 'Restart gateway' (kept running now for zero downtime)" }
        if ($scheme -eq 'https' -and $st.certFile -and $st.certFile -ne $certFile) { Log "NOTE: the running gateway uses certificate $($st.certFile); the target now says $certFile - use 'Restart gateway' to switch" }
        $ap = 'none yet'
        if ($st.activePort) { $ap = $st.activePort }
        Log "Gateway $name is running on ${scheme}://${Bind}:$GatewayPort (active backend: $ap)"
        return $activeFile
    }

    # a2) answering, but with the other protocol -> the setting was changed; that needs a deliberate restart
    $other = 'http'
    if ($scheme -eq 'http') { $other = 'https' }
    $stOther = Get-GatewayStatusSafe $GatewayPort $other
    if ($stOther) {
        throw "Gateway $name is running as $other but the target is set to $scheme - run 'Restart gateway' (short interruption) to apply the change"
    }

    # b) not answering - remove our own stale entry, refuse foreign port owners
    $proc = Get-Pm2Process $name
    if ($proc) {
        Log "Gateway $name is '$($proc.pm2_env.status)' in PM2 but not answering - recreating it"
        Show-Pm2LogTail $name 20
        Invoke-Cmd "pm2 delete `"$name`"" -AllowFail
        Start-Sleep -Seconds 2
    }
    if (Test-PortListening $GatewayPort) {
        $ownerPid = (Get-NetTCPConnection -LocalPort $GatewayPort -State Listen | Select-Object -First 1).OwningProcess
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerPid" -ErrorAction SilentlyContinue
        if ($owner -and $owner.CommandLine -like "*$dir\*") {
            Log "Stopping stale gateway process PID $ownerPid on port $GatewayPort"
            Stop-Process -Id $ownerPid -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 2
        }
        if (Test-PortListening $GatewayPort) {
            throw "Gateway port $GatewayPort is used by $(Get-PortOwnerText $GatewayPort), which is not this app's gateway - stop it or choose another gateway port"
        }
    }

    # c) start
    if ($newer) { Copy-Item -LiteralPath $src -Destination $dst -Force }
    Log "Starting gateway $name on ${scheme}://${Bind}:$GatewayPort"
    Invoke-Cmd "pm2 start `"$dst`" --name `"$name`" --cwd `"$dir`" --time"
    Invoke-Cmd 'pm2 save --force' -AllowFail

    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline) {
        if (Get-GatewayStatusSafe $GatewayPort $scheme) { Log "Gateway $name is answering on ${scheme}://${Bind}:$GatewayPort"; return $activeFile }
        Start-Sleep -Milliseconds 500
    }
    Log "Gateway $name did not answer - last log lines:"
    Show-Pm2LogTail $name 30
    throw "Gateway $name is not answering on port $GatewayPort"
}

# Restart = short interruption; picks up a new gateway.js
function Restart-Gateway($P, [int]$GatewayPort, [int]$InitialPort, [string]$Bind) {
    $dir = Join-Path $P.deployRoot 'gateway'
    $name = "$($P.processPrefix)-gateway"
    Ensure-Dir $dir
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'gateway.js') -Destination (Join-Path $dir 'gateway.js') -Force
    Log "Restarting gateway $name (short interruption)"
    Invoke-Cmd "pm2 delete `"$name`"" -AllowFail
    Start-Sleep -Seconds 2
    return (Ensure-Gateway $P $GatewayPort $InitialPort $Bind)
}

function Switch-Traffic($P, [int]$Port) {
    switch ($P.switchMode) {
        'gateway' {
            $T = Read-TargetJson $P.deployRoot
            if (-not $T -or -not $T.gatewayPort) { throw "Gateway port not configured. Open the deploy target in the console and save it (this writes target.json)." }
            $gw = [int]$T.gatewayPort
            $scheme = Get-TargetScheme $T
            $activeFile = Ensure-Gateway $P $gw $Port ([string]$T.gatewayBind)
            $old = $null
            if (Test-Path -LiteralPath $activeFile) { $old = (Get-Content -LiteralPath $activeFile -Raw).Trim() }
            Write-ActivePort $activeFile $Port
            try {
                $st = Get-GatewayStatus $gw -Reload -Scheme $scheme
                if ([int]$st.activePort -ne $Port) { throw "gateway reports port $($st.activePort)" }
                Wait-Healthy -Port $gw -Path $P.healthPath -TimeoutSec 20 -Pm2Name '' -Scheme $scheme
                Log "Gateway :$gw now routes new requests to 127.0.0.1:$Port"
            } catch {
                if ($old -and $old -ne "$Port") {
                    Write-ActivePort $activeFile ([int]$old)
                    try { Get-GatewayStatus $gw -Reload -Scheme $scheme | Out-Null } catch {}
                }
                throw "Gateway switch failed, previous port $old restored: $($_.Exception.Message)"
            }
        }
        'arr-farm'       { Set-ArrFarmPort -FarmName $P.farmName -Port $Port }
        'webconfig-rule' { Set-WebConfigRulePort -WebConfigPath $P.webConfigPath -RuleName $P.ruleName -Port $Port }
        default          { Log "Switch mode 'none' - traffic not switched; new release listens on port $Port" }
    }
}

function Expand-Template([string]$Text, [int]$Port, [string]$Slot) {
    if (-not $Text) { return '' }
    return $Text.Replace('{port}', "$Port").Replace('{slot}', $Slot)
}

# Start a PM2 process from a start spec (hashtable from deploy, or object read from start.json).
# The "pm2 start ..." in the spec is run through node + pm2 bin by Invoke-Cmd.
function Start-FromSpec($Spec) {
    $envMap = $Spec.env
    if ($envMap -is [System.Collections.IDictionary]) {
        foreach ($k in @($envMap.Keys)) { Set-Item -Path ("Env:" + $k) -Value ([string]$envMap[$k]) }
    } elseif ($envMap) {
        foreach ($prop in $envMap.PSObject.Properties) { Set-Item -Path ("Env:" + $prop.Name) -Value ([string]$prop.Value) }
    }
    Invoke-Cmd $Spec.cmd $Spec.cwd
}

# ---------------------------------------------------------------- git
# Run git directly (no cmd.exe, so %, | and quotes in format strings are safe).
# Returns @{ code; lines }. Streams lines to the log unless -Quiet.
function Invoke-Git([string]$Repo, [string[]]$GitArgs, [switch]$Quiet, [switch]$AllowFail) {
    if (-not $Quiet) { Log ("> git " + ($GitArgs -join ' ')) }
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $global:LASTEXITCODE = 0
        $out = & git -C $Repo @GitArgs 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { [string]$_ } }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $old }
    $lines = @($out)
    if (-not $Quiet) { foreach ($l in $lines) { if ($l) { Out-Line "    $l" } } }
    if ($code -ne 0 -and -not $AllowFail) {
        $msg = ($lines | Where-Object { $_ } | Select-Object -Last 3) -join ' | '
        throw "git $($GitArgs[0]) failed (exit $code): $msg"
    }
    return @{ code = $code; lines = $lines }
}
