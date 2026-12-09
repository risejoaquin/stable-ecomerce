import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {instagramReplyPrefix, processZernio} from '../instagram.mjs';

function fixture(t,active=true){
 const db=openStore(':memory:');t.after(()=>db.close());
 const cfg={profileId:'profile',accountId:'account',allowedSender:'tester'};
 const registers=[],attachments=[],prints=[];
 const folio='aabbccdd-1234-1234-1234-123456789abc';
 const transfer=active?{
  register(input){registers.push(input);return {folio,totalCents:input.details.total};},
  pending(scope){return registers[0]?.scope===scope?{folio}:null;},
  attach(input){attachments.push(input);return true;}
 }:null;
 const send=(text,{image=false,verified=false,sender='tester',conversationId='conversation'}={})=>{
  const now=Date.now(),id=randomUUID();
  const body={id,event:'message.received',account:{profileId:'profile',accountId:'account'},
   message:{platform:'instagram',direction:'incoming',sender:{id:sender,username:'test'},sentAt:new Date(now).toISOString(),conversationId,text,
    attachments:image?[{type:'image'}]:[]}};
  const verifiedReceipt=verified?{event:id,receiptBytes:Buffer.from('fixture'),contentType:'image/png'}:null;
  const status=processZernio({...cfg,db,body,now,instagramOrderQA:true,transfer,verifiedReceipt,onOrderConfirmed:x=>prints.push(x)});
  const row=db.zTake(now,cfg.accountId,instagramReplyPrefix(cfg));
  if(row)db.zMark(row.event,'sent');
  return {status,reply:row?.reply??''};
 };
 return {send,registers,attachments,prints,folio};
}
const natural='Hola, buenas tardes, quiero un chicken waffle para recoger. Pago con transferencia.';
test('IG transferencia habilitada acepta una solicitud natural sin pago ni comanda',t=>{
 const f=fixture(t);
 assert.match(f.send(natural).reply,/AABBCCDD.*105\.00.*pendiente.*ni se enviará a cocina/);
 assert.equal(f.registers.length,1);assert.equal(f.registers[0].details.total,10500);
 assert.equal(f.registers[0].mode,'pickup');assert.match(f.registers[0].requestId,/^[0-9a-f-]{36}$/);
 assert.equal(f.registers[0].details.cash,null);assert.equal(f.prints.length,0);
 assert.match(f.send(natural).reply,/Ya hay una transferencia pendiente/);assert.equal(f.registers.length,1);
 assert.match(f.send('ESTADO aabbccdd').reply,/pendiente/);
});
test('IG transferencia desactivada ni registra ni consume imágenes',t=>{
 const f=fixture(t,false);
 assert.match(f.send(natural).reply,/no está habilitada/);
 assert.deepEqual(f.send('',{image:true,verified:true}).status,{ignored:true});
 assert.equal(f.registers.length,0);assert.equal(f.prints.length,0);
});
test('IG transferencia incompleta requiere elección y resumen antes del código',t=>{
 const f=fixture(t);
 assert.match(f.send('Quiero un chicken waffle para recoger').reply,/transferencia/);
 const reply=f.send('transferencia').reply, code=reply.match(/CONFIRMO ([a-f0-9]{8})/)?.[1];
 assert.ok(code);assert.equal(f.registers.length,0);
 assert.match(f.send('CONFIRMO '+code).reply,/revisión manual/);assert.equal(f.registers.length,1);assert.equal(f.prints.length,0);
});
test('IG permite único comprobante verificado con folio del mismo chat; no confirma pago',t=>{
 const f=fixture(t);f.send(natural);
 assert.match(f.send('Folio 12345678',{image:true,verified:true}).reply,/No se guardó/);
 assert.match(f.send('',{image:true}).reply,/No pude guardar/);
 assert.match(f.send('',{image:true,verified:true,conversationId:'other'}).reply,/No hay una transferencia pendiente/);
 assert.deepEqual(f.send('',{image:true,verified:true,sender:'other'}).status,{ignored:true});
 assert.equal(f.attachments.length,0);
 assert.match(f.send('Folio aabbccdd',{image:true,verified:true}).reply,/pago no está confirmado/);
 assert.equal(f.attachments.length,1);assert.equal(f.attachments[0].folio,f.folio);
 assert.equal(f.prints.length,0);
});
