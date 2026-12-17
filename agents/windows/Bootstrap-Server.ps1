param([Parameter(Mandatory=$true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')
try {
    $P = Read-Params $ParamsFile
    $facts = [ordered]@{ host = $env:COMPUTERNAME; user = "$env:USERDOMAIN\$env:USERNAME"; checkedAt = (Get-Date).ToString('s') }
    $warnings = New-Object System.Collections.Generic.List[string]
    $facts.isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $facts.isAdmin) { $warnings.Add('Not elevated: operations needing IIS or machine administration may be blocked.') }
    $facts.git = Get-CmdOutput 'git --version'
    $facts.node = Get-CmdOutput 'node --version'
    $facts.npm = Get-CmdOutput 'npm --version'
    # Detect PM2 without invoking it; pm2 -v can start a daemon.
    $facts.pm2 = [bool](Get-Command pm2.cmd -ErrorAction SilentlyContinue)
    $py = $P.pythonExe
    if (-not $py) { $cmd = Get-Command python.exe -ErrorAction SilentlyContinue; if ($cmd) { $py = $cmd.Source } }
    if ($py -and ($py -notmatch '"|[\r\n]')) {
        try { $facts.python = (& $py --version 2>$null | Select-Object -First 1) } catch { $facts.python = $null }
    }
    $w3 = Get-Service W3SVC -ErrorAction SilentlyContinue
    $facts.iis = [bool]$w3
    $facts.iisRunning = [bool]($w3 -and $w3.Status -eq 'Running')
    $facts.appcmd = Test-Path -LiteralPath $script:AppCmd
    $facts.urlRewrite = Test-Path -LiteralPath (Join-Path $env:windir 'system32\inetsrv\rewrite.dll')
    $facts.arr = Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'IIS\Application Request Routing\requestRouter.dll')
    if (-not $facts.git) { $warnings.Add('Git unavailable: Git operations and repo-based builds are not ready.') }
    if (-not ($facts.node -and $facts.npm)) { $warnings.Add('Node/npm unavailable: Node builds are not ready.') }
    if (-not $facts.python) { $warnings.Add('Python unavailable: Python tasks are not ready.') }
    if (-not $facts.pm2) { $warnings.Add('PM2 unavailable: PM2 service deployment is not ready.') }
    if (-not ($facts.iis -and $facts.appcmd -and $facts.iisRunning)) { $warnings.Add('IIS unavailable or stopped: IIS hosting is not ready. This does not block a build-only server.') }
    if (-not ($facts.arr -and $facts.urlRewrite)) { $warnings.Add('ARR/Rewrite not detected: IIS proxy routing needs a separate check.') }
    $facts.missing = @()
    $facts.warnings = $warnings.ToArray()
    $facts.ready = $true # Transport and agent invocation succeeded; individual capabilities can be missing.
    $facts.ok = $true
    foreach ($w in $warnings) { Log "WARNING: $w" }
    Save-Result $ParamsFile $facts
    exit 0
} catch {
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
