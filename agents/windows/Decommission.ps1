# v2.7 - Remove an application from THIS server (started by the console: "Remove application").
#   mode = inspect : read-only - reports what exists for each item
#   mode = remove  : stops + deletes PM2 processes, removes the IIS application / site, the ARR farm and the
#                    deployment folder (a copy of the shared config is saved first), cleans build leftovers.
# Never touches git repositories or source code. Every item is independent: one failure does not stop the others.
# Safety: a folder is only deleted when it is deep enough, not a system folder, and contains state.json or
# target.json (proof that the console created it). Anything else is left in place with a warning.
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

$script:Pm2ListFailed = $false
$script:AgentRootPath = ''

function Test-SafeRoot([string]$Path) {
    if (-not $Path) { return $false }
    $p = $Path.TrimEnd('\')
    if ($p -notmatch '^[A-Za-z]:\\[^\\]+\\.+') { return $false }
    if ($p -match '(?i)^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\)|Users|ProgramData)(\\|$)') { return $false }
    return $true
}

function Test-Managed([string]$Root) {
    return ((Test-Path -LiteralPath (Join-Path $Root 'state.json')) -or (Test-Path -LiteralPath (Join-Path $Root 'target.json')))
}

function Test-InsideRoot([string]$Path, [string]$Root) {
    if (-not $Path -or -not $Root) { return $false }
    $a = ([Environment]::ExpandEnvironmentVariables($Path)).TrimEnd('\').ToLower()
    $b = $Root.TrimEnd('\').ToLower()
    return ($a -eq $b -or $a.StartsWith($b + '\'))
}

function Get-Pm2Names {
    $names = @()
    try {
        $json = Get-CmdOutput 'pm2 jlist'
        if ($json -and $json.TrimStart().StartsWith('[')) {
            $names = @(($json | ConvertFrom-Json) | ForEach-Object { [string]$_.name })
        } else { $script:Pm2ListFailed = $true }
    } catch { $script:Pm2ListFailed = $true }
    return $names
}

function Get-IisFacts($it) {
    $r = [ordered]@{ site = $false; app = $false; path = $null; apps = 0 }
    if (-not $it.siteName) { return $r }
    if (-not (Test-Path -LiteralPath $script:AppCmd)) { return $r }
    $r.site = [bool](Get-CmdOutput "`"$script:AppCmd`" list site `"$($it.siteName)`"")
    if (-not $r.site) { return $r }
    $urlPath = ([string]$it.urlPath).Trim('/')
    if ($urlPath) {
        $id = "$($it.siteName)/$urlPath"
        $r.app = [bool](Get-CmdOutput "`"$script:AppCmd`" list app `"$id`"")
        if ($r.app) { $r.path = Get-CmdOutput "`"$script:AppCmd`" list vdir `"$id/`" /text:physicalPath" }
    } else {
        $r.app = $true
        $r.path = Get-CmdOutput "`"$script:AppCmd`" list vdir `"$($it.siteName)/`" /text:physicalPath"
        $apps = Get-CmdOutput "`"$script:AppCmd`" list app /site.name:`"$($it.siteName)`" /text:path"
        if ($apps) { $r.apps = @($apps -split "`r?`n" | Where-Object { $_.Trim() }).Count }
    }
    if ($r.path) { $r.path = [Environment]::ExpandEnvironmentVariables(([string]$r.path).Trim()) }
    return $r
}

function Get-ItemFacts($it, $Pm2Names) {
    $root = [string]$it.deployRoot
    $f = [ordered]@{ safe = (Test-SafeRoot $root); folder = $false; managed = $false; pm2 = @(); ports = @(); iis = $null }
    if ($f.safe) {
        $f.folder = [bool](Test-Path -LiteralPath $root)
        $f.managed = ($f.folder -and (Test-Managed $root))
    }
    if ($it.kind -eq 'service') {
        $f.pm2 = @(@("$($it.prefix)-gateway", "$($it.prefix)-blue", "$($it.prefix)-green") | Where-Object { @($Pm2Names) -contains $_ })
        $f.ports = @(@($it.ports) | Where-Object { $_ -and (Test-PortListening ([int]$_)) } | ForEach-Object { [int]$_ })
    } else {
        $f.iis = Get-IisFacts $it
    }
    return $f
}

# Deletes a folder tree: Remove-Item with retries (files may still be closing), then robocopy-from-empty
# (handles very deep node_modules trees and read-only files).
function Remove-Tree([string]$Path) {
    for ($i = 1; $i -le 3; $i++) {
        try { Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop; return $true }
        catch { Log "  delete attempt $i failed: $($_.Exception.Message)"; Start-Sleep -Seconds (2 * $i) }
    }
    $empty = Join-Path $env:TEMP ('empty-' + [guid]::NewGuid().ToString('N'))
    try {
        New-Item -ItemType Directory -Path $empty -Force | Out-Null
        & robocopy.exe $empty $Path /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
        $global:LASTEXITCODE = 0
        Remove-Item -LiteralPath $empty -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
        return $true
    } catch { return $false }
}

function Remove-ServiceItem($it, $actions, $warnings, $Pm2Names) {
    $root = [string]$it.deployRoot
    if ($it.switchMode -eq 'arr-farm' -and $it.farmName) {
        try {
            $sm = Get-ServerManager
            $farms = $sm.GetApplicationHostConfiguration().GetSection('webFarms').GetCollection()
            $farm = $null
            foreach ($f in $farms) { if ($f['name'] -eq $it.farmName) { $farm = $f; break } }
            if ($farm) { $farms.Remove($farm); $sm.CommitChanges(); [void]$actions.Add("Removed ARR web farm $($it.farmName)") }
            else { [void]$actions.Add("ARR web farm $($it.farmName) not found (already gone)") }
        } catch { [void]$warnings.Add("ARR web farm $($it.farmName) not removed: $($_.Exception.Message)") }
    }
    # gateway first (no new traffic reaches the slots), then the slots
    $slots = @(
        @{ name = "$($it.prefix)-gateway"; port = [int]$it.gatewayPort; dir = (Join-Path $root 'gateway') },
        @{ name = "$($it.prefix)-blue";    port = [int]$it.bluePort;    dir = (Join-Path $root 'blue') },
        @{ name = "$($it.prefix)-green";   port = [int]$it.greenPort;   dir = (Join-Path $root 'green') }
    )
    $removedAny = $false
    foreach ($s in $slots) {
        $known = (@($Pm2Names) -contains $s.name)
        if ($known -or $script:Pm2ListFailed) {
            if (Get-Command Remove-Pm2Slot -ErrorAction SilentlyContinue) { Remove-Pm2Slot $s.name $s.port $s.dir }
            else { Invoke-Cmd "pm2 delete `"$($s.name)`"" -AllowFail }
            if ($known) { [void]$actions.Add("Stopped and deleted PM2 process $($s.name)"); $removedAny = $true }
        } else {
            [void]$actions.Add("PM2 process $($s.name) not found (already gone)")
        }
    }
    if ($removedAny) { Invoke-Cmd 'pm2 save --force' -AllowFail }
    Start-Sleep -Seconds 2
    foreach ($port in @($it.ports)) {
        if ($port -and (Test-PortListening ([int]$port))) {
            $who = ''
            if (Get-Command Get-PortOwnerText -ErrorAction SilentlyContinue) { try { $who = Get-PortOwnerText ([int]$port) } catch {} }
            [void]$warnings.Add("Port $port is still in use $who")
        }
    }
}

function Remove-StaticItem($it, $actions, $warnings) {
    $root = [string]$it.deployRoot
    $iis = Get-IisFacts $it
    $urlPath = ([string]$it.urlPath).Trim('/')
    if (-not $iis.site) { [void]$actions.Add("IIS site '$($it.siteName)' not found (already gone)"); return }
    if ($urlPath) {
        $id = "$($it.siteName)/$urlPath"
        if (-not $iis.app) { [void]$actions.Add("IIS application $id not found (already gone)") }
        elseif (-not (Test-InsideRoot $iis.path $root)) { [void]$warnings.Add("IIS application $id points to '$($iis.path)', outside the deploy folder - left in place") }
        else { Invoke-Cmd "`"$script:AppCmd`" delete app `"$id`""; [void]$actions.Add("Removed IIS application $id") }
    } else {
        if ($it.siteName -ieq 'Default Web Site') { [void]$warnings.Add("IIS site 'Default Web Site' is never removed automatically - remove the application's files only") }
        elseif (-not (Test-InsideRoot $iis.path $root)) { [void]$warnings.Add("IIS site '$($it.siteName)' does not point into the deploy folder - left in place") }
        elseif ($iis.apps -gt 1) { [void]$warnings.Add("IIS site '$($it.siteName)' has other applications - left in place") }
        else { Invoke-Cmd "`"$script:AppCmd`" delete site `"$($it.siteName)`""; [void]$actions.Add("Removed IIS site $($it.siteName)") }
    }
    $pool = [string]$it.appPoolName
    if ($pool -and $pool -ine 'DefaultAppPool') {
        $exists = Get-CmdOutput "`"$script:AppCmd`" list apppool `"$pool`""
        $left = Get-CmdOutput "`"$script:AppCmd`" list app /apppool.name:`"$pool`""
        if ($exists -and -not $left) { Invoke-Cmd "`"$script:AppCmd`" delete apppool `"$pool`""; [void]$actions.Add("Removed application pool $pool") }
    }
}

function Remove-ItemFiles($it, $actions, $warnings) {
    $root = [string]$it.deployRoot
    if (-not (Test-SafeRoot $root)) { [void]$warnings.Add("'$root' is not a safe path to delete - left in place"); return }
    if (-not (Test-Path -LiteralPath $root)) { [void]$actions.Add("Folder $root not found (already gone)"); return }
    if (-not (Test-Managed $root)) { [void]$warnings.Add("Folder $root has no state.json / target.json, so it does not look like a console-created folder - left in place"); return }
    try {
        $keep = Join-Path $script:AgentRootPath ("removed\{0}-{1:yyyyMMdd-HHmmss}" -f $it.prefix, (Get-Date))
        Ensure-Dir $keep
        $shared = Join-Path $root 'shared'
        if (Test-Path -LiteralPath $shared) { Invoke-Robocopy -Source $shared -Dest (Join-Path $keep 'shared') }
        foreach ($f in @('state.json', 'target.json')) {
            $p = Join-Path $root $f
            if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination $keep -Force }
        }
        [void]$actions.Add("Saved a copy of the shared config (.env etc.) in $keep")
    } catch {
        [void]$warnings.Add("Could not save a copy of the shared config ($($_.Exception.Message)) - folder NOT deleted")
        return
    }
    if (Remove-Tree $root) { [void]$actions.Add("Deleted folder $root") }
    else { [void]$warnings.Add("Could not delete all of $root (files still in use?) - delete it manually") }
}

try {
    $P = Read-Params $ParamsFile
    $script:AgentRootPath = [string]$P.agentRoot
    $mode = [string]$P.mode
    Log "Decommission - mode: $mode"
    $items = @($P.items)
    $names = @()
    if (@($items | Where-Object { $_ -and $_.kind -eq 'service' }).Count -gt 0) {
        Set-Pm2Home ([string]$P.pm2Home)
        $names = @(Get-Pm2Names)
        if ($script:Pm2ListFailed) { Log 'WARNING: could not read the PM2 list - will try to delete the known process names anyway' }
    }

    $results = New-Object System.Collections.ArrayList
    foreach ($it in $items) {
        if (-not $it) { continue }
        $res = [ordered]@{ targetId = $it.targetId; ok = $true; error = $null; actions = @(); warnings = @(); facts = $null }
        $actions = New-Object System.Collections.ArrayList
        $warnings = New-Object System.Collections.ArrayList
        try {
            if ($mode -eq 'inspect') {
                $res.facts = Get-ItemFacts $it $names
            } else {
                Log "---- $($it.component) ($($it.env)) [$($it.kind)] $($it.deployRoot)"
                if ($it.kind -eq 'service') { Remove-ServiceItem $it $actions $warnings $names } else { Remove-StaticItem $it $actions $warnings }
                if ($P.deleteFiles) { Remove-ItemFiles $it $actions $warnings }
                else { [void]$actions.Add("Files kept in $($it.deployRoot) (deleting files was not selected)") }
            }
        } catch {
            $res.ok = $false
            $res.error = $_.Exception.Message
            Log "ERROR: $($res.error)"
        }
        $res.actions = @($actions)
        $res.warnings = @($warnings)
        [void]$results.Add($res)
    }

    # build / transfer leftovers of this application (inside the agent folder only)
    $cleanup = @()
    if ($mode -eq 'remove') {
        foreach ($d in @($P.cleanup)) {
            if (-not $d) { continue }
            $prefix = $script:AgentRootPath.TrimEnd('\') + '\'
            if ($script:AgentRootPath -and ([string]$d).StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $d)) {
                if (Remove-Tree $d) { $cleanup += "Removed $d" } else { $cleanup += "Could not remove $d" }
            }
        }
    }
    Save-Result $ParamsFile @{ ok = $true; mode = $mode; items = @($results); cleanup = @($cleanup); pm2ListFailed = $script:Pm2ListFailed }
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
