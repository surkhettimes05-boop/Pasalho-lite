[CmdletBinding()]
param(
  [switch]$Remove
)

$ErrorActionPreference = "Stop"
$certificateDirectory = Join-Path $env:LOCALAPPDATA "PASALHO Lite\pilot-https"
$chainPath = Join-Path $certificateDirectory "localhost-chain.pem"
$keyPath = Join-Path $certificateDirectory "localhost-key.pem"
$rootCerPath = Join-Path $certificateDirectory "pilot-root.cer"
$statePath = Join-Path $certificateDirectory "certificate-state.json"
$rootStore = "Cert:\CurrentUser\Root"
$personalStore = "Cert:\CurrentUser\My"

if ($Remove) {
  if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) {
    Write-Host "No PASALHO local pilot certificate state was found."
    exit 0
  }
  $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  foreach ($thumbprint in @($state.rootThumbprint, $state.leafThumbprint)) {
    if ($thumbprint -notmatch '^[A-Fa-f0-9]{40,64}$') {
      throw "Refusing to remove a certificate with an invalid recorded thumbprint."
    }
  }
  foreach ($store in @($rootStore, $personalStore)) {
    foreach ($thumbprint in @($state.rootThumbprint, $state.leafThumbprint)) {
      $certificate = Get-ChildItem -LiteralPath $store | Where-Object Thumbprint -eq $thumbprint
      if ($certificate) { Remove-Item -LiteralPath $certificate.PSPath -Force }
    }
  }
  foreach ($path in @($chainPath, $keyPath, $rootCerPath, $statePath)) {
    if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Force }
  }
  Write-Host "Removed the PASALHO pilot leaf and its local CurrentUser trust anchor."
  exit 0
}

if (-not $env:LOCALAPPDATA) { throw "LOCALAPPDATA is unavailable for local certificate storage." }
New-Item -ItemType Directory -Path $certificateDirectory -Force | Out-Null

if (Test-Path -LiteralPath $statePath -PathType Leaf) {
  $existing = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  if ((Test-Path -LiteralPath $rootCerPath) -and (Test-Path -LiteralPath $chainPath) -and (Test-Path -LiteralPath $keyPath)) {
    Write-Host "Local pilot HTTPS certificate files are already configured for https://localhost:3000."
    Write-Host "Trust the Current User root manually if the desktop pilot launcher reports that the endpoint is untrusted."
    exit 0
  }
  throw "Certificate state exists but certificate files are incomplete. Run with -Remove, then set it up again."
}

$root = $null
$leaf = $null
$createdRoot = $false
$createdLeaf = $false
try {
  $root = Get-ChildItem -LiteralPath $personalStore | Where-Object {
    $_.Subject -eq "CN=PASALHO Lite Local Pilot Root CA" -and $_.HasPrivateKey
  } | Sort-Object NotAfter -Descending | Select-Object -First 1
  if (-not $root) {
    $root = New-SelfSignedCertificate `
      -Subject "CN=PASALHO Lite Local Pilot Root CA" `
      -FriendlyName "PASALHO Lite Local Pilot Root CA" `
      -CertStoreLocation $personalStore `
      -KeyAlgorithm RSA `
      -KeyLength 3072 `
      -HashAlgorithm SHA256 `
      -KeyExportPolicy Exportable `
      -KeyUsageProperty Sign `
      -KeyUsage CertSign, CRLSign `
      -NotAfter (Get-Date).AddYears(3) `
      -Type Custom `
      -TextExtension @("2.5.29.19={critical}{text}ca=TRUE&pathlength=0")
    $createdRoot = $true
  }

  $leaf = New-SelfSignedCertificate `
    -DnsName "localhost" `
    -FriendlyName "PASALHO Lite Pilot localhost HTTPS" `
    -Signer $root `
    -CertStoreLocation $personalStore `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -KeyExportPolicy Exportable `
    -KeyUsage DigitalSignature, KeyEncipherment `
    -NotAfter (Get-Date).AddMonths(6) `
    -Type SSLServerAuthentication
  $createdLeaf = $true

  Export-Certificate -Cert $root -FilePath $rootCerPath -Force | Out-Null

  $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($leaf)
  try {
    $keyBytes = $rsa.ExportPkcs8PrivateKey()
    $keyBase64 = [Convert]::ToBase64String($keyBytes)
    $keyLines = for ($offset = 0; $offset -lt $keyBase64.Length; $offset += 64) {
      $keyBase64.Substring($offset, [Math]::Min(64, $keyBase64.Length - $offset))
    }
    Set-Content -LiteralPath $keyPath -Value (@("-----BEGIN PRIVATE KEY-----") + $keyLines + @("-----END PRIVATE KEY-----")) -Encoding ascii
  } finally {
    $rsa.Dispose()
  }

  $chainPem = foreach ($certificate in @($leaf, $root)) {
    $certificateBase64 = [Convert]::ToBase64String($certificate.RawData)
    $certificateLines = for ($offset = 0; $offset -lt $certificateBase64.Length; $offset += 64) {
      $certificateBase64.Substring($offset, [Math]::Min(64, $certificateBase64.Length - $offset))
    }
    @("-----BEGIN CERTIFICATE-----") + $certificateLines + @("-----END CERTIFICATE-----")
  }
  Set-Content -LiteralPath $chainPath -Value $chainPem -Encoding ascii

  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $acl = Get-Acl -LiteralPath $keyPath
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRule($rule) }
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($identity, "FullControl", "Allow"))
  Set-Acl -LiteralPath $keyPath -AclObject $acl

  [ordered]@{
    endpoint = "https://localhost:3000"
    rootThumbprint = $root.Thumbprint
    leafThumbprint = $leaf.Thumbprint
    certificateDirectory = $certificateDirectory
    createdAt = [DateTimeOffset]::UtcNow.ToString("o")
  } | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding ascii

  Write-Host "Certificate files for https://localhost:3000 are ready in the current user's LocalAppData PASALHO Lite pilot folder."
  Write-Host "Import the public certificate $rootCerPath into Certificates - Current User > Trusted Root Certification Authorities > Certificates."
  Write-Host "Confirm the displayed root name is PASALHO Lite Local Pilot Root CA; do not install another certificate."
  Write-Host "Remove only these recorded certificates later with scripts/setup-pilot-https.ps1 -Remove."
} catch {
  $cleanup = @()
  if ($createdLeaf) { $cleanup += $leaf }
  if ($createdRoot) { $cleanup += $root }
  foreach ($certificate in $cleanup) {
    if ($certificate) {
      foreach ($store in @($rootStore, $personalStore)) {
        $stored = Get-ChildItem -LiteralPath $store -ErrorAction SilentlyContinue | Where-Object Thumbprint -eq $certificate.Thumbprint
        if ($stored) { Remove-Item -LiteralPath $stored.PSPath -Force -ErrorAction SilentlyContinue }
      }
    }
  }
  foreach ($path in @($chainPath, $keyPath, $rootCerPath, $statePath)) {
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }
  throw
} finally {
  if ($leaf) { $leaf.Dispose() }
  if ($root) { $root.Dispose() }
}
