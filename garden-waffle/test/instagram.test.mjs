import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {processZernio,validZernio,validZernioEnvelope,isZernioPilotReady,deliverZernioReply} from '../instagram.mjs';
const now=Date.parse('2026-12-07T14:00:00Z'), secret='use-a-separate-test-secret';
const make=(id,text,offset=0)=>({id,event:'message.received',account:{accountId:'acct',profileId:'profile'},message:{direction:'incoming',platform:'instagram',conversationId:'conv',sender:{id:'tester'},text,sentAt:new Date(now+offset).toISOString()}});
test('sólo acepta la firma HMAC del cuerpo exacto',()=>{
 const body=Buffer.from(JSON.stringify(make('1','MENU')));
 const sig=createHmac('sha256',secret).update(body).digest('hex');
 assert.equal(validZernio(body,sig,secret),true);
 assert.equal(validZernio(Buffer.concat([body,Buffer.from(' ')]),sig,secret),false);
});
test('ignora cuenta ajena, remitente no habilitado, mensajes propios y simulaciones del proveedor',()=>{
 const db=openStore(':memory:'),opts={db,now,accountId:'acct',profileId:'profile',allowedSender:'tester',instagramOrderQA:true};
 try{
  assert.equal(processZernio({...opts,body:{...make('1','MENU'),account:{accountId:'other',profileId:'profile'}}}).ignored,true);
  assert.equal(processZernio({...opts,body:{...make('1','MENU'),account:{accountId:'acct',profileId:'other'}}}).ignored,true);
  assert.equal(processZernio({...opts,body:{...make('1','MENU'),account:{accountId:'acct'}}}).ignored,true);
  assert.equal(processZernio({...opts,body:{...make('1','MENU'),metadata:{standby:true}}}).ignored,true);
  const e=make('2','MENU');e.message.sender.id='unknown';
  assert.equal(processZernio({...opts,live:true,body:e}).ignored,true);
  e.message.sender.id='tester';e.message.direction='outgoing';
  assert.equal(processZernio({...opts,body:e}).ignored,true);
  assert.equal(processZernio({...opts,body:{...make('3','MENU'),test:true}}).ignored,true);
  assert.equal(db.zTake(now),undefined);
 }finally{db.close();}
});
test('cotiza entrega, confirma pendiente de cobro y no duplica el pedido',()=>{
 const db=openStore(':memory:'),opts={db,now,accountId:'acct',profileId:'profile',allowedSender:'tester',instagramOrderQA:true};
 try{
  const first=make('1','PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: entrega; Nombre: Prueba; Dirección: Calle ficticia; Pago: efectivo');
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
  assert.equal(db.list()[0].payment,'cash');
  assert.equal(db.list()[0].source,'instagram');
  assert.equal(db.list()[0].total_minor,13500);
 }finally{db.close();}
});
test('pedido confirmado se mantiene al volver a abrir el archivo SQLite',async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const tmp=mkdtempSync(join(tmpdir(),'gw-'));const file=join(tmp,'db.sqlite');let db=openStore(file);
 try{
  const opts={db,now,accountId:'acct',profileId:'profile',allowedSender:'tester',instagramOrderQA:true};
  processZernio({...opts,body:make('1','PEDIDO; Producto: pollo_picante; Cantidad: 1; Modalidad: recoger; Nombre: Prueba; Pago: efectivo')});
  const key=/CONFIRMO ([\da-f]{8})/.exec(db.zTake(now).reply)[1];
  processZernio({...opts,body:make('2','CONFIRMO '+key,1)});
  const [o]=db.list();db.close();db=openStore(file);
  assert.equal(db.folio(o.folio).total_minor,10500);
  assert.equal(db.folio(o.folio).payment,'cash');
 }finally{db.close();rmSync(tmp,{force:true,recursive:true});}
});

