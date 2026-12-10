import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const script=readFileSync(new URL('../scripts/garden-waffles-print.ps1',import.meta.url),'utf8');
const loop=script.slice(script.indexOf("Write-Host ('Conector abierto"));
const queueBranch=loop.slice(loop.indexOf('$problem = Get-QueueProblem'),loop.indexOf("$phase = 'claim'"));

test('Puente Windows informa una cola no disponible sin reclamar comandas y vuelve a intentar',()=>{
 assert.match(script,/Get-Service -Name Spooler/);
 assert.match(script,/Get-Printer -Name \$Printer/);
 assert.match(script,/Get-PrintJob -PrinterName \$Printer/);
 assert.match(queueBranch,/Invoke-Bridge 'heartbeat' '\{"status":"queue_unavailable"\}'/);
 assert.match(queueBranch,/Start-Sleep -Seconds 12\s+continue/);
 assert.doesNotMatch(queueBranch,/Invoke-Bridge 'claim'/);
 assert.match(loop,/Invoke-Bridge 'claim'[\s\S]*?Sitio y cola de Windows disponibles/);
 assert.match(script,/TotalSeconds -ge 60/);
});

test('Puente Windows conserva primero el acuse y nunca reimprime el folio al perder la red',()=>{
 const retryAck=loop.indexOf("Invoke-Bridge 'finish' $report");
 assert.ok(retryAck>=0&&retryAck<loop.indexOf("Invoke-Bridge 'claim'"));
 assert.equal([...loop.matchAll(/^\s*Write-Ticket \$folio/gm)].length,1);
 assert.match(loop,/\$result = 'review'[\s\S]*?Write-Ticket \$folio[\s\S]*?\$result = 'spooled'[\s\S]*?\$report = @\{folio=\$folio;lease=\$lease;result=\$result\}/);
 assert.match(loop,/\$code -eq 409 -and \$phase -eq 'finish'/);
 assert.match(script,/Read-Host -AsSecureString/);
 assert.doesNotMatch(loop,/\$raw|\$headers|\$_.Exception.Message/);
 assert.match(loop,/\$code -in 401,403/);
 // Keep the polling script compatible with Windows PowerShell 5.1 source decoding.
 assert.doesNotMatch(script,/[^\u0000-\u007F]/u);
});
