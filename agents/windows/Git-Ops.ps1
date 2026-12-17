# Git operations on a repository of a server.
#  read : info, diff, show
#  write: fetch, pull, push, checkout, create-branch, delete-branch, commit, tag, delete-tag, merge
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

$US = [string][char]0x1f

function Split-Fields([string]$Line, [int]$Count) { return $Line -split [regex]::Escape($US), $Count }

function Get-Info($Repo, [int]$Limit) {
    $r = [ordered]@{}
    $r.current = ((Invoke-Git $Repo @('rev-parse', '--abbrev-ref', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1)
    $r.head    = ((Invoke-Git $Repo @('rev-parse', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1)
    $r.remotes = @((Invoke-Git $Repo @('remote', '-v') -Quiet -AllowFail).lines | Where-Object { $_ -match '\(fetch\)' } | ForEach-Object { ($_ -split '\s+')[0..1] -join ' ' })

    $fmt = "%(refname)$US%(refname:short)$US%(objectname:short)$US%(committerdate:iso8601)$US%(authorname)$US%(upstream:short)$US%(upstream:track)$US%(subject)"
    $branches = @()
    foreach ($l in (Invoke-Git $Repo @('for-each-ref', "--format=$fmt", 'refs/heads', 'refs/remotes') -Quiet).lines) {
        if (-not $l) { continue }
        $f = Split-Fields $l 8
        if ($f[1] -match '/HEAD$') { continue }
        $branches += [ordered]@{ remote = $f[0].StartsWith('refs/remotes/'); name = $f[1]; commit = $f[2]; date = $f[3]; author = $f[4]; upstream = $f[5]; track = $f[6]; subject = $f[7] }
    }
    $r.branches = $branches

    $tfmt = "%(refname:short)$US%(objectname:short)$US%(*objectname:short)$US%(creatordate:iso8601)$US%(taggername)$US%(subject)"
    $tags = @()
    foreach ($l in (Invoke-Git $Repo @('for-each-ref', '--sort=-creatordate', "--format=$tfmt", 'refs/tags') -Quiet).lines) {
        if (-not $l) { continue }
        $f = Split-Fields $l 6
        $commit = $f[2]; if (-not $commit) { $commit = $f[1] }
        $tags += [ordered]@{ name = $f[0]; commit = $commit; date = $f[3]; tagger = $f[4]; subject = $f[5]; annotated = [bool]$f[2] }
    }
    $r.tags = $tags

    $commits = @()
    $lg = Invoke-Git $Repo @('log', "-n$Limit", "--pretty=format:%H$US%h$US%an$US%ae$US%aI$US%D$US%s") -Quiet -AllowFail
    foreach ($l in $lg.lines) {
        if (-not $l) { continue }
        $f = Split-Fields $l 7
        $commits += [ordered]@{ hash = $f[0]; short = $f[1]; author = $f[2]; email = $f[3]; date = $f[4]; refs = $f[5]; subject = $f[6] }
    }
    $r.commits = $commits

    $changes = @()
    foreach ($l in (Invoke-Git $Repo @('status', '--porcelain=v1', '-uall') -Quiet).lines) {
        if (-not $l -or $l.Length -lt 4) { continue }
        $changes += [ordered]@{ x = $l.Substring(0, 1); y = $l.Substring(1, 1); path = $l.Substring(3).Trim('"') }
    }
    $r.changes = $changes
    $ab = (Invoke-Git $Repo @('rev-list', '--left-right', '--count', '@{upstream}...HEAD') -Quiet -AllowFail)
    if ($ab.code -eq 0 -and $ab.lines[0]) { $p = $ab.lines[0] -split '\s+'; $r.behind = [int]$p[0]; $r.ahead = [int]$p[1] }
    return $r
}

function Limit-Lines($Lines, [int]$Max) {
    $arr = @($Lines)
    if ($arr.Count -gt $Max) { return @($arr[0..($Max - 1)] + "... (truncated, $($arr.Count - $Max) more lines)") }
    return $arr
}

try {
    $P = Read-Params $ParamsFile
    $repo = $P.repoPath
    if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) {
        if ($P.action -eq 'clone' -or ($P.repoUrl -and $P.action -ne 'info')) {
            if (-not $P.repoUrl) { throw "No RepoUrl configured" }
            Ensure-Dir (Split-Path -Parent $repo)
            Invoke-Cmd "git clone `"$($P.repoUrl)`" `"$repo`""
        } else { throw "Repository not found: $repo (configure RepoUrl and use Clone, or move the code to this server)" }
    }
    $who = @()
    if ($P.authorName)  { $who += @('-c', "user.name=$($P.authorName)") }
    if ($P.authorEmail) { $who += @('-c', "user.email=$($P.authorEmail)") }
    $remote = 'origin'; if ($P.remote) { $remote = $P.remote } else { $pd = (Invoke-Git $repo @('config', '--get', 'remote.pushDefault') -Quiet -AllowFail).lines | Select-Object -First 1; if ($pd) { $remote = $pd } }
    $res = [ordered]@{ ok = $true; action = $P.action }

    switch ($P.action) {
        'info'  { $res.info = Get-Info $repo ([int]$(if ($P.limit) { $P.limit } else { 60 })) }
        'clone' { Log "Repository ready at $repo" }
        'fetch' { Invoke-Git $repo @('fetch', '--all', '--prune', '--tags') | Out-Null }
        'pull'  { Invoke-Git $repo @('pull', '--ff-only') | Out-Null }
        'push'  { Invoke-Git $repo @('push', $remote, 'HEAD') | Out-Null }
        'checkout' {
            Invoke-Git $repo @('fetch', '--all', '--prune') -AllowFail | Out-Null
            Invoke-Git $repo @('checkout', $P.branch) | Out-Null
        }
        'create-branch' {
            $from = 'HEAD'; if ($P.fromRef) { $from = $P.fromRef }
            Invoke-Git $repo @('branch', $P.newBranch, $from) | Out-Null
            if ($P.checkout) { Invoke-Git $repo @('checkout', $P.newBranch) | Out-Null }
            if ($P.push) { Invoke-Git $repo @('push', '-u', $remote, $P.newBranch) | Out-Null }
        }
        'delete-branch' {
            $flag = '-d'; if ($P.force) { $flag = '-D' }
            Invoke-Git $repo @('branch', $flag, $P.branch) | Out-Null
            if ($P.push) { Invoke-Git $repo @('push', $remote, '--delete', $P.branch) | Out-Null }
        }
        'merge' {
            Invoke-Git $repo @($who + @('merge', '--no-ff', '--no-edit', $P.branch)) | Out-Null
            if ($P.push) { Invoke-Git $repo @('push', $remote, 'HEAD') | Out-Null }
        }
        'commit' {
            if ($P.files -and @($P.files).Count -gt 0) { Invoke-Git $repo (@('add', '--') + @($P.files)) | Out-Null }
            else { Invoke-Git $repo @('add', '-A') | Out-Null }
            $staged = (Invoke-Git $repo @('diff', '--cached', '--name-only') -Quiet).lines | Where-Object { $_ }
            if (-not $staged) { throw "Nothing to commit - no changes staged" }
            Log "Committing $(@($staged).Count) file(s)"
            $msgFile = "$ParamsFile.msg.txt"
            [System.IO.File]::WriteAllText($msgFile, [string]$P.message, (New-Object System.Text.UTF8Encoding($false)))
            try { Invoke-Git $repo @($who + @('commit', '-F', $msgFile)) | Out-Null } finally { Remove-Item -LiteralPath $msgFile -Force -ErrorAction SilentlyContinue }
            $res.commit = ((Invoke-Git $repo @('rev-parse', 'HEAD') -Quiet).lines | Select-Object -First 1)
            if ($P.push) { Invoke-Git $repo @('push', $remote, 'HEAD') | Out-Null; $res.pushed = $true }
        }
        'tag' {
            $ref = 'HEAD'; if ($P.ref) { $ref = $P.ref }
            $msgFile = "$ParamsFile.msg.txt"
            $m = [string]$P.tagMessage; if (-not $m) { $m = $P.tag }
            [System.IO.File]::WriteAllText($msgFile, $m, (New-Object System.Text.UTF8Encoding($false)))
            try { Invoke-Git $repo @($who + @('tag', '-a', $P.tag, $ref, '-F', $msgFile)) | Out-Null } finally { Remove-Item -LiteralPath $msgFile -Force -ErrorAction SilentlyContinue }
            $res.commit = ((Invoke-Git $repo @('rev-list', '-n', '1', $P.tag) -Quiet).lines | Select-Object -First 1)
            if ($P.push) { Invoke-Git $repo @('push', $remote, "refs/tags/$($P.tag)") | Out-Null; $res.pushed = $true }
        }
        'delete-tag' {
            Invoke-Git $repo @('tag', '-d', $P.tag) | Out-Null
            if ($P.push) { Invoke-Git $repo @('push', $remote, ":refs/tags/$($P.tag)") | Out-Null }
        }
        'diff' {
            $f = [string]$P.file
            $st = (Invoke-Git $repo @('status', '--porcelain=v1', '--', $f) -Quiet).lines | Select-Object -First 1
            if ($st -and $st.StartsWith('??')) {
                $full = Join-Path $repo $f
                $res.diff = Limit-Lines @("(new untracked file)") 1
                if ((Get-Item -LiteralPath $full).Length -lt 512KB) { $res.diff += Limit-Lines (Get-Content -LiteralPath $full) 1500 }
            } else {
                $res.diff = Limit-Lines (Invoke-Git $repo @('diff', 'HEAD', '--', $f) -Quiet).lines 1500
            }
        }
        'show' {
            $res.diff = Limit-Lines (Invoke-Git $repo @('show', '--stat', '--patch', '--format=commit %H%nAuthor: %an <%ae>%nDate:   %aI%n%n%B', $P.ref) -Quiet).lines 2500
        }
        default { throw "Unknown git action '$($P.action)'" }
    }
    if ($P.action -ne 'info' -and $P.action -ne 'diff' -and $P.action -ne 'show') {
        $res.head = ((Invoke-Git $repo @('rev-parse', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1)
        $res.branch = ((Invoke-Git $repo @('rev-parse', '--abbrev-ref', 'HEAD') -Quiet -AllowFail).lines | Select-Object -First 1)
    }
    Save-Result $ParamsFile $res
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
