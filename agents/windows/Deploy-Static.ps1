# Deploy Console v2.14.1
# Blue/green deployment of static frontend files through IIS.
#
# Supports:
# - Existing IIS sites
# - Existing IIS applications, such as /deployconsole
# - New IIS applications
# - Blue/green deployments
# - Shared configuration files
# - Existing application pools
# - IIS physical-path switching
#
# Fix:
# Do not use /text:name when checking IIS applications.
# Detect existing applications from appcmd list app output.

param(
    [Parameter(Mandatory = $true)]
    [string]$ParamsFile
)

. (Join-Path $PSScriptRoot 'Common.ps1')

try {

    $P = Read-Params $ParamsFile

    $root = [string]$P.deployRoot
    $site = [string]$P.siteName
    $pool = [string]$P.appPoolName

    if (-not $site) {
        throw "IisSiteName is not configured"
    }

    if (-not (Test-Path -LiteralPath $script:AppCmd)) {
        throw "IIS appcmd.exe not found on $env:COMPUTERNAME"
    }

    # ------------------------------------------------------------
    # 1. Prepare deployment folders
    # ------------------------------------------------------------

    foreach ($d in @(
        $root,
        (Join-Path $root 'blue'),
        (Join-Path $root 'green'),
        (Join-Path $root 'shared')
    )) {
        Ensure-Dir $d
    }

    # ------------------------------------------------------------
    # 2. Read IIS target configuration
    # ------------------------------------------------------------

    $T = Read-TargetJson $root

    $urlPath = ''

    if ($T -and $T.urlPath -and $T.urlPath.Trim('/')) {
        $urlPath = '/' + $T.urlPath.Trim('/')
    }

    $appId = "$site$urlPath"
    $vdirId = "$appId/"

    Log "IIS target: $appId"

    # ------------------------------------------------------------
    # 3. Detect existing IIS site and application
    # ------------------------------------------------------------

    $siteExists = $false
    $appExists = $false

    # Check whether the IIS site exists.
    $siteNameFound = @(
        & $script:AppCmd list site "$site" /text:name 2>$null
    )

    $siteExitCode = $LASTEXITCODE

    if ($siteExitCode -eq 0) {

        $siteExists = @(
            $siteNameFound | Where-Object {
                $_.Trim('"').Trim() -ieq $site
            }
        ).Count -gt 0
    }

    # Check whether the IIS application exists.
    if ($siteExists) {

        if (-not $urlPath) {

            # The root application belongs to the site.
            $appExists = $true

        }
        else {

            # IMPORTANT:
            # appcmd list app does not support /text:name
            # on the installed IIS version.

            $appDetails = @(
                & $script:AppCmd list app "$appId" 2>$null
            )

            $appExitCode = $LASTEXITCODE

            if ($appExitCode -eq 0) {

                $appExists = @(
                    $appDetails | Where-Object {
                        $_ -like "APP `"$appId`"*"
                    }
                ).Count -gt 0
            }

            Log "IIS application detection: $appId exists=$appExists"
        }
    }

    Log "IIS discovery: site '$site' exists=$siteExists; app '$appId' exists=$appExists"

    if (-not $siteExists -and -not $P.siteBindings) {
        throw "IIS site '$site' does not exist. Create it, or configure SiteBindings."
    }

    # ------------------------------------------------------------
    # 4. Determine currently active slot
    # ------------------------------------------------------------

    $currentPath = $null
    $activeSlot = $null

    if ($appExists) {

        $currentPath = Get-CmdOutput (
            "`"$script:AppCmd`" list vdir `"$vdirId`" /text:physicalPath"
        )

        if ($currentPath) {

            $currentPath = (
                [Environment]::ExpandEnvironmentVariables(
                    $currentPath.Trim()
                )
            ).TrimEnd('\')
        }

        if ($currentPath -ieq (Join-Path $root 'blue')) {
            $activeSlot = 'blue'
        }

        if ($currentPath -ieq (Join-Path $root 'green')) {
            $activeSlot = 'green'
        }
    }

    if ($activeSlot) {
        $newSlot = Get-OtherSlot $activeSlot
    }
    else {
        $newSlot = 'blue'
    }

    $newDir = Join-Path $root $newSlot

    Log "Current IIS path: $currentPath"
    Log "Active slot: $activeSlot"
    Log "New slot: $newSlot"

    # ------------------------------------------------------------
    # 5. Prepare new release
    # ------------------------------------------------------------

    Log "Preparing release in $newDir"

    Invoke-Robocopy `
        -Source $P.incomingPath `
        -Dest $newDir `
        -Mirror

    # Copy shared configuration, including web.config.
    Sync-SharedFiles `
        -DeployRoot $root `
        -ActiveDir $currentPath `
        -NewDir $newDir `
        -Names $P.sharedFiles

    if (-not (Test-Path -LiteralPath (Join-Path $newDir 'index.html'))) {
        throw "Deployment package does not contain index.html"
    }

    Log "Frontend files prepared successfully"

    # ------------------------------------------------------------
    # 6. Ensure application pool exists
    # ------------------------------------------------------------

    if ($pool) {

        $poolExists = Get-CmdOutput (
            "`"$script:AppCmd`" list apppool `"$pool`" /text:name"
        )

        if (-not $poolExists) {

            Invoke-Cmd (
                "`"$script:AppCmd`" add apppool /name:`"$pool`" /managedRuntimeVersion:`"`""
            )

            Log "Created application pool: $pool"
        }
        else {
            Log "Using existing application pool: $pool"
        }
    }

    # ------------------------------------------------------------
    # 7. Create IIS site if missing
    # ------------------------------------------------------------

    if (-not $siteExists) {

        $sp = $pool

        if (-not $sp) {

            $sp = $site

            Invoke-Cmd (
                "`"$script:AppCmd`" add apppool /name:`"$sp`" /managedRuntimeVersion:`"`""
            ) -AllowFail
        }

        $sitePath = $newDir

        if ($urlPath) {

            $sitePath = Join-Path $root 'site-root'

            Ensure-Dir $sitePath
        }

        Invoke-Cmd (
            "`"$script:AppCmd`" add site /name:`"$site`" /bindings:`"$($P.siteBindings)`" /physicalPath:`"$sitePath`""
        )

        Invoke-Cmd (
            "`"$script:AppCmd`" set app `"$site/`" /applicationPool:`"$sp`""
        )

        Log "Created IIS site: $site"

        $siteExists = $true

        if (-not $urlPath) {
            $appExists = $true
        }
    }

    # ------------------------------------------------------------
    # 8. Create or switch IIS application
    # ------------------------------------------------------------

    if (-not $appExists) {

        # Application does not exist: create it.
        Invoke-Cmd (
            "`"$script:AppCmd`" add app /site.name:`"$site`" /path:`"$urlPath`" /physicalPath:`"$newDir`""
        )

        if ($pool) {

            Invoke-Cmd (
                "`"$script:AppCmd`" set app `"$appId`" /applicationPool:`"$pool`""
            )
        }

        Log "Created IIS application: $appId"
        Log "Physical path: $newDir"

    }
    else {

        # Application exists: switch its physical path.
        # Do not delete or recreate the IIS application.

        Invoke-Cmd (
            "`"$script:AppCmd`" set vdir `"$vdirId`" /physicalPath:`"$newDir`""
        )

        Log "Updated existing IIS application: $appId"
        Log "New physical path: $newDir"
    }

    # ------------------------------------------------------------
    # 9. Record deployment state
    # ------------------------------------------------------------

    $state = [ordered]@{
        activeSlot   = $newSlot
        previousSlot = $activeSlot
        previousPath = $currentPath
        urlPath      = $urlPath
        release      = $P.release
        switchedAt   = (Get-Date).ToString('s')
    }

    Write-State $root $state

    # ------------------------------------------------------------
    # 10. Return successful result
    # ------------------------------------------------------------

    Save-Result $ParamsFile @{
        ok           = $true
        activeSlot   = $newSlot
        previousSlot = $activeSlot
        path         = $newDir
        iisPath      = $appId
    }

    Log "Static frontend deployment completed successfully"

    exit 0
}
catch {

    Log "ERROR: $($_.Exception.Message)"

    Save-Result $ParamsFile @{
        ok    = $false
        error = $_.Exception.Message
    }

    exit 1
}