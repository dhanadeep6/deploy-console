# v2.6.8 - Status snapshot for monitoring, the gateway view and the log viewer. Read-only, never starts anything.
# Each part (OS/disks, PM2, IIS) runs with its own time limit, so one slow part can never block the result.
# IIS is only read when this script runs as administrator (non-elevated reads can hang on some servers).
# Step lines ("step 1/5" ...) go to the agent log, so a problem shows exactly where it happened.
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

$warnings = New-Object System.Collections.Generic.List[string]

# Runs a self-contained script block in its own runspace with a time limit. Returns its last output or $null.
function Invoke-Timed([string]$What, [int]$Sec, [scriptblock]$Block, $Arg = $null) {
    $ps = [PowerShell]::Create()
    [void]$ps.AddScript($Block.ToString()).AddArgument($Arg)
    $h = $ps.BeginInvoke()
    if ($h.AsyncWaitHandle.WaitOne($Sec * 1000)) {
        try {
            $r = $ps.EndInvoke($h)
            foreach ($e in @($ps.Streams.Error)) { $warnings.Add("${What}: $e") }
            $ps.Dispose()
            if ($r -and $r.Count) { return $r[$r.Count - 1] }
            return $null
        } catch { $warnings.Add("${What}: $($_.Exception.Message)"); return $null }
    }
    $warnings.Add("${What}: no answer within $Sec s - skipped")
    Log "  $What did not finish within $Sec s - skipped"
    try { [void]$ps.BeginStop($null, $null) } catch {}
    return $null
}

# PM2 list through pm2-list.cjs (PM2 API, not the CLI): never starts a daemon, hard 25 s limit.
function Get-Pm2List([string]$Pm2Home) {
    $cmd = Get-Command pm2.cmd -ErrorAction SilentlyContinue
    if (-not $cmd) { return @{ state = 'not installed'; list = @() } }
    $pm2Dir = Join-Path (Split-Path -Parent $cmd.Source) 'node_modules\pm2'
    if (-not (Test-Path -LiteralPath $pm2Dir)) { $warnings.Add("PM2: module folder not found next to $($cmd.Source)"); return @{ state = 'error'; list = @() } }
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (-not $node) { $warnings.Add('PM2: node.exe not found'); return @{ state = 'error'; list = @() } }
    $helper = Join-Path $PSScriptRoot 'pm2-list.cjs'
    if (-not (Test-Path -LiteralPath $helper)) { $warnings.Add('PM2: pm2-list.cjs missing - update the scripts on this server'); return @{ state = 'error'; list = @() } }
    if ($Pm2Home) { $env:PM2_HOME = $Pm2Home }
    $tmp = Join-Path $env:TEMP ("fleet-pm2-" + [guid]::NewGuid().ToString('N') + ".json")
    try {
        $p = Start-Process -FilePath $node -ArgumentList "`"$helper`" `"$pm2Dir`" `"$tmp`"" -WindowStyle Hidden -PassThru
        if (-not $p.WaitForExit(25000)) {
            try { & taskkill.exe /PID $p.Id /T /F 2>$null | Out-Null } catch {}
            $warnings.Add('PM2: no answer within 25 s'); return @{ state = 'timeout'; list = @() }
        }
        if (-not (Test-Path -LiteralPath $tmp)) { $warnings.Add('PM2: helper produced no result'); return @{ state = 'error'; list = @() } }
        $r = [IO.File]::ReadAllText($tmp) | ConvertFrom-Json
        if ($r.error -and $r.state -ne 'not running') { $warnings.Add("PM2: $($r.error)") }
        return @{ state = [string]$r.state; list = @($r.list) }
    } catch { $warnings.Add("PM2: $($_.Exception.Message)"); return @{ state = 'error'; list = @() } }
    finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
}

function Test-Http([int]$Port, [string]$Path, [int]$TimeoutMs = 8000) {
    if (-not $Path) { $Path = '/' }; if (-not $Path.StartsWith('/')) { $Path = '/' + $Path }
    $r = [ordered]@{ ok = $false; code = 0; ms = 0; error = $null }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port$Path")
        $req.Proxy = $null
        $req.Timeout = $TimeoutMs; $req.ReadWriteTimeout = $TimeoutMs
        $req.AllowAutoRedirect = $false; $req.KeepAlive = $false
        $resp = $req.GetResponse(); $r.code = [int]$resp.StatusCode; $resp.Close()
    } catch [System.Net.WebException] {
        if ($_.Exception.Response) { $r.code = [int]$_.Exception.Response.StatusCode; $_.Exception.Response.Close() }
        else { $r.error = $_.Exception.Message }
    } catch { $r.error = $_.Exception.Message }
    $r.ms = $sw.ElapsedMilliseconds
    $r.ok = ($r.code -ge 200 -and $r.code -lt 400)
    if (-not $r.ok -and -not $r.error) { $r.error = "HTTP $($r.code)" }
    return $r
}

