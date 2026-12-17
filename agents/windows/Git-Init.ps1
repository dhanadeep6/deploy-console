# v2.2 - Check or initialise a git repository for an application.
#   action = check : report folder / git / branch / remotes (read-only)
#   action = init  : clone (if missing + url) or git init, .gitignore, first commit,
#                    remote, push branch, annotated tag + push tag
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

$ignore = @{
    common = @('.env', '.env.*', '!.env.example', 'logs/', '*.log', '.deploy/', 'Thumbs.db', '.DS_Store')
    node   = @('node_modules/', 'dist/', 'build/', '.vite/', 'coverage/')
    python = @('.venv/', 'venv/', '__pycache__/', '*.pyc', '.pytest_cache/')
}

try {
    $P = Read-Params $ParamsFile
    $repo = $P.repoPath
    $res = [ordered]@{ ok = $true; path = $repo; exists = (Test-Path -LiteralPath $repo) }
    $res.isGit = $res.exists -and (Test-Path -LiteralPath (Join-Path $repo '.git'))
    if ($P.action -eq 'check') {
        if ($res.exists) { $res.files = @(Get-ChildItem -LiteralPath $repo -Force | Select-Object -First 30 | ForEach-Object { $_.Name }) }
        if ($res.isGit) {
            $res.branch = (Invoke-Git $repo @('rev-parse', '--abbrev-ref', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1
            $res.remotes = @((Invoke-Git $repo @('remote', '-v') -Quiet -AllowFail).lines | Where-Object { $_ -match '\(push\)' })
            $res.commits = [int](((Invoke-Git $repo @('rev-list', '--count', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1) -as [int])
            $res.tags = @((Invoke-Git $repo @('tag', '--sort=-creatordate') -Quiet -AllowFail).lines | Where-Object { $_ } | Select-Object -First 10)
        }
        $res.git = Get-CmdOutput 'git --version'
        Save-Result $ParamsFile $res; exit 0
    }

    if (-not (Get-CmdOutput 'git --version')) { throw "git is not installed on $env:COMPUTERNAME" }
    $branch = $P.branch; if (-not $branch) { $branch = 'main' }
    $remote = $P.remoteName; if (-not $remote) { $remote = 'origin' }
    $who = @()
    if ($P.authorName)  { $who += @('-c', "user.name=$($P.authorName)") }
    if ($P.authorEmail) { $who += @('-c', "user.email=$($P.authorEmail)") }

    # 1. repository
    if (-not $res.exists -and $P.remoteUrl) {
        Ensure-Dir (Split-Path -Parent $repo)
        Log "Cloning $($P.remoteUrl)"
        Invoke-Cmd "git clone `"$($P.remoteUrl)`" `"$repo`""
    } elseif (-not $res.isGit) {
        Ensure-Dir $repo
        Log "Initialising git in $repo"
        Invoke-Git $repo @('init') | Out-Null
        Invoke-Git $repo @('symbolic-ref', 'HEAD', "refs/heads/$branch") | Out-Null
    } else { Log "Repository already exists - only missing steps are done" }
    Invoke-Cmd "git config --global --add safe.directory `"$($repo -replace '\\','/')`"" -AllowFail

    # 2. .gitignore (append missing lines, never removes)
    $gi = Join-Path $repo '.gitignore'
    $want = @($ignore.common)
    foreach ($k in @($P.presets)) { if ($ignore.ContainsKey($k)) { $want += $ignore[$k] } }
    $have = @(); if (Test-Path -LiteralPath $gi) { $have = @(Get-Content -LiteralPath $gi) }
    $add = @($want | Where-Object { $have -notcontains $_ })
    if ($add.Count) { Add-Content -LiteralPath $gi -Value (@('', '# added by Deploy Console') + $add) -Encoding UTF8; Log ".gitignore: added $($add -join ' ')" }

    # 3. secrets must not be tracked
    $tracked = @((Invoke-Git $repo @('ls-files', '--', '.env', '*/.env') -Quiet -AllowFail).lines | Where-Object { $_ })
    foreach ($t in $tracked) { Invoke-Git $repo @('rm', '--cached', '--quiet', '--', $t) -AllowFail | Out-Null; Log "WARNING: $t was tracked - removed from git index (file kept on disk)" }

    # 4. first / pending commit
    Invoke-Git $repo @('add', '-A') | Out-Null
    $staged = @((Invoke-Git $repo @('diff', '--cached', '--name-only') -Quiet -AllowFail).lines | Where-Object { $_ })
    $hasHead = (Invoke-Git $repo @('rev-parse', '--verify', '--quiet', 'HEAD') -Quiet -AllowFail).code -eq 0
    if ($staged.Count) {
        $msg = $P.commitMessage; if (-not $msg) { if ($hasHead) { $msg = 'Commit pending changes (Deploy Console)' } else { $msg = 'Initial commit (Deploy Console)' } }
        $mf = "$ParamsFile.msg.txt"; [System.IO.File]::WriteAllText($mf, $msg, (New-Object System.Text.UTF8Encoding($false)))
        try { Invoke-Git $repo @($who + @('commit', '-F', $mf)) | Out-Null } finally { Remove-Item -LiteralPath $mf -Force -ErrorAction SilentlyContinue }
        Log "Committed $($staged.Count) file(s)"
    } elseif (-not $hasHead) { throw "Nothing to commit - the folder $repo is empty" }
    $cur = (Invoke-Git $repo @('rev-parse', '--abbrev-ref', 'HEAD') -Quiet).lines | Select-Object -First 1
    if ($cur -ne $branch) {
        $exists = (Invoke-Git $repo @('rev-parse', '--verify', '--quiet', "refs/heads/$branch") -Quiet -AllowFail).code -eq 0
        if (-not $exists) { Invoke-Git $repo @('branch', $branch) | Out-Null; Log "Created branch $branch from $cur" }
    }

    # 5. remote
    $remotes = @((Invoke-Git $repo @('remote') -Quiet -AllowFail).lines | Where-Object { $_ })
    if ($P.remoteUrl -and $remotes -notcontains $remote) { Invoke-Git $repo @('remote', 'add', $remote, $P.remoteUrl) | Out-Null; $remotes += $remote }
    if ($remotes -contains $remote) { Invoke-Git $repo @('config', 'remote.pushDefault', $remote) -AllowFail | Out-Null }
    $canPush = $P.push -and ($remotes -contains $remote)
    if ($P.push -and -not $canPush) { Log "No remote '$remote' configured - branch and tag stay local (push later from the Git tab)" }
    if ($canPush) { Invoke-Git $repo @('push', '-u', $remote, $branch) | Out-Null; $res.pushed = $true }

    # 6. tag / release
    if ($P.tag) {
        $tagExists = (Invoke-Git $repo @('rev-parse', '--verify', '--quiet', "refs/tags/$($P.tag)") -Quiet -AllowFail).code -eq 0
        if ($tagExists) { Log "Tag $($P.tag) already exists - not recreated" }
        else {
            $tf = "$ParamsFile.tag.txt"; $tm = $P.tagMessage; if (-not $tm) { $tm = $P.tag }
            [System.IO.File]::WriteAllText($tf, $tm, (New-Object System.Text.UTF8Encoding($false)))
            try { Invoke-Git $repo @($who + @('tag', '-a', $P.tag, $branch, '-F', $tf)) | Out-Null } finally { Remove-Item -LiteralPath $tf -Force -ErrorAction SilentlyContinue }
            Log "Created tag $($P.tag)"
        }
        if ($canPush) { Invoke-Git $repo @('push', $remote, "refs/tags/$($P.tag)") | Out-Null; $res.tagPushed = $true }
        $res.tagCommit = (Invoke-Git $repo @('rev-list', '-n', '1', $P.tag) -Quiet).lines | Select-Object -First 1
    }
    $res.commit = (Invoke-Git $repo @('rev-parse', 'HEAD') -Quiet).lines | Select-Object -First 1
    $res.branch = $branch
    Save-Result $ParamsFile $res
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
