param(
  [int]$Port = 8787,
  [switch]$Uninstall
)
# Detiene el servidor local de GDO PDF.
# Con -Uninstall tambien quita el autoarranque y el acceso directo del escritorio.
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'logs'
$pidFile = Join-Path $logDir 'server.pid'
$stopped = $false

if (Test-Path $pidFile) {
  $saved = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($saved -match '^\d+$') {
    $proc = Get-Process -Id ([int]$saved) -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq 'node') {
      Stop-Process -Id $proc.Id -Force
      $stopped = $true
    }
  }
  Remove-Item $pidFile -Force
}

# Respaldo: cualquier proceso node que escuche en el puerto configurado.
Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object {
    $proc = Get-Process -Id $_ -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq 'node') {
      Stop-Process -Id $proc.Id -Force
      $stopped = $true
    }
  }

if ($stopped) { Write-Host "Servidor GDO PDF detenido (puerto $Port)." } else { Write-Host "No habia ningun servidor GDO PDF activo en el puerto $Port." }

if ($Uninstall) {
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  if (Get-ItemProperty -Path $runKey -Name 'GDOPDF' -ErrorAction SilentlyContinue) {
    Remove-ItemProperty -Path $runKey -Name 'GDOPDF' -Force
    Write-Host 'Autoarranque eliminado (HKCU Run -> GDOPDF).'
  }
  foreach ($name in @('GDO PDF.url', 'GDO PDF.lnk')) {
    $shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) $name
    if (Test-Path $shortcut) {
      Remove-Item $shortcut -Force
      Write-Host "Acceso directo eliminado: $name"
    }
  }
  Write-Host 'Desinstalacion local completada. Los archivos del proyecto siguen en esta carpeta.'
}
