# v2.2 - Read-only readiness check of a SOURCE or TARGET server for a deployment.
# Never installs or changes anything. Returns a list of checks: ok | warn | fail, with a fix hint.
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

$results = New-Object System.Collections.ArrayList
function Add-Check([string]$Group, [string]$Name, [string]$Status, [string]$Detail, [string]$Fix = '') {
    [void]$results.Add([ordered]@{ group = $Group; name = $Name; status = $Status; detail = $Detail; fix = $Fix })
}
function Ver([string]$cmd) { $v = Get-CmdOutput $cmd; if ($v) { return (($v -split "`r?`n")[0]).Trim() } return $null }

try {
    $P = Read-Params $ParamsFile
    $need = $P.need
    Add-Check 'Server' 'Account' 'ok' "$env:USERDOMAIN\$env:USERNAME on $env:COMPUTERNAME"

    # ---------- tools
    if ($need.git) {
        $v = Ver 'git --version'
        if ($v) { Add-Check 'Tools' 'Git' 'ok' $v } else { Add-Check 'Tools' 'Git' 'fail' 'git not found' 'Install Git for Windows for all users' }
    }
    if ($need.node) {
        $n = Ver 'node -v'; $m = Ver 'npm -v'
        if ($n -and $m) { Add-Check 'Tools' 'Node.js / npm' 'ok' "node $n / npm $m" } else { Add-Check 'Tools' 'Node.js / npm' 'fail' 'node or npm not found for this account' 'Install Node.js LTS for all users' }
    }
    if ($need.python) {
        $py = $P.pythonExe
        if (-not $py) { $c = Get-Command python.exe -ErrorAction SilentlyContinue; if ($c -and $c.Source -notmatch 'WindowsApps') { $py = $c.Source } }
        $v = $null; if ($py) { try { $v = (& $py --version 2>&1 | Select-Object -First 1) } catch {} }
        if ($v) { Add-Check 'Tools' 'Python' 'ok' "$v ($py)" } else { Add-Check 'Tools' 'Python' 'fail' 'python.exe not found for the deployment account' 'Install Python for all users and set the Python executable on the server card' }
    }
    if ($need.pm2) {
        Set-Pm2Home $P.pm2Home
        if (Test-Command 'pm2') { Add-Check 'Tools' 'PM2' 'ok' 'pm2 available' } else { Add-Check 'Tools' 'PM2' 'fail' 'pm2 not found' 'npm install -g pm2 (as the deployment account)' }
    }
    if ($need.iis) {
        $w3 = Get-Service W3SVC -ErrorAction SilentlyContinue
        if ($w3 -and $w3.Status -eq 'Running' -and (Test-Path -LiteralPath $script:AppCmd)) { Add-Check 'Tools' 'IIS' 'ok' 'W3SVC running' }
        elseif ($w3) { Add-Check 'Tools' 'IIS' 'fail' "W3SVC is $($w3.Status)" 'Start the World Wide Web Publishing Service' }
        else { Add-Check 'Tools' 'IIS' 'fail' 'IIS not installed' 'Install the Web Server (IIS) role' }
    }
    if ($need.arr) {
        $arr = Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'IIS\Application Request Routing\requestRouter.dll')
        $rw = Test-Path -LiteralPath (Join-Path $env:windir 'system32\inetsrv\rewrite.dll')
        if ($arr -and $rw) { Add-Check 'Tools' 'ARR + URL Rewrite' 'ok' 'installed' } else { Add-Check 'Tools' 'ARR + URL Rewrite' 'fail' "ARR: $arr, Rewrite: $rw" 'Install IIS URL Rewrite and Application Request Routing' }
    }

    # ---------- repository (source)
    if ($P.repo) {
        $r = $P.repo
        if (-not (Test-Path -LiteralPath $r.path)) {
            if ($r.url) { Add-Check 'Repository' 'Folder' 'warn' "$($r.path) does not exist" 'It will be cloned from the Git remote URL on first deploy' }
            else { Add-Check 'Repository' 'Folder' 'fail' "$($r.path) does not exist" 'Use Move code, create the folder, or set a Git remote URL' }
        } elseif (-not (Test-Path -LiteralPath (Join-Path $r.path '.git'))) {
            Add-Check 'Repository' 'Git' 'fail' "$($r.path) is not a git repository" 'Use "Initialize git" in the Add-application wizard or the Git tab'
        } else {
            Add-Check 'Repository' 'Folder' 'ok' $r.path
            $cur = (Invoke-Git $r.path @('rev-parse', '--abbrev-ref', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1
            if ($r.branch) {
                $hasLocal = (Invoke-Git $r.path @('rev-parse', '--verify', '--quiet', "refs/heads/$($r.branch)") -Quiet -AllowFail).code -eq 0
                $remotes = @((Invoke-Git $r.path @('remote') -Quiet -AllowFail).lines | Where-Object { $_ })
                $hasRemote = $false
                foreach ($rm in $remotes) { if ((Invoke-Git $r.path @('rev-parse', '--verify', '--quiet', "refs/remotes/$rm/$($r.branch)") -Quiet -AllowFail).code -eq 0) { $hasRemote = $true } }
                if ($hasLocal -or $hasRemote) { Add-Check 'Repository' "Branch $($r.branch)" 'ok' "current: $cur" }
                else { Add-Check 'Repository' "Branch $($r.branch)" 'fail' "branch not found (current: $cur)" 'Create the branch or change the environment branch' }
                if (-not $remotes.Count) { Add-Check 'Repository' 'Remote' 'warn' 'no git remote configured' 'Fine for local-only repos; set a remote to push tags' }
                else { Add-Check 'Repository' 'Remote' 'ok' ($remotes -join ', ') }
            }
            $dirty = @((Invoke-Git $r.path @('status', '--porcelain') -Quiet -AllowFail).lines | Where-Object { $_ }).Count
            if ($dirty) { Add-Check 'Repository' 'Working tree' 'warn' "$dirty uncommitted change(s)" 'Commit them (Git tab) or deploy with sync mode "none" on purpose' }
            else { Add-Check 'Repository' 'Working tree' 'ok' 'clean' }
        }
    }

    # ---------- folders
    foreach ($f in @($P.paths)) {
        if (-not $f) { continue }
        try {
            Ensure-Dir $f.path
            $probe = Join-Path $f.path ".write-test-$PID"
            [System.IO.File]::WriteAllText($probe, 'x'); Remove-Item -LiteralPath $probe -Force
            Add-Check 'Folders' $f.label 'ok' $f.path
        } catch { Add-Check 'Folders' $f.label 'fail' "$($f.path): $($_.Exception.Message)" 'Check the drive exists and the deployment account can write' }
    }

    # ---------- ports
    $pm2Pids = @{}
    if ($need.pm2 -and (Test-Command 'pm2')) {
        $json = Get-Pm2Json
        if ($json -and $json.IndexOf('[') -ge 0) {
            try { foreach ($p in ($json.Substring($json.IndexOf('[')) | ConvertFrom-Json)) { if ($p.pid) { $pm2Pids[[int]$p.pid] = $p.name } } } catch {}
        }
    }
    foreach ($pt in @($P.ports)) {
        if (-not $pt -or -not $pt.port) { continue }
        $c = Get-NetTCPConnection -LocalPort ([int]$pt.port) -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $c) { Add-Check 'Ports' "$($pt.label) :$($pt.port)" 'ok' 'free'; continue }
        $owner = $pm2Pids[[int]$c.OwningProcess]
        if (-not $owner) {
            # PM2 cluster workers: check parent
            $pp = (Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue)
            if ($pp) { $owner = $pm2Pids[[int]$pp.ParentProcessId] }
        }
        $allowed = @($pt.allow)
        if ($owner -and $allowed -contains $owner) { Add-Check 'Ports' "$($pt.label) :$($pt.port)" 'ok' "in use by $owner (this component)" }
        else {
            $pn = (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName
            Add-Check 'Ports' "$($pt.label) :$($pt.port)" 'fail' "in use by PID $($c.OwningProcess) $pn $owner" 'Choose another port or stop the process using it'
        }
    }

    # ---------- IIS sites / paths
    foreach ($s in @($P.sites)) {
        if (-not $s -or -not $s.site) { continue }
        $exists = [bool](Get-CmdOutput "`"$script:AppCmd`" list site `"$($s.site)`" /text:name")
        if (-not $exists) {
            if ($s.bindings) { Add-Check 'IIS' "Site $($s.site)" 'warn' 'does not exist' "Will be created with bindings $($s.bindings)" }
            else { Add-Check 'IIS' "Site $($s.site)" 'fail' 'does not exist' 'Create the site in IIS or set bindings on the deploy target' }
            continue
        }
        Add-Check 'IIS' "Site $($s.site)" 'ok' 'exists'
        if ($s.path) {
            $app = "$($s.site)/$($s.path.Trim('/'))"
            if (Get-CmdOutput "`"$script:AppCmd`" list app `"$app`" /text:name") {
                $phys = Get-CmdOutput "`"$script:AppCmd`" list vdir `"$app/`" /text:physicalPath"
                if ($phys -and $s.deployRoot -and $phys.Trim().ToLower().StartsWith($s.deployRoot.ToLower())) { Add-Check 'IIS' "Path /$($s.path.Trim('/'))" 'ok' "managed: $phys" }
                else { Add-Check 'IIS' "Path /$($s.path.Trim('/'))" 'warn' "exists, currently $phys" 'First deploy switches it to the blue/green folder of this target - check it is not used by another app' }
            } else { Add-Check 'IIS' "Path /$($s.path.Trim('/'))" 'ok' 'free - will be created on first deploy' }
        }
    }

    # ---------- disk
    foreach ($d in @($P.disks)) {
        if (-not $d) { continue }
        $q = (Split-Path -Qualifier $d).TrimEnd(':')
        $drv = Get-PSDrive -Name $q -ErrorAction SilentlyContinue
        if (-not $drv) { Add-Check 'Disk' "${q}:" 'fail' 'drive not found'; continue }
        $gb = [math]::Round($drv.Free / 1GB, 1)
        if ($gb -lt 2) { Add-Check 'Disk' "${q}:" 'fail' "$gb GB free" 'Free disk space' }
        elseif ($gb -lt 10) { Add-Check 'Disk' "${q}:" 'warn' "$gb GB free" }
        else { Add-Check 'Disk' "${q}:" 'ok' "$gb GB free" }
    }

    Save-Result $ParamsFile @{ ok = $true; results = $results }
    exit 0
} catch {
    Add-Check 'Server' 'Preflight' 'fail' $_.Exception.Message
    Save-Result $ParamsFile @{ ok = $true; results = $results }
    exit 0
}
