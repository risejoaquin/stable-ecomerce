# Garden Waffles: register a per-user shortcut to start the existing print task.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Ejecuta este instalador en la PC de Windows que tiene la POS-58.' }
$taskName = 'Garden Waffles - Comandera'
$task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if (-not $task) { throw 'Primero instala la tarea de la comandera en esta PC.' }
$hostExe = Join-Path $env:WINDIR 'System32\wscript.exe'
if (-not (Test-Path -LiteralPath $hostExe) -or -not (Test-Path 'Registry::HKEY_CLASSES_ROOT\VBScript')) {
  throw 'Windows no tiene disponible el ejecutor de scripts del acceso directo. Conserva el comando manual de Caja.'
}
$folder = Join-Path $env:LOCALAPPDATA 'GardenWaffles\Comandera'
$launcher = Join-Path $folder 'reconectar-comandera.vbs'
$scheme = 'HKCU:\Software\Classes\gardenwaffles-print'
$handler = Join-Path $scheme 'shell\open\command'
# Do not place "%1" in this command. The URI contributes no arguments or instructions.
$expected = '"'+$hostExe+'" //B //NoLogo "'+$launcher+'"'
if (Test-Path -LiteralPath $scheme) {
  if (-not (Test-Path -LiteralPath $handler) -or (Get-Item -LiteralPath $handler).GetValue('') -ne $expected) {
    throw 'Ya existe un acceso de Windows distinto con este nombre. No se sobreescribio.'
  }
}
New-Item -Path $folder -ItemType Directory -Force | Out-Null
@'
Option Explicit
Dim service, task
Set service = CreateObject("Schedule.Service")
service.Connect
Set task = service.GetFolder("\").GetTask("Garden Waffles - Comandera")
If task.State <> 4 Then
  task.Run Empty
End If
'@ | Set-Content -LiteralPath $launcher -Encoding Ascii
if (-not (Test-Path -LiteralPath $scheme)) { New-Item -Path $scheme -Force | Out-Null }
Set-Item -LiteralPath $scheme -Value 'URL:Garden Waffles - Comandera'
New-ItemProperty -LiteralPath $scheme -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
foreach ($relative in @('shell','shell\open','shell\open\command')) {
  $key = Join-Path $scheme $relative
  if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
}
Set-Item -LiteralPath $handler -Value $expected
Write-Host 'Acceso de reconexion instalado. Recarga Caja. Si el navegador pide permiso, elige Abrir.'
