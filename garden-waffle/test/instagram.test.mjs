import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {openStore} from '../store.mjs';
import {processZernio,validZernio} from '../instagram.mjs';
const now=Date.parse('2026-12-07T14:00:00Z'), secret='use-a-separate-test-secret';
const make=(id,text,offset=0)=>({id,event:'message.received',account:{accountId:'acct'},message:{direction:'incoming',platform:'instagram',conversationId:'conv',sender:{id:'tester'},text,sentAt:new Date(now+offset).toISOString()}});
test('sólo acepta la firma HMAC del cuerpo exacto',()=>{
 const body=Buffer.from(JSON.stringify(make('1','MENU')));
 const sig=createHmac('sha256',secret).update(body).digest('hex');
 assert.equal(validZernio(body,sig,secret),true);
 assert.equal(validZernio(Buffer.concat([body,Buffer.from(' ')]),sig,secret),false);
});
test('ignora cuenta ajena, remitente no habilitado, mensajes propios y simulaciones del proveedor',()=>{
 const db=openStore(':memory:'),opts={db,now,accountId:'acct',allowedSender:'tester'};
 try{
  assert.equal(processZernio({...opts,body:{...make('1','MENU'),account:{accountId:'other'}}}).ignored,true);
  const e=make('2','MENU');e.message.sender.id='unknown';
  assert.equal(processZernio({...opts,body:e}).ignored,true);
  e.message.sender.id='tester';e.message.direction='outgoing';
  assert.equal(processZernio({...opts,body:e}).ignored,true);
  assert.equal(processZernio({...opts,body:{...make('3','MENU'),test:true}}).ignored,true);
  assert.equal(db.zTake(now),undefined);
 }finally{db.close();}
});
test('cotiza entrega, confirma pendiente de cobro y no duplica el pedido',()=>{
 const db=openStore(':memory:'),opts={db,now,accountId:'acct',allowedSender:'tester'};
 try{
  const first=make('1','PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: entrega; Nombre: Prueba; Dirección: Calle ficticia');
  assert.equal(processZernio({...opts,body:first}).queued,true);
  assert.equal(processZernio({...opts,body:first}).duplicate,true);
  const reply=db.zTake(now).reply;
  const token=/CONFIRMO ([\da-f]{8})/.exec(reply)[1];
  assert.match(reply,/135\.00/);
  const confirm=make('2','CONFIRMO '+token,1);
  assert.equal(processZernio({...opts,body:confirm}).queued,true);
  assert.equal(processZernio({...opts,body:confirm}).duplicate,true);
  assert.equal(processZernio({...opts,body:make('3','CONFIRMO '+token,2)}).queued,true);
  assert.equal(db.list().length,1);
  assert.equal(db.list()[0].payment,'unpaid');
  assert.equal(db.list()[0].source,'instagram');
  assert.equal(db.list()[0].total_minor,13500);
 }finally{db.close();}
});
test('pedido confirmado se mantiene al volver a abrir el archivo SQLite',async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const tmp=mkdtempSync(join(tmpdir(),'gw-'));const file=join(tmp,'db.sqlite');let db=openStore(file);
 try{
  const opts={db,now,accountId:'acct',allowedSender:'tester'};
  processZernio({...opts,body:make('1','PEDIDO; Producto: chocolate; Cantidad: 1; Modalidad: recoger; Nombre: Prueba')});
  const key=/CONFIRMO ([\da-f]{8})/.exec(db.zTake(now).reply)[1];
  processZernio({...opts,body:make('2','CONFIRMO '+key,1)});
  const [o]=db.list();db.close();db=openStore(file);
  assert.equal(db.folio(o.folio).total_minor,10500);
  assert.equal(db.folio(o.folio).payment,'unpaid');
 }finally{db.close();rmSync(tmp,{force:true,recursive:true});}
});
