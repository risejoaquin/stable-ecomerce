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
  if ($Lines.Length -lt 1 -or $Lines.Length -gt 24) { throw 'La comanda no tiene un formato valido.' }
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
$initial = New-TicketDocument
$initial.Dispose()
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
$report = $null
Write-Host ('Conector abierto para ' + $Printer + '. Ctrl+C detiene el envio automatico.')
do {
  try {
    if ($null -ne $report) {
      Invoke-Bridge 'finish' $report | Out-Null
      $report = $null
      if ($Once) { break }
    }
    $printerCheck = New-TicketDocument
    $printerCheck.Dispose()
    $response = Invoke-Bridge 'claim'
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
        Write-Host ('Enviado a Windows: ' + $folio.Substring(0,8))
      } catch {
        Write-Warning ('Revisa la cola y el papel antes de reimprimir el folio ' + $folio.Substring(0,8))
      }
      # Hold only the acknowledgment in memory. On network errors retry the ACK,
      # never write the same ticket again. If the process exits, the lease goes to review.
      $report = @{folio=$folio;lease=$lease;result=$result} | ConvertTo-Json -Compress
      Invoke-Bridge 'finish' $report | Out-Null
      $report = $null
    }
    if ($Once) { break }
    Start-Sleep -Seconds 4
  } catch {
    $code = if ($_.Exception -is [System.Net.WebException] -and $_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
    if ($code -in 401,503) { throw 'El servidor no autorizo el conector. Revisa sitio, token y configuracion.' }
    if ($code -eq 409 -and $null -ne $report) {
      $report = $null
      Write-Warning 'El envio ya no esta activo. Revisa la cola antes de reimprimir.'
    } else { Write-Warning 'Conector pausado por red o cola no disponible. Se reintentara sin volver a enviar tickets ya procesados.' }
    if ($Once) { throw 'No se completo el ciclo de la comandera.' }
    Start-Sleep -Seconds 12
  }
} while ($true)
