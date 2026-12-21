# Run locally on the intended Windows terminal. No settings or files are changed.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$LedgerDirectory)
$ErrorActionPreference = 'Stop'
try {
    $directory = Get-Item -LiteralPath $LedgerDirectory
    if (-not $directory.PSIsContainer -or $directory.PSProvider.Name -ne 'FileSystem') {
        throw 'Choose the existing local ledger directory.'
    }
    $volume = Get-Volume -FilePath $directory.FullName
    if (@($volume).Count -ne 1 -or -not $volume.DriveLetter -or $volume.DriveType -ne 'Fixed') {
        throw 'Cannot identify a single local fixed drive.'
    }
    $drive = "$($volume.DriveLetter):"
    $status = Get-BitLockerVolume -MountPoint $drive |
        Select-Object MountPoint, VolumeStatus, ProtectionStatus, EncryptionPercentage
    if (@($status).Count -ne 1 -or $status.MountPoint -ne $drive) { throw 'Unverified device.' }
    $status | Format-List
    if ($status.ProtectionStatus -ne 'On' -or $status.VolumeStatus -ne 'FullyEncrypted' -or
        $status.EncryptionPercentage -ne 100) {
        throw 'The volume is not fully protected.'
    }
    Write-Output 'Volume protection confirmed. Recovery-key custody and independent restore still require verification.'
} catch {
    Write-Error 'Ledger volume protection unverified. Check Windows device encryption and access to the volume status before store use.'
    exit 1
}
