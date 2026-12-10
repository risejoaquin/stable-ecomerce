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

test('Instagram natural: entiende la frase con errata y pregunta solo por efectivo antes de presentar resumen',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 assert.match(await h.check(event('MENÚ')),/Dime qué waffles quieres y si es para recoger o a domicilio/);
 assert.match(await h.check(event('quiero in chicken waffle para recoger.')),/efectivo/i);
 assert.equal((await h.orders()).length,0);
 const text=await h.check(event('efectivo'));
 assert.match(text,/Chicken Waffle Spicy Honey.*105\.00/);
 const code=text.match(/CONFIRMO ([a-f\d]{8})/)[1];
 assert.match(await h.check(event('CONFIRMO '+code)),/Folio/);
 const [o]=await h.orders();
 assert.equal(o.fulfillment,'pickup');assert.equal(o.details.name,'@tester');assert.equal(o.total,10500);
});

test('Instagram natural: una instrucción completa de efectivo confirma y una repetición semántica no duplica',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 const request='hola, buenas tardes, quiero un chicken waffle para recoger. Pago en efectivo';
 const reply=await h.check(event(request));
 assert.match(reply,/Pedido de prueba confirmado.*105\.00.*NO PREPARAR/);
 assert.match(await h.check(event(request)),/ya se registró/);
 const [order,...more]=await h.orders();assert.equal(more.length,0);assert.equal(order.total,10500);
 assert.match(await h.check(event('ESTADO '+order.folio.slice(0,8))),/efectivo por cobrar/);
 assert.match(await h.check(event('CANCELAR')),/ya fue registrado/);
 assert.match(await h.check(event('NUEVO PEDIDO')),/Qué waffles/);
 assert.match(await h.check(event(request)),/Pedido de prueba confirmado/);assert.equal((await h.orders()).length,2);
});

test('Instagram natural: el carrito múltiple domicilio pide dirección, nombre y efectivo de uno en uno',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 assert.match(await h.check(event('SÍ')),/No tengo una cotización activa/);
 assert.match(await h.check(event('quiero chicken waffle y fresa y crema a domicilio')),/dirección/);
 assert.match(await h.check(event('quiero hablar con un humano')),/No puedo garantizar/);
 assert.match(await h.check(event('Calle de prueba 84')),/a nombre/i);
 assert.match(await h.check(event('Joaquín de prueba')),/efectivo/);
 assert.match(await h.check(event('pagar por transferencia')),/todavía no está habilitada/);
 const text=await h.check(event('efectivo'));
 assert.match(text,/Subtotal \$200\.00 · Envío \$40\.00 · Total \$240\.00 MXN/);
 assert.equal((await h.orders()).length,0);
 assert.match(await h.check(event('sí')),/Folio/);
 const [o]=await h.orders();assert.equal(o.total,24000);assert.equal(o.details.name,'Joaquín de prueba');
 assert.equal(o.details.address,'Calle de prueba 84');assert.equal(o.details.lines.length,2);
});

test('Instagram: edición, QR antiguo, cancelación, agotados, ambigüedad y otra cuenta no crean pedidos prematuros',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 assert.match(await h.check(event('quiero un pollo')),/Spicy Honey y Pollo BBQ/);
 assert.match(await h.check(event('quiero uno de Nutella para recoger')),/No encontré ese waffle/);
 assert.match(await h.check(event('quiero chicken waffle y Nutella para recoger')),/No añadí nada/);
 h.db.saveMenu('pollo_bbq',{cents:10500,paused:true,revision:0});
 assert.match(await h.check(event('quiero pollo bbq')),/no está disponible/);
 assert.match(await h.check(event('quiero un chicken waffle para recoger')),/efectivo/i);
 const first=await h.check(event('efectivo'));const c1=first.match(/CONFIRMO ([a-f\d]{8})/)[1];
 assert.match(await h.check(event('EDITAR')),/en edición/);
 assert.match(await h.check(event('SÍ')),/No tengo una cotización activa/);
 const next=await h.check(event('agrega una fresa y crema'));const c2=next.match(/CONFIRMO ([a-f\d]{8})/)[1];assert.notEqual(c1,c2);
 assert.match(await h.check(event('CONFIRMO '+c1)),/No tengo una cotización activa/);
 assert.match(await h.check(event('CANCELAR')),/Borrador cancelado/);
 assert.match(await h.check(event('CONFIRMO '+c2)),/No tengo una cotización activa/);
 assert.deepEqual(await h.orders(),[]);
});

test('Instagram: datos de atención conocidos únicamente; no promete horarios ni cargos',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 for(const [input,answer] of [['¿Dónde están?',/No tengo una dirección/],['¿Cuánto tarda?',/No puedo confirmar horarios/],['¿Cómo pago?',/No se hacen cargos/],['No entiendo',/No entendí el mensaje/]]){
  assert.match(await h.check(event(input)),answer);
 }
 assert.deepEqual(await h.orders(),[]);
});

test('un Sí no confirma si el resumen no fue aceptado por el proveedor, ni cuando expira',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 assert.match(await h.check(event('quiero chicken waffle')),/recoger o a domicilio/);
 assert.match(await h.check(event('recoger')),/efectivo/i);
 assert.equal((await h.deliver(event('efectivo'))).status,200);
 const summary=h.db.zTake(Date.now(),cfg.accountId,instagramReplyPrefix(cfg));
 const code=summary.reply.match(/CONFIRMO ([a-f\d]{8})/)[1];
 assert.match(await h.check(event('SÍ')),/responde CONFIRMO/);
 assert.equal((await h.orders()).length,0);
 const key=createHash('sha256').update(JSON.stringify(['instagram-order-qa-v1',cfg.profileId,cfg.accountId,'ig-qa-fixture',cfg.allowedSender])).digest('hex');
 const d=h.db.zDraft(key);
 h.db.zSaveDraft(key,d.token,d.sent,Date.now()-1,d.data);
 assert.match(await h.check(event('CONFIRMO '+code)),/No tengo una cotización activa/);
 assert.deepEqual(await h.orders(),[]);
});

test('no crea carrito de dos waffles si individualmente hay stock pero comparten el último ingrediente',async t=>{
 const h=await harness(t,{instagramOrderQA:true});
 h.db.inventory.setupIngredient({id:'masa',name:'Masa QA',unit:'g'});
 h.db.inventory.movement({requestId:randomUUID(),ingredientId:'masa',kind:'receipt',quantity:30});
 for(const product of ['fresa','pollo_picante'])h.db.inventory.setRecipe(product,{ingredients:[{ingredientId:'masa',quantity:20}]});
 assert.match(await h.check(event('Quiero chicken waffle y fresa para recoger. Pago en efectivo')),/ingredientes suficientes/);
 assert.deepEqual(await h.orders(),[]);
 assert.equal(h.db.inventory.dto().ingredients[0].quantity,30);
 assert.equal(await h.claim(),null);
});
