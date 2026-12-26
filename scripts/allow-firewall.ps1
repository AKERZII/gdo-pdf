param([int]$Port = 8787)
# Permite el acceso al servidor GDO PDF desde otros dispositivos de la red local.
# Debe ejecutarse en una PowerShell abierta como Administrador.
$ErrorActionPreference = 'Stop'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host 'Este script necesita permisos de administrador. Abre PowerShell como administrador y ejecuta:'
  Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port"
  exit 1
}
$ruleName = "GDO PDF (TCP $Port)"
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Private | Out-Null
  Write-Host "Regla de firewall creada: $ruleName (solo perfil de red privada)."
} else {
  Write-Host "La regla de firewall ya existe: $ruleName"
}
