# Run in Windows PowerShell 5.1 with the Windows account that sees the USB queue.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][uri]$Site,
  [Parameter(Mandatory=$true)][string]$Printer,
  [string]$PaperForm,
  [switch]$Calibration,
  [switch]$Once
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($Site.Scheme -ne 'https' -or $Site.UserInfo -or $Site.Query -or $Site.Fragment -or $Site.AbsolutePath -ne '/') {
  throw 'Usa la direccion HTTPS de Garden Waffles, sin rutas ni parametros.'
}
$Origin = $Site.GetLeftPart([System.UriPartial]::Authority)
Add-Type -AssemblyName System.Drawing
function New-TicketDocument {
  $doc = [System.Drawing.Printing.PrintDocument]::new()
  try {
    $doc.PrinterSettings.PrinterName = $Printer
    if (-not $doc.PrinterSettings.IsValid) { throw 'La cola no existe o Windows no puede usarla.' }
    if ($PaperForm) {
      $form = @($doc.PrinterSettings.PaperSizes | Where-Object {$_.PaperName -eq $PaperForm})
      if ($form.Count -ne 1) { throw 'El formato solicitado no aparece en la cola.' }
      $doc.DefaultPageSettings.PaperSize = $form[0]
    }
    if ($doc.DefaultPageSettings.PaperSize.Width -lt 170 -or $doc.DefaultPageSettings.PaperSize.Width -gt 260) {
      throw 'Configura un rollo de 58 mm en las preferencias de esta cola o selecciona -PaperForm.'
    }
    $doc.DefaultPageSettings.Margins = [System.Drawing.Printing.Margins]::new(0,0,0,0)
    $doc.PrintController = [System.Drawing.Printing.StandardPrintController]::new()
    return $doc
  } catch { $doc.Dispose(); throw }
}
function Write-Ticket([string]$Folio,[string[]]$Lines) {
  if ($Lines.Length -lt 1 -or $Lines.Length -gt 96) { throw 'La comanda no tiene un formato valido.' }
  $state = @{Offset=0; Rows=@()}
  foreach ($line in $Lines) {
    if ($line.Length -gt 130 -or $line -match '[\p{Cc}\p{Cf}]') { throw 'Linea de comanda invalida.' }
    # Break long item names before drawing; avoid clipping the quantity or folio.
    if ($line.Length -le 21) { $state.Rows += $line; continue }
    $rest = $line
    while ($rest.Length -gt 21) {
      $cut = $rest.LastIndexOf(' ',21)
      if ($cut -lt 1) { $cut = 21 }
      $state.Rows += $rest.Substring(0,$cut)
      $rest = $rest.Substring($cut).TrimStart()
    }
    if ($rest.Length) { $state.Rows += $rest }
  }
  $doc = New-TicketDocument
  $doc.DocumentName = 'Garden Waffles ' + $Folio
  $font = [System.Drawing.Font]::new('Consolas',[single]9)
  $style = ([System.Drawing.StringFormat]::GenericTypographic).Clone()
  $style.FormatFlags = $style.FormatFlags -bor [System.Drawing.StringFormatFlags]::NoWrap
  $renderer = {
    param($sender,$page)
    $g = $page.Graphics
    $g.PageUnit = [System.Drawing.GraphicsUnit]::Millimeter
    $hardX = $page.PageSettings.HardMarginX * 0.254
    $hardY = $page.PageSettings.HardMarginY * 0.254
    $x = [single]([Math]::Max(0,4 - $hardX))
    $y = [single]([Math]::Max(0,4 - $hardY))
    $end = [single](($page.PageBounds.Height * 0.254) - $hardY - 4)
    if ($end -le $y + 4.5) { throw 'Formato de rollo demasiado corto.' }
    while ($state.Offset -lt $state.Rows.Count -and ($y+4.5) -le $end) {
      $g.DrawString([string]($state.Rows[$state.Offset]),$font,[System.Drawing.Brushes]::Black,$x,$y,$style)
      $y += 4.5
      $state.Offset++
    }
    $page.HasMorePages = $state.Offset -lt $state.Rows.Count
  }
  try {
    $doc.add_PrintPage($renderer)
    $doc.Print()
  } finally {
    $style.Dispose()
    $font.Dispose()
    $doc.Dispose()
  }
}
# Calibration is local only: no API, token, sale, or real customer data.
if ($Calibration) {
  Write-Ticket 'CALIBRACION' @('Garden Waffles','CALIBRACION POS-58','Folio: 00112233','RECOGER','1 x Waffle Fresa','Ancho util: 42 mm')
  Write-Host 'Calibracion enviada a Windows. Confirma que salio completa.'
  exit
}
$token = Read-Host -AsSecureString 'Token de la comandera'
$tokenHandle = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($token)
try { $raw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenHandle) } finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenHandle)
  $token.Dispose()
}
if ($raw -cnotmatch '^[a-fA-F0-9]{64}$') { throw 'El token debe tener 64 caracteres hexadecimales.' }
$headers = @{Authorization=('Bearer ' + $raw)}
Remove-Variable raw
function Invoke-Bridge([string]$Path,[string]$Body='{}') {
  Invoke-RestMethod -UseBasicParsing -Method Post -Uri ($Origin + '/api/print/' + $Path) -Headers $headers -TimeoutSec 12 -MaximumRedirection 0 -ContentType 'application/json' -Body $Body
}
function Get-QueueProblem {
  try {
    if ((Get-Service -Name Spooler).Status -ne 'Running') { return 'spooler_stopped' }
  } catch { return 'spooler_unknown' }
  try {
    $probe = New-TicketDocument
    $probe.Dispose()
  } catch {
    switch ($_.Exception.Message) {
      'La cola no existe o Windows no puede usarla.' { return 'queue_invalid' }
      'El formato solicitado no aparece en la cola.' { return 'paper_format' }
      'Configura un rollo de 58 mm en las preferencias de esta cola o selecciona -PaperForm.' { return 'paper_format' }
      default { return 'queue_invalid' }
    }
  }
  # PrintManagement may not exist or the account may lack permission to read all jobs.
  # The spooler and PrintDocument checks above still work in those cases.
  if (Get-Command Get-Printer -ErrorAction SilentlyContinue) {
    try {
      $queues = @(Get-Printer -Name $Printer | Where-Object { $_.Name -eq $Printer })
      if ($queues.Count -eq 1 -and [string]$queues[0].PrinterStatus -match '\b(Offline|NotAvailable|Error|PaperJam|PaperOut|PaperProblem|Paused|OutputBinFull|DoorOpen|UserIntervention|OutOfMemory)\b') {
        return 'queue_status'
      }
    } catch {}
  }
  if (Get-Command Get-PrintJob -ErrorAction SilentlyContinue) {
    try {
      foreach ($queued in @(Get-PrintJob -PrinterName $Printer)) {
        if ([string]$queued.JobStatus -match '\b(Error|Offline|PaperOut|UserIntervention|Blocked|Paused)\b') { return 'job_blocked' }
      }
    } catch {}
  }
  return $null
}
$warningAt = @{}
function Show-BridgeWarning([string]$Key,[string]$Message) {
  $now = [DateTimeOffset]::UtcNow
  if (-not $warningAt.ContainsKey($Key) -or ($now - $warningAt[$Key]).TotalSeconds -ge 60) {
    $warningAt[$Key] = $now
    Write-Warning $Message
  }
}
$problems = @{
  spooler_stopped='El servicio Cola de impresion de Windows esta detenido.'
  spooler_unknown='No se pudo consultar el servicio de impresion de Windows.'
  queue_invalid='Windows no puede usar la cola configurada.'
  paper_format='El formato de papel no es compatible. Revisa la configuracion de 58 mm de la cola.'
  queue_status='Windows reporta que la impresora no esta lista; revisa cable, cola y papel.'
  job_blocked='Windows tiene un trabajo bloqueado en esta cola; revisalo antes de reimprimir.'
}
$report = $null
$queueWasDown = $false
$remoteWasDown = $false
$firstReady = $true
Write-Host ('Conector abierto para ' + $Printer + '. Ctrl+C detiene el envio automatico.')
do {
  $phase = 'health'
  try {
    # Do not claim another job until any previous result was acknowledged.
    if ($null -ne $report) {
      $phase = 'finish'
      Invoke-Bridge 'finish' $report | Out-Null
      $report = $null
      if ($Once) { break }
    }
    $problem = Get-QueueProblem
    if ($problem) {
      $queueWasDown = $true
      Show-BridgeWarning ('queue_'+$problem) ($problems[$problem] + ' No se tomaran comandas. Se revisara de nuevo automaticamente.')
      $phase = 'heartbeat'
      Invoke-Bridge 'heartbeat' '{"status":"queue_unavailable"}' | Out-Null
      if ($remoteWasDown) { Write-Host 'Conexion con el sitio recuperada; la cola local sigue fuera de servicio.'; $warningAt.Remove('remote'); $remoteWasDown = $false }
      if ($Once) { $phase = 'health'; throw 'Cola de Windows no disponible.' }
      Start-Sleep -Seconds 12
      continue
    }
    $phase = 'claim'
    $response = Invoke-Bridge 'claim'
    if ($firstReady -or $remoteWasDown -or $queueWasDown) {
      Write-Host 'Sitio y cola de Windows disponibles. Envio automatico activo.'
      $firstReady = $false; $remoteWasDown = $false; $queueWasDown = $false
      $warningAt.Clear()
    }
    $phase = 'ticket'
    $job = $response.job
    if ($null -ne $job) {
      $folio = [string]$job.folio
      $lease = [string]$job.lease
      $guidFormat = '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$'
      if ($folio -notmatch $guidFormat -or $lease -notmatch $guidFormat) { throw 'Respuesta de comanda no valida.' }
      $result = 'review'
      try {
        Write-Ticket $folio ([string[]]$job.lines)
        $result = 'spooled'
        Write-Host ('Enviado a Windows: ' + $folio.Substring(0,8) + ' (no confirma salida en papel).')
      } catch {
        Write-Warning ('Comanda ' + $folio.Substring(0,8) + ' requiere revision. Revisa papel y cola antes de reimprimir.')
      }
      # Keep only the acknowledgment. Network errors must never repeat Write-Ticket.
      # If this process exits before acknowledgement, the lease goes to review.
      $report = @{folio=$folio;lease=$lease;result=$result} | ConvertTo-Json -Compress
      $phase = 'finish'
      Invoke-Bridge 'finish' $report | Out-Null
      $report = $null
    }
    if ($Once) { break }
    Start-Sleep -Seconds 4
  } catch {
    $code = if ($_.Exception -is [System.Net.WebException] -and $_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
    if ($code -in 401,403) { throw 'El sitio rechazo el token de la comandera. Verifica que uses el token de este sitio y vuelve a iniciar el conector.' }
    if ($code -eq 409 -and $phase -eq 'finish' -and $null -ne $report) {
      $report = $null
      Write-Warning 'El resultado de este envio ya no esta activo. Revisa la cola y el papel antes de reimprimir.'
    } elseif ($phase -in 'claim','finish','heartbeat') {
      $remoteWasDown = $true
      if ($code) { Show-BridgeWarning 'remote' ('El sitio no acepto la solicitud de la comandera (HTTP ' + $code + '). Se reintentara automaticamente.') }
      else { Show-BridgeWarning 'remote' 'No se pudo conectar con el sitio. Revisa la red o la direccion HTTPS; se reintentara automaticamente.' }
    } elseif ($phase -eq 'ticket') {
      Show-BridgeWarning 'ticket' 'Se recibio un formato de comanda no valido. No se imprimio; revisa el folio en Caja antes de reimprimir.'
    }
    if ($Once) { throw 'No se completo el ciclo de la comandera. Revisa el aviso anterior.' }
    Start-Sleep -Seconds 12
  }
} while ($true)
