import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash,randomUUID} from 'node:crypto';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';
import {instagramReplyPrefix} from '../instagram.mjs';

const cfg={profileId:'garden-profile',accountId:'garden-instagram',allowedSender:'tester-id',secret:'test-only-zernio-secret-ig',apiKey:'ig-key-fake'};
const printToken='f'.repeat(64),site='https://garden.example',operatorKey='operator-fixture-password';
const example='PEDIDO; Producto: jamon_queso; Cantidad: 1; Modalidad: entrega; Nombre: QA; Dirección: Domicilio ficticio; Pago: efectivo';
function event(text,over={}){
 return {id:randomUUID(),event:'message.received',account:{accountId:cfg.accountId,profileId:cfg.profileId},
  message:{id:'message_'+randomUUID(),platformMessageId:'mid.synthetic-garden-order',direction:'incoming',platform:'instagram',conversationId:'ig-qa-fixture',
   sender:{id:cfg.allowedSender,username:'tester'},text,sentAt:new Date().toISOString()},...over};
}
async function harness(t,{instagramOrderQA=false,instagramPrintQA=false,zernioConfig=cfg}={}){
 const db=openStore(':memory:');
 const app=makeServer({db,site,operatorKey,zernio:zernioConfig,instagramOrderQA,instagramPrintQA,printToken,
  fetcher:async()=>{assert.fail('No se deben llamar proveedores en esta prueba');}});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const origin='http://127.0.0.1:'+app.address().port;
 const post=(route,body,headers)=>fetch(origin+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const deliver=(body,path='/webhooks/zernio')=>post(path,body,{'x-zernio-event':body.event,'x-zernio-event-id':body.id,
  'x-zernio-signature':createHmac('sha256',cfg.secret).update(JSON.stringify(body)).digest('hex')});
 const login=await post('/api/operators/login',{key:operatorKey},{origin:site});
 assert.equal(login.status,200);
 const ops={origin:site,cookie:login.headers.get('set-cookie').split(';')[0]};
 const orders=async()=>{const r=await fetch(origin+'/api/operators/orders',{headers:ops});assert.equal(r.status,200);return (await r.json()).orders;};
 const claim=async()=>{const r=await post('/api/print/claim',{},{authorization:'Bearer '+printToken});assert.equal(r.status,200);return (await r.json()).job;};
 const reply=()=>{const row=db.zTake(Date.now(),cfg.accountId,instagramReplyPrefix(zernioConfig));assert.ok(row);db.zMark(row.event,'sent');return row.reply;};
 const check=async body=>{assert.equal((await deliver(body)).status,200);return reply();};
 const confirm=async()=>{const quote=await check(event(example));const code=quote.match(/CONFIRMO ([a-f\d]{8})/)?.[1];assert.ok(code);const e=event('CONFIRMO '+code);
  const confirmation=await check(e);return {quote,confirmation,e};};
 return {claim,confirm,deliver,orders,db,ops,post,check};
}

test('Instagram mantiene MENÚ sin activar pedidos; diagnóstico y remitente ajeno no generan salida',async t=>{
 const h=await harness(t,{instagramPrintQA:true});
 assert.match(await h.check(event('MENÚ')),/Jamón y queso · \$89\.00/);
 assert.match(await h.check(event(example)),/Solo el menú está disponible/);
 const another=event(example);another.message.sender.id='someone-else';
 for(const e of [another,event(example,{test:true})])assert.deepEqual(await (await h.deliver(e)).json(),{ok:true,ignored:true});
 assert.equal((await h.deliver(event(example),'/webhooks/zernio/whatsapp')).status,503);
 assert.equal(await h.claim(),null);
 assert.deepEqual(await h.orders(),[]);
});

test('Instagram de QA: firma válida, efectivo por cobrar, consumo único y comanda en cola sin salida física por defecto',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 h.db.inventory.setupIngredient({id:'queso',name:'Queso QA',unit:'g'});
 h.db.inventory.movement({requestId:randomUUID(),ingredientId:'queso',kind:'receipt',quantity:75});
 h.db.inventory.setRecipe('jamon_queso',{ingredients:[{ingredientId:'queso',quantity:20}]});
 assert.match(await h.check(event(example.replace('Pago: efectivo','Pago: tarjeta'))),/Pago: efectivo/);
 const {confirmation,quote,e}=await h.confirm();
 assert.match(quote,/129\.00/);assert.match(confirmation,/Efectivo por cobrar/);
 const r=await h.deliver(e);
 assert.deepEqual(await r.json(),{ok:true,duplicate:true});
 assert.match(await h.check(event(e.message.text)),/ya se registró/);
 const [o,...others]=await h.orders();
 assert.equal(others.length,0);assert.equal(o.source,'instagram');assert.equal(o.total,12900);
 assert.equal(o.checkoutStatus,'cash_due');assert.equal(o.inventoryStatus,'deducted');assert.equal(o.printStatus,'queued');
 const inventory=h.db.inventory.dto();
 assert.equal(inventory.ingredients[0].quantity,55);
 assert.equal(inventory.movements.filter(m=>m.kind==='sale'&&m.orderFolio===o.folio).length,1);
 const manual=await h.post('/api/operators/orders/'+o.folio+'/print-manual',{},h.ops);
 assert.equal(manual.status,409);
 assert.equal((await manual.json()).code,'instagram_print_qa_disabled');
 assert.equal(await h.claim(),null);assert.equal((await h.orders())[0].printStatus,'queued');
});

