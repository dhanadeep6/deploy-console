# v2.3 - Git branches page: graph, merge pre-check, merge, whitelisted command console.
# Never pushes. Merge refuses to run with uncommitted changes and always returns to the original branch.
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

$US = [string][char]0x1f
function Lines($r) { return @($r.lines | Where-Object { $_ -ne $null -and "$_" -ne '' }) }
function Git-Ok($Repo, [string[]]$A) { return (Invoke-Git $Repo $A -Quiet -AllowFail).code -eq 0 }
function Git-One($Repo, [string[]]$A) { return (Lines (Invoke-Git $Repo $A -Quiet -AllowFail)) | Select-Object -First 1 }

try {
    $P = Read-Params $ParamsFile
    $repo = $P.repoPath
    if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) { throw "Not a git repository: $repo" }
    $who = @()
    if ($P.authorName)  { $who += @('-c', "user.name=$($P.authorName)") }
    if ($P.authorEmail) { $who += @('-c', "user.email=$($P.authorEmail)") }
    $res = [ordered]@{ ok = $true }

    switch ($P.action) {
        'graph' {
            $limit = [int]$P.limit; if ($limit -lt 20) { $limit = 300 }
            $g = [ordered]@{}
            $g.current = Git-One $repo @('rev-parse', '--abbrev-ref', 'HEAD')
            $g.head = Git-One $repo @('rev-parse', 'HEAD')
            $g.dirty = @(Lines (Invoke-Git $repo @('status', '--porcelain') -Quiet -AllowFail)).Count
            $g.remotes = @(Lines (Invoke-Git $repo @('remote') -Quiet -AllowFail))
            $branches = @()
            foreach ($l in Lines (Invoke-Git $repo @('for-each-ref', "--format=%(refname)$US%(refname:short)$US%(objectname)$US%(upstream:track)$US%(committerdate:iso8601-strict)", 'refs/heads', 'refs/remotes') -Quiet)) {
                $f = $l -split [regex]::Escape($US), 5
                if ($f[1] -match '/HEAD$' -or $f[1] -eq 'origin') { continue }
                $branches += [ordered]@{ name = $f[1]; remote = $f[0].StartsWith('refs/remotes/'); commit = $f[2]; track = $f[3]; date = $f[4] }
            }
            $g.branches = $branches
            $tags = @()
            foreach ($l in Lines (Invoke-Git $repo @('for-each-ref', '--sort=-creatordate', "--format=%(refname:short)$US%(objectname)$US%(*objectname)", 'refs/tags') -Quiet)) {
                $f = $l -split [regex]::Escape($US), 3
                $c = $f[2]; if (-not $c) { $c = $f[1] }
                $tags += [ordered]@{ name = $f[0]; commit = $c }
            }
            $g.tags = $tags
            $commits = @()
            $lg = Invoke-Git $repo @('log', '--all', '--topo-order', "-n$limit", "--format=%H$US%P$US%an$US%aI$US%s") -Quiet -AllowFail
            foreach ($l in Lines $lg) {
                $f = $l -split [regex]::Escape($US), 5
                $commits += [ordered]@{ hash = $f[0]; parents = @(($f[1] -split ' ') | Where-Object { $_ }); author = $f[2]; date = $f[3]; subject = $f[4] }
            }
            $g.commits = $commits
            $res.graph = $g
        }
        'mergecheck' {
            $s = [string]$P.source; $t = [string]$P.target
            foreach ($b in @($s, $t)) { if (-not (Git-Ok $repo @('rev-parse', '--verify', '--quiet', "$b^{commit}"))) { throw "Branch or ref '$b' not found" } }
            $c = [ordered]@{ source = $s; target = $t }
            $c.dirty = @(Lines (Invoke-Git $repo @('status', '--porcelain') -Quiet -AllowFail)).Count
            $c.ahead = [int](Git-One $repo @('rev-list', '--count', "$t..$s"))
            $c.behind = [int](Git-One $repo @('rev-list', '--count', "$s..$t"))
            $c.commits = @()
            foreach ($l in Lines (Invoke-Git $repo @('log', '-n50', "--format=%h$US%s$US%an", "$t..$s") -Quiet -AllowFail)) {
                $f = $l -split [regex]::Escape($US), 3
                $c.commits += [ordered]@{ hash = $f[0]; subject = $f[1]; author = $f[2] }
            }
            $c.files = @(Lines (Invoke-Git $repo @('diff', '--name-status', "$t...$s") -Quiet -AllowFail) | Select-Object -First 300)
            if ($c.ahead -eq 0) { $c.status = 'up-to-date'; $c.conflicts = @() }
            else {
                $mt = Invoke-Git $repo @('merge-tree', '--write-tree', '--name-only', '--no-messages', $t, $s) -Quiet -AllowFail
                $ml = Lines $mt
                if ($mt.code -eq 0) { $c.status = 'clean'; $c.conflicts = @() }
                elseif ($mt.code -eq 1) { $c.status = 'conflicts'; $c.conflicts = @($ml | Select-Object -Skip 1) }
                else { $c.status = 'unknown'; $c.conflicts = @(); $c.note = "Conflict pre-check needs Git 2.38 or newer: $($ml -join ' ')" }
            }
            $res.check = $c
        }
        'merge' {
            $s = [string]$P.source; $t = [string]$P.target
            $dirty = @(Lines (Invoke-Git $repo @('status', '--porcelain') -Quiet -AllowFail))
            if ($dirty.Count) { throw "The working tree has $($dirty.Count) uncommitted change(s). Commit or stash them first." }
            if (-not (Git-Ok $repo @('rev-parse', '--verify', '--quiet', "refs/heads/$t"))) { throw "Target '$t' must be a local branch" }
            $orig = Git-One $repo @('rev-parse', '--abbrev-ref', 'HEAD')
            Log "Current branch: $orig"
            $mf = "$ParamsFile.msg.txt"
            [System.IO.File]::WriteAllText($mf, [string]$P.message, (New-Object System.Text.UTF8Encoding($false)))
            try {
                if ($orig -ne $t) { Invoke-Git $repo @('checkout', $t) | Out-Null }
                $mergeArgs = @('merge', '-F', $mf)
                if ($P.noFastForward) { $mergeArgs += '--no-ff' }
                $m = Invoke-Git $repo ($who + $mergeArgs + @($s)) -AllowFail
                if ($m.code -ne 0) {
                    $conf = @(Lines (Invoke-Git $repo @('diff', '--name-only', '--diff-filter=U') -Quiet -AllowFail))
                    Invoke-Git $repo @('merge', '--abort') -AllowFail | Out-Null
                    throw "Merge stopped with conflicts in: $($conf -join ', '). Nothing was changed - resolve on your machine, commit, then merge again."
                }
                $res.commit = Git-One $repo @('rev-parse', 'HEAD')
                Log "Merged $s into $t -> $($res.commit)"
            } finally {
                Remove-Item -LiteralPath $mf -Force -ErrorAction SilentlyContinue
                $now = Git-One $repo @('rev-parse', '--abbrev-ref', 'HEAD')
                if ($orig -and $orig -ne 'HEAD' -and $now -ne $orig) { Invoke-Git $repo @('checkout', $orig) -AllowFail | Out-Null; Log "Back on $orig" }
            }
            $res.source = $s; $res.target = $t
        }
        'command' {
            $a = @($P.args)
            $allowed = @('status','log','diff','show','branch','checkout','switch','merge','tag','add','commit','restore','reset','stash','fetch','pull','revert','cherry-pick','rebase','describe','shortlog','rev-parse','ls-files','blame','remote','mv','rm','grep','reflog','merge-base','rev-list','cat-file')
            if (-not $a.Count -or $allowed -notcontains $a[0]) { throw "git $($a[0]) is not allowed" }
            foreach ($x in $a) { if ($x -match '^-(c|C)$|^--(exec|upload-pack|receive-pack|config-env|git-dir|work-tree|namespace|output|ext-diff|textconv|exec-path)\b|^ext::|^--?push') { throw "Option '$x' is not allowed" } }
            $env:GIT_TERMINAL_PROMPT = '0'; $env:GIT_PAGER = ''; $env:PAGER = ''; $env:GIT_EDITOR = 'true'
            $extra = @('--no-pager', '-c', 'color.ui=false', '-c', 'core.editor=true')
            $r2 = Invoke-Git $repo ($extra + $who + $a) -Quiet -AllowFail
            $lines = @($r2.lines)
            if ($lines.Count -gt 3000) { $lines = @($lines[0..2999] + "... ($($lines.Count - 3000) more lines)") }
            $res.exitCode = $r2.code
            $res.output = ($lines -join "`n")
        }
        default { throw "Unknown action '$($P.action)'" }
    }
    Save-Result $ParamsFile $res
    exit 0
} catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
