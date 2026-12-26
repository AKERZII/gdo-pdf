param(
  [int]$Port = 8787,
  [switch]$SkipBuild,
  [switch]$NoAutoStart,
  [switch]$NoShortcut
)
# Despliegue local de GDO PDF en este PC:
#   1. Compila web y servidor.
#   2. Configura el autoarranque silencioso al iniciar sesion (HKCU Run).
#   3. Arranca el servidor en segundo plano y espera a que /api/health responda.
#   4. Crea un acceso directo "GDO PDF" en el escritorio.
# Uso: powershell -ExecutionPolicy Bypass -File scripts\deploy-local.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Fail([string]$message) {
  Write-Host "[ERROR] $message" -ForegroundColor Red
  exit 1
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $nodeCmd -or -not $npmCmd) { Fail 'No se encontro Node.js o npm en el PATH.' }

if (-not $SkipBuild) {
  Write-Host '==> Compilando GDO PDF (web + servidor)...' -ForegroundColor Cyan
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { Fail 'La compilacion ha fallado.' }
} else {
  $entryCheck = Join-Path $root 'apps\server\dist\index.js'
  $webCheck = Join-Path $root 'apps\web\dist\index.html'
  if (-not (Test-Path $entryCheck) -or -not (Test-Path $webCheck)) {
    Fail 'No hay build previa. Ejecuta el despliegue sin -SkipBuild.'
  }
}

Write-Host '==> Deteniendo cualquier instancia anterior...' -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'stop-gdo.ps1') -Port $Port

$vbs = Join-Path $PSScriptRoot 'start-gdo-hidden.vbs'
if (-not $NoAutoStart) {
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  New-Item -Path $runKey -Force | Out-Null
  Set-ItemProperty -Path $runKey -Name 'GDOPDF' -Value ('wscript.exe "' + $vbs + '"')
  Write-Host '==> Autoarranque configurado (se iniciara solo al encender el PC).' -ForegroundColor Cyan
} else {
  Write-Host '==> Autoarranque omitido (-NoAutoStart).' -ForegroundColor DarkGray
}

Write-Host '==> Iniciando servidor en segundo plano...' -ForegroundColor Cyan
Start-Process -FilePath 'wscript.exe' -ArgumentList @("`"$vbs`"") -WindowStyle Hidden

$healthUrl = "http://127.0.0.1:$Port/api/health"
$health = $null
$curlExe = Get-Command curl.exe -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if ($curlExe) {
    $raw = & $curlExe.Source -s -m 2 $healthUrl 2>$null
    if ($LASTEXITCODE -eq 0 -and $raw) {
      try { $health = $raw | ConvertFrom-Json } catch { $health = $null }
    }
  } else {
    try {
      $wc = New-Object System.Net.WebClient
      $wc.Proxy = $null
      $health = $wc.DownloadString($healthUrl) | ConvertFrom-Json
    } catch { $health = $null }
  }
  if ($health -and $health.ok) { break }
}
if (-not $health -or -not $health.ok) {
  $errLog = Join-Path $logDir 'server.err.log'
  if (Test-Path $errLog) { Get-Content $errLog -Tail 20 | ForEach-Object { Write-Host "  $_" } }
  Fail "El servidor no respondio en $healthUrl. Revisa logs\server.log y logs\server.err.log."
}

$shortcutPath = $null
if (-not $NoShortcut) {
  try {
    # Acceso directo de Internet (.url): abre la URL en el navegador predeterminado con el icono de GDO.
    $shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'GDO PDF.url'
    $iconPath = Join-Path $root 'apps\web\public\brand\gdo.ico'
    $lines = @(
      '[InternetShortcut]',
      "URL=http://localhost:$Port/",
      "IconFile=$iconPath",
      'IconIndex=0'
    )
    Set-Content -Path $shortcutPath -Value $lines -Encoding ASCII
    $oldLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'GDO PDF.lnk'
    if (Test-Path $oldLnk) { Remove-Item $oldLnk -Force -ErrorAction SilentlyContinue }
  } catch {
    $shortcutPath = $null
    Write-Host "Aviso: no se pudo crear el acceso directo del escritorio ($($_.Exception.Message))." -ForegroundColor Yellow
  }
}

$lanIps = @()
try {
  $defaultRoute = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric, InterfaceMetric | Select-Object -First 1
  if ($defaultRoute) {
    $lanIps = @(Get-NetIPAddress -InterfaceIndex $defaultRoute.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -ExpandProperty IPAddress)
  }
} catch { $lanIps = @() }

$pidValue = (Get-Content (Join-Path $logDir 'server.pid') -ErrorAction SilentlyContinue | Select-Object -First 1)
$lanUrl = if ($lanIps.Count -gt 0) { "http://$($lanIps[0]):$Port" } else { '(sin IP de red detectada)' }
$info = @(
  "GDO PDF desplegado correctamente",
  "Fecha: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
  "Version: $($health.version)",
  "PID: $pidValue",
  "URL local: http://localhost:$Port",
  "URL red local: $lanUrl",
  "Autoarranque: $(if ($NoAutoStart) { 'omitido' } else { 'HKCU Run -> GDOPDF' })",
  "Acceso directo: $(if ($shortcutPath) { $shortcutPath } else { 'no creado' })",
  "Logs: $(Join-Path $logDir 'server.log')"
)
Set-Content -Path (Join-Path $logDir 'deploy-info.txt') -Value $info -Encoding UTF8

Write-Host ''
Write-Host '  GDO PDF desplegado y funcionando' -ForegroundColor Green
Write-Host "  Version:        $($health.version)"
Write-Host "  URL local:      http://localhost:$Port"
foreach ($ip in $lanIps) { Write-Host "  URL red local:  http://${ip}:$Port" }
Write-Host "  PID servidor:   $pidValue"
Write-Host "  Autoarranque:   $(if ($NoAutoStart) { 'omitido' } else { 'activado (al iniciar sesion)' })"
Write-Host "  Acceso directo: $(if ($shortcutPath) { $shortcutPath } else { 'no creado' })"
Write-Host "  Logs:           $(Join-Path $logDir 'server.log')"
Write-Host ''
  Write-Host '  Para detenerlo:  powershell -ExecutionPolicy Bypass -File scripts\stop-gdo.ps1'
  Write-Host '  Para desinstalar autoarranque y acceso directo: powershell -ExecutionPolicy Bypass -File scripts\stop-gdo.ps1 -Uninstall'
Write-Host '  Si otro dispositivo de la red no carga la URL LAN, ejecuta como administrador: scripts\allow-firewall.ps1'