test('con ambas señales de QA el puente ficticio recibe una comanda etiquetada y sin datos del cliente',async t=>{
 const h=await harness(t,{instagramOrderQA:true,instagramPrintQA:true});
 await h.confirm();
 const [o]=await h.orders();
 const jobs=(await Promise.all([h.claim(),h.claim()])).filter(Boolean);
 assert.equal(jobs.length,1);assert.equal(jobs[0].folio,o.folio);
 const paper=jobs[0].lines.join(' ');
 assert.match(paper,/COMANDA PRUEBA · INSTAGRAM.*NO PREPARAR.*129\.00/);
 assert.doesNotMatch(paper,/Domicilio ficticio|tester-id/);
 assert.equal(await h.claim(),null);
 const route='/api/operators/orders/'+o.folio;
 for(const status of ['preparing','out_for_delivery'])assert.equal((await h.post(route+'/fulfillment',{status},h.ops)).status,200);
 assert.equal((await h.post(route+'/fulfillment',{status:'completed'},h.ops)).status,409);
 assert.equal((await h.post(route+'/cash-received',{amountCents:12900},h.ops)).status,200);
 assert.equal((await h.post(route+'/fulfillment',{status:'completed'},h.ops)).status,200);
 assert.equal((await h.orders())[0].checkoutStatus,'cash_received');
});

test('no convierte órdenes, cotizaciones ni mensajes anteriores de Instagram en actividad de QA',async t=>{
 const h=await harness(t,{instagramOrderQA:true,instagramPrintQA:true});
 const legacyKey=createHash('sha256').update(JSON.stringify([cfg.profileId,cfg.accountId,'ig-qa-fixture',cfg.allowedSender])).digest('hex');
 const now=Date.now();
 h.db.zSaveDraft(legacyKey,'a0b1c2d3',now,now+60000,{mode:'pickup',details:{lines:[]}});
 const request_id=randomUUID(),folio=randomUUID();
 h.db.put({request_id,folio,fingerprint:'legacy',source:'instagram',payment:'unpaid',created:new Date(now).toISOString(),fulfillment:'pickup',total_minor:9500,details:{lines:[]}});
 h.db.zQueue('legacy-reply',cfg.accountId,'ig-qa-fixture','No reenviar este aviso viejo',now+60000);
 h.db.zQueue(instagramReplyPrefix({...cfg,allowedSender:'old-tester'})+'pending',cfg.accountId,'old-conversation','Aviso para el tester anterior',now+60000);
 assert.match(await h.check(event('CONFIRMO a0b1c2d3')),/No tengo una cotización activa/);
 assert.equal(h.db.zTake(Date.now(),cfg.accountId,instagramReplyPrefix(cfg)),undefined);
 const [only]=await h.orders();assert.equal(only.folio,folio);assert.equal(only.payment,'unpaid');assert.equal(only.fulfillmentStatus,'awaiting_payment');
 assert.equal(await h.claim(),null);
});


test('Instagram can lock a pilot to one observed conversation without importing other senders',async t=>{
 const zernioConfig={accountId:cfg.accountId,allowedConversation:'ig-qa-fixture',secret:cfg.secret,apiKey:cfg.apiKey};
 const h=await harness(t,{zernioConfig});
 const other=event('MENÚ');other.message.conversationId='other-conversation';
 const cross=event('MENÚ');cross.account.accountId='other-account';
 for(const e of [other,cross])assert.deepEqual(await (await h.deliver(e)).json(),{ok:true,ignored:true});
 assert.match(await h.check(event('MENÚ')),/Jamón y queso/);
 assert.deepEqual(await h.orders(),[]);
});