$osBlock = {
    $o = [ordered]@{ os = $null; cpuLoad = $null; disks = @() }
    $x = Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 10
    if ($x) { $o.os = [ordered]@{ caption = $x.Caption; bootTime = $x.LastBootUpTime.ToString('s'); memTotalMB = [math]::Round($x.TotalVisibleMemorySize / 1KB); memFreeMB = [math]::Round($x.FreePhysicalMemory / 1KB) } }
    try { $o.cpuLoad = [math]::Round((Get-CimInstance Win32_Processor -OperationTimeoutSec 10 | Measure-Object -Property LoadPercentage -Average).Average) } catch {}
    try {
        $o.disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType = 3' -OperationTimeoutSec 10 | Where-Object { $_.Size -gt 0 } | ForEach-Object {
            [ordered]@{ name = $_.DeviceID.TrimEnd(':'); freeGB = [math]::Round($_.FreeSpace / 1GB, 1); totalGB = [math]::Round($_.Size / 1GB, 1) } })
    } catch {}
    [pscustomobject]$o
}

$iisBlock = {
    function S([scriptblock]$b, $d = $null) { try { & $b } catch { $d } }
    $o = [ordered]@{ sites = @(); appPools = @(); farms = @(); globalRules = @() }
    Add-Type -Path (Join-Path $env:windir 'system32\inetsrv\Microsoft.Web.Administration.dll')
    $sm = New-Object Microsoft.Web.Administration.ServerManager
    foreach ($site in $sm.Sites) {
        $root = $site.Applications['/']
        $phys = $null; if ($root -and $root.VirtualDirectories['/']) { $phys = [Environment]::ExpandEnvironmentVariables($root.VirtualDirectories['/'].PhysicalPath) }
        $logDir = S { Join-Path ([Environment]::ExpandEnvironmentVariables($site.LogFile.Directory)) ("W3SVC" + $site.Id) }
        $rules = @()
        if ($phys) {
            $wc = Join-Path $phys 'web.config'
            if (Test-Path -LiteralPath $wc) {
                $x = S { [xml](Get-Content -LiteralPath $wc -Raw) }
                if ($x) { foreach ($r in @($x.SelectNodes('//rewrite/rules/rule'))) { $a = $r.SelectSingleNode('action'); $m = $r.SelectSingleNode('match')
                    $rules += [ordered]@{ name = $r.GetAttribute('name'); match = $(if ($m) { $m.GetAttribute('url') }); type = $(if ($a) { $a.GetAttribute('type') }); url = $(if ($a) { $a.GetAttribute('url') }) } } }
            }
        }
        $o.sites += [ordered]@{ id = $site.Id; name = $site.Name; state = (S { [string]$site.State } 'Unknown'); appPool = $(if ($root) { $root.ApplicationPoolName })
            physicalPath = $phys; logDir = $logDir; rules = $rules
            bindings = @($site.Bindings | ForEach-Object { [ordered]@{ protocol = $_.Protocol; info = $_.BindingInformation; host = $_.Host; cert = $(if ($_.CertificateHash) { [BitConverter]::ToString($_.CertificateHash) -replace '-', '' }) } }) }
    }
    foreach ($pool in $sm.ApplicationPools) { $o.appPools += [ordered]@{ name = $pool.Name; state = (S { [string]$pool.State } 'Unknown'); runtime = $pool.ManagedRuntimeVersion; identity = [string]$pool.ProcessModel.IdentityType } }
    $cfg = $sm.GetApplicationHostConfiguration()
    foreach ($f in @(S { $cfg.GetSection('webFarms').GetCollection() } @())) {
        $servers = @(); foreach ($sv in $f.GetCollection()) { $servers += [ordered]@{ address = $sv['address']; enabled = $sv['enabled']; httpPort = (S { $sv.GetChildElement('applicationRequestRouting')['httpPort'] }) } }
        $o.farms += [ordered]@{ name = $f['name']; enabled = $f['enabled']; servers = $servers }
    }
    foreach ($r in @(S { $cfg.GetSection('system.webServer/rewrite/globalRules').GetCollection() } @())) {
        $a = S { $r.GetChildElement('action') }; $m = S { $r.GetChildElement('match') }
        $o.globalRules += [ordered]@{ name = $r['name']; match = $(if ($m) { $m['url'] }); type = $(if ($a) { [string]$a['type'] }); url = $(if ($a) { $a['url'] }) }
    }
    [pscustomobject]$o
}

