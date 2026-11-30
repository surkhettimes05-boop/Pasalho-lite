[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$executable = Join-Path $repositoryRoot "desktop\out\Pasalho POS-win32-x64\PasalhoPOS.exe"
$backend = "https://localhost:3000"
$userData = Join-Path $env:APPDATA "PASALHO Lite Pilot"

if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) {
  throw "Pilot executable is missing. Build it with npm --prefix desktop run make."
}

try {
  $readiness = Invoke-RestMethod -Uri "$backend/api/ready" -TimeoutSec 5
} catch {
  throw "Pilot HTTPS readiness check failed. Start scripts/start-pasalho-pilot.ps1 and verify the local certificate trust before launching the desktop app."
}

if ($readiness.status -ne "ready" -or $readiness.database -ne "ok" -or $readiness.ownerAdmin -ne "ok") {
  throw "Pilot HTTPS endpoint did not report the required database and owner readiness."
}

$env:PASALHO_DESKTOP_PILOT = "1"
$env:PASALHO_PILOT_BACKEND = $backend
$env:PASALHO_PILOT_USER_DATA = $userData

Write-Host "Launching PASALHO POS with its isolated pilot profile and backend $backend."
Write-Host "The existing general Electron user-data directory and terminal data will remain separate."
Start-Process -FilePath $executable -WorkingDirectory (Split-Path -Parent $executable) -PassThru | Select-Object Id, ProcessName
