# Import a PFX into LocalMachine\My and (optionally) bind it to an IIS site on https.
param([Parameter(Mandatory = $true)][string]$ParamsFile)
. (Join-Path $PSScriptRoot 'Common.ps1')

try {
    $P = Read-Params $ParamsFile
    if (-not (Test-Path -LiteralPath $P.pfxPath)) { throw "PFX not found: $($P.pfxPath)" }
    $flags = [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]'MachineKeySet,PersistKeySet,Exportable'
    $col = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
    $col.Import($P.pfxPath, [string]$P.password, $flags)
    $leaf = $col | Where-Object { $_.HasPrivateKey } | Select-Object -First 1
    if (-not $leaf) { throw "PFX has no certificate with a private key" }

    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', 'LocalMachine')
    $store.Open('ReadWrite'); $store.Add($leaf); $store.Close()
    Log "Imported $($leaf.Subject) [$($leaf.Thumbprint)] expires $($leaf.NotAfter)"
    # intermediate CAs
    $ca = New-Object System.Security.Cryptography.X509Certificates.X509Store('CA', 'LocalMachine')
    $ca.Open('ReadWrite')
    foreach ($c in $col) { if (-not $c.HasPrivateKey -and $c.Subject -ne $c.Issuer) { $ca.Add($c); Log "Intermediate: $($c.Subject)" } }
    $ca.Close()

    if ($P.siteName) {
        Import-Module WebAdministration
        $port = [int]$P.port; if ($port -le 0) { $port = 443 }
        $hostHeader = [string]$P.hostName
        $sni = 0; if ($hostHeader) { $sni = 1 }
        $b = Get-WebBinding -Name $P.siteName -Protocol https -Port $port -HostHeader $hostHeader
        if (-not $b) {
            New-WebBinding -Name $P.siteName -Protocol https -Port $port -HostHeader $hostHeader -SslFlags $sni
            Log "Added https binding *:${port}:$hostHeader to '$($P.siteName)'"
            $b = Get-WebBinding -Name $P.siteName -Protocol https -Port $port -HostHeader $hostHeader
        }
        try { $b.RemoveSslCertificate() } catch {}
        $b.AddSslCertificate($leaf.Thumbprint, 'My')
        Log "Certificate bound to '$($P.siteName)' https/$port $hostHeader"
    }
    Save-Result $ParamsFile @{ ok = $true; thumbprint = $leaf.Thumbprint; subject = $leaf.Subject; notAfter = $leaf.NotAfter.ToString('s') }
    exit 0
}
catch {
    Log "ERROR: $($_.Exception.Message)"
    Save-Result $ParamsFile @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