test('configuración del piloto exige perfil, cuenta, remitente autorizado y secretos',()=>{
 const config={apiKey:'fake-key',secret,profileId:'profile',accountId:'acct',allowedSender:'tester'};
 assert.equal(isZernioPilotReady(config),true);
 for(const key of Object.keys(config))assert.equal(isZernioPilotReady({...config,[key]:'',live:true}),false,key);
});
test('sobre oficial exige identificador y evento en cuerpo y encabezados',()=>{
 const body=make('message_1','MENU');
 const headers={'x-zernio-event-id':body.id,'x-zernio-event':body.event};
 assert.equal(validZernioEnvelope(body,headers),true);
 assert.equal(validZernioEnvelope(body,{}),false);
 assert.equal(validZernioEnvelope(body,{...headers,'x-zernio-event-id':'another'}),false);
 assert.equal(validZernioEnvelope(body,{...headers,'x-zernio-event':'webhook.test'}),false);
 assert.equal(validZernioEnvelope({},{}),false);
 const diagnostic={id:'webhook.test:sample_1',event:'webhook.test'};
 assert.equal(validZernioEnvelope(diagnostic,{'x-zernio-event-id':diagnostic.id,'x-zernio-event':'webhook.test'}),true);
});
test('salida sólo alcanza la cuenta del piloto y no sigue redirecciones',async()=>{
 const row={conversation:'conv',account:'acct',reply:'Sin datos de pago'};
 let calls=0,discarded=0;
 const cfg={accountId:'acct',apiKey:'fake-key',fetcher:async(url,options)=>{
  calls++;
  assert.equal(url,'https://zernio.com/api/v1/inbox/conversations/conv/messages');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.authorization,'Bearer fake-key');
  assert.deepEqual(JSON.parse(options.body),{accountId:'acct',message:'Sin datos de pago'});
  return {ok:true,body:{cancel:async()=>{discarded++;}}};
 }};
 assert.equal(await deliverZernioReply({...cfg,row:{...row,account:'other'}}),'failed');
 assert.equal(calls,0);
 assert.equal(await deliverZernioReply({...cfg,row}),'sent');
 assert.equal(calls,1);
 assert.equal(discarded,1);
 assert.equal(await deliverZernioReply({...cfg,row,fetcher:async()=>({ok:false})}),'failed');
 assert.equal(await deliverZernioReply({...cfg,row,fetcher:async()=>{throw new Error('provider private data');}}),'unknown');
});

test('Instagram de prueba no crea pedido si la receta se agota tras cotizar',()=>{
 const db=openStore(':memory:'),opts={db,now,accountId:'acct',profileId:'profile',allowedSender:'tester',instagramOrderQA:true};
 try{
  db.zTransaction(()=>{
   db.inventory.setupIngredient({id:'masa',name:'Masa',unit:'g'});
   db.inventory.setRecipe('fresa',{ingredients:[{ingredientId:'masa',quantity:20}]});
   db.inventory.movement({requestId:randomUUID(),ingredientId:'masa',kind:'receipt',quantity:20});
  });
  processZernio({...opts,body:make('1','PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: recoger; Nombre: QA; Pago: efectivo')});
  const token=/CONFIRMO ([\da-f]{8})/.exec(db.zTake(now).reply)[1];
  db.zTransaction(()=>db.inventory.movement({requestId:randomUUID(),ingredientId:'masa',kind:'adjustment',quantity:-20,note:'Conteo de QA'}));
  processZernio({...opts,body:make('2','CONFIRMO '+token,1)});
  assert.match(db.zTake(now).reply,/se agotó antes de confirmar/);
  assert.equal(db.list().length,0);
 }finally{db.close();}
});
test('Instagram rechaza una confirmación con precio desactualizado y cotiza el nuevo precio',()=>{
 const db=openStore(':memory:'),opts={db,now,accountId:'acct',profileId:'profile',allowedSender:'tester',instagramOrderQA:true};
 const draft='PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: recoger; Nombre: Prueba; Pago: efectivo';
 try{
  processZernio({...opts,body:make('1',draft)});
  const token=/CONFIRMO ([\da-f]{8})/.exec(db.zTake(now).reply)[1];
  db.saveMenu('fresa',{cents:11000,paused:false,revision:0});
  processZernio({...opts,body:make('2','CONFIRMO '+token,1)});
  assert.match(db.zTake(now).reply,/precio cambió/);assert.equal(db.list().length,0);
  processZernio({...opts,body:make('3',draft,2)});
  assert.match(db.zTake(now).reply,/110\.00/);
 }finally{db.close();}
});