$code = 0
try {
    $P = Read-Params $ParamsFile
    $s = [ordered]@{ ok = $true; host = $env:COMPUTERNAME; user = "$env:USERDOMAIN\$env:USERNAME"; collectedAt = (Get-Date).ToString('s'); scriptVersion = '2.6.8' }
    $s.isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    Log "step 1/5: OS, CPU, disks (administrator: $($s.isAdmin))"
    $osr = Invoke-Timed 'OS/disks' 30 $osBlock
    $s.os = $null; $s.cpuLoad = $null; $s.disks = @()
    if ($osr) { $s.os = $osr.os; $s.cpuLoad = $osr.cpuLoad; $s.disks = @($osr.disks) }

    Log 'step 2/5: PM2'
    $pm = Get-Pm2List ([string]$P.pm2Home)
    $s.pm2State = $pm.state
    $s.pm2Home = $env:PM2_HOME; if (-not $s.pm2Home) { $s.pm2Home = Join-Path $env:USERPROFILE '.pm2' }
    $s.pm2 = @()
    foreach ($p in @($pm.list)) {
        if (-not $p) { continue }
        $up = $null; if ($p.uptime) { try { $up = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$p.uptime).LocalDateTime.ToString('s') } catch {} }
        $s.pm2 += [ordered]@{ name = $p.name; pmId = $p.pmId; status = $p.status; pid = $p.pid; cpu = $p.cpu; memMB = $p.memMB; restarts = $p.restarts
            startedAt = $up; cwd = $p.cwd; outLog = $p.outLog; errLog = $p.errLog; script = $p.script }
    }

    Log "step 3/5: IIS (PM2: $($pm.state), $(@($s.pm2).Count) processes)"
    $s.sites = @(); $s.appPools = @(); $s.farms = @(); $s.globalRules = @()
    $w3 = Get-Service W3SVC -ErrorAction SilentlyContinue
    $s.iis = if ($w3) { [string]$w3.Status } else { 'not installed' }
    if ($w3 -and (Test-Path -LiteralPath (Join-Path $env:windir 'system32\inetsrv\Microsoft.Web.Administration.dll'))) {
        if (-not $s.isAdmin) {
            $warnings.Add('IIS details skipped - the console is not running as administrator on this server (start it elevated, e.g. with the autostart task)')
        } else {
            $iis = Invoke-Timed 'IIS' 30 $iisBlock
            if ($iis) { $s.sites = @($iis.sites); $s.appPools = @($iis.appPools); $s.farms = @($iis.farms); $s.globalRules = @($iis.globalRules) }
        }
    }

    Log "step 4/5: health checks ($(@($P.healthChecks).Count))"
    $s.health = @()
    foreach ($h in @($P.healthChecks)) {
        if (-not $h) { continue }
        if ($h.port) { $r = Test-Http ([int]$h.port) ([string]$h.path) }
        else {
            $r = [ordered]@{ ok = $false; code = 0; ms = 0; error = $null }
            $site = $s.sites | Where-Object { $_.name -eq $h.site } | Select-Object -First 1
            if (-not @($s.sites).Count -and $w3) { $r.ok = ($w3.Status -eq 'Running'); if (-not $r.ok) { $r.error = "IIS service is $($w3.Status)" } }
            elseif (-not $site) { $r.error = "IIS site '$($h.site)' not found" }
            else { $r.ok = ($site.state -eq 'Started'); if (-not $r.ok) { $r.error = "Site state: $($site.state)" } }
        }
        $r.key = $h.key
        $s.health += $r
    }
    Log 'step 5/5: saving result'
    $s.warnings = @($warnings)
    Save-Result $ParamsFile $s
    Log 'done'
}
catch {
    Out-Line "ERROR: $($_.Exception.Message)"
    try { Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message; warnings = @($warnings) } } catch {}
    $code = 1
}
# hard exit: a timed-out background part can never keep this process alive
[Environment]::Exit($code)
