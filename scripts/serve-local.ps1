param(
  [int]$Port = 8787
)
# Arranca el servidor de produccion de GDO PDF en segundo plano (sin ventana).
# Lo usan el acceso automatico de Windows y scripts\deploy-local.ps1.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$env:PORT = "$Port"
$existing = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existing) { exit 0 }

$entry = Join-Path $root 'apps\server\dist\index.js'
if (-not (Test-Path $entry)) {
  Write-Error "No existe $entry. Ejecuta primero: npm run build"
  exit 1
}

$node = (Get-Command node -ErrorAction Stop).Source
$stdout = Join-Path $logDir 'server.log'
$stderr = Join-Path $logDir 'server.err.log'
$pidFile = Join-Path $logDir 'server.pid'

$proc = Start-Process -FilePath $node -ArgumentList @("`"$entry`"") -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
Set-Content -Path $pidFile -Value $proc.Id -Encoding ASCII
