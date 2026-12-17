# Runs on the SOURCE server: update the repo, build components, stage packages.
#   mode = deploy   -> one package folder per component under packageRoot\<component>
#   mode = snapshot -> whole working tree under packageRoot\snapshot (code move)
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

try {
    $P = Read-Params $ParamsFile
    $repo = $P.repoPath

    # 1. repository
    if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) {
        if (-not $P.repoUrl) { throw "Repository not found at $repo and no RepoUrl configured to clone it" }
        Ensure-Dir (Split-Path -Parent $repo)
        Invoke-Cmd "git clone `"$($P.repoUrl)`" `"$repo`""
    }
    $branch = $P.branch
    # v2.2.1: repos without a git remote (code kept and updated in place) are used as they are
    $syncMode = [string]$P.syncMode
    $remotes = Get-CmdOutput "git -C `"$repo`" remote"
    if (-not $remotes -and $syncMode -in @('pull', 'reset')) {
        Log "No git remote configured - deploying the working tree as it is (sync mode '$syncMode' skipped)"
        $syncMode = 'none'
    }
    # v2.3: deploying a branch / commit / tag from a repo without a remote -> check it out first (clean tree only)
    if ($syncMode -eq 'none' -and ($branch -or $P.commit)) {
        $curB = Get-CmdOutput "git -C `"$repo`" rev-parse --abbrev-ref HEAD"
        $want = $branch; if ($P.commit) { $want = [string]$P.commit }
        $curC = Get-CmdOutput "git -C `"$repo`" rev-parse HEAD"
        $wantC = Get-CmdOutput "git -C `"$repo`" rev-parse --verify --quiet `"$want^{commit}`""
        if (-not $wantC) { throw "Branch / commit '$want' not found in $repo" }
        if ($curC -ne $wantC -or ($branch -and -not $P.commit -and $curB -ne $branch)) {
            $pending = Get-CmdOutput "git -C `"$repo`" status --porcelain"
            if ($pending) { throw "Cannot switch $repo to '$want': it has uncommitted changes. Commit or stash them first." }
            if ($P.commit) { Invoke-Cmd "git checkout --detach `"$want`"" $repo } else { Invoke-Cmd "git checkout `"$branch`"" $repo }
            Log "Source repository switched from '$curB' to '$want' for this deployment (it stays there afterwards)"
        }
    }
    switch ($syncMode) {
        'reset' {
            Invoke-Cmd 'git fetch --all --prune' $repo
            if ($branch) { Invoke-Cmd "git checkout -f `"$branch`"" $repo }
            if ($P.commit) { Invoke-Cmd "git reset --hard $($P.commit)" $repo }
            else { Invoke-Cmd "git reset --hard `"origin/$branch`"" $repo }
        }
        'pull' {
            Invoke-Cmd 'git fetch --all --prune' $repo
            if ($branch) { Invoke-Cmd "git checkout `"$branch`"" $repo }
            Invoke-Cmd 'git pull --ff-only' $repo
            if ($P.commit) { Invoke-Cmd "git checkout $($P.commit)" $repo }
        }
        default {
            Log "Sync mode 'none' - using the working tree as it is"
            if ($branch) {
                $cur = Get-CmdOutput "git -C `"$repo`" rev-parse --abbrev-ref HEAD"
                if ($cur -and $cur -ne $branch) { Log "WARNING: repo is on '$cur', requested '$branch' - not switching (sync mode none)" }
            }
        }
    }
    $commit = Get-CmdOutput "git -C `"$repo`" rev-parse HEAD"
    $message = Get-CmdOutput "git -C `"$repo`" log -1 --pretty=%s"
    $dirty = Get-CmdOutput "git -C `"$repo`" status --porcelain"
    if ($dirty) { Log "Note: working tree has uncommitted changes" }
    Log "HEAD $commit - $message"

    Ensure-Dir $P.packageRoot
    $baseExclude = @('.git', 'node_modules', '.venv', 'venv', '__pycache__', '.deploy')
    $result = [ordered]@{ ok = $true; commit = $commit; commitMessage = $message; dirty = [bool]$dirty; components = @{} }

    if ($P.mode -eq 'snapshot') {
        $dest = Join-Path $P.packageRoot 'snapshot'
        $ex = @('node_modules', '.venv', 'venv', '__pycache__')
        if (-not $P.includeGit) { $ex += '.git' }
        Invoke-Robocopy -Source $repo -Dest $dest -Mirror -ExcludeDirs $ex
        $result.snapshot = $dest
    }
    else {
        foreach ($c in @($P.components)) {
            Log "---- component $($c.code) ($($c.runtime), $($c.hostingMode))"
            $src = $repo
            if ($c.subdir -and $c.subdir -ne '.') { $src = Join-Path $repo $c.subdir }
            if (-not (Test-Path -LiteralPath $src)) { throw "Component folder not found: $src" }

            if ($c.buildCommand) {
                Log "Building $($c.code)"
                Invoke-Cmd $c.buildCommand $src
            }
            $out = $src
            if ($c.hostingMode -eq 'iis-static') {
                $od = $c.buildOutputDir; if (-not $od) { $od = 'dist' }
                $out = Join-Path $src $od
                if (-not (Test-Path -LiteralPath $out)) { throw "Build output not found: $out (check BuildOutputDir / BuildCommand)" }
            } elseif ($c.buildOutputDir) {
                $out = Join-Path $src $c.buildOutputDir
            }
            $dest = Join-Path $P.packageRoot ($c.code -replace '[^A-Za-z0-9._-]', '_')
            $exDirs = @($baseExclude); $exFiles = @()
            foreach ($e in @($c.exclude)) { if ($e) { if ($e -match '\.[A-Za-z0-9]+$' -or $e -match '\*') { $exFiles += $e } else { $exDirs += $e } } }
            Invoke-Robocopy -Source $out -Dest $dest -Mirror -ExcludeDirs $exDirs -ExcludeFiles $exFiles
            $info = [ordered]@{ component = $c.code; commit = $commit; branch = $branch; builtOn = $env:COMPUTERNAME; builtAt = (Get-Date).ToString('s'); jobId = $P.jobId }
            Ensure-Dir (Join-Path $dest '.deploy')
            [System.IO.File]::WriteAllText((Join-Path $dest '.deploy\release.json'), ($info | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
            $count = (Get-ChildItem -LiteralPath $dest -Recurse -File | Measure-Object).Count
            Log "Packaged $count files -> $dest"
            $result.components[$c.code] = $dest
        }
    }

    # keep only the newest N package folders for this app
    $appPkgDir = Split-Path -Parent $P.packageRoot
    $keep = [int]$P.keepPackages; if ($keep -lt 1) { $keep = 5 }
    Get-ChildItem -LiteralPath $appPkgDir -Directory | Sort-Object LastWriteTime -Descending | Select-Object -Skip $keep |
        ForEach-Object { Log "Removing old package $($_.Name)"; Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }

    Save-Result $ParamsFile $result
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
