import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,mkdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';
import {kitchenPrintSchema} from '../kitchen-print.mjs';

const site='https://garden.example',operatorKey='only-operator-in-local-tests',printToken='a'.repeat(64);
const wa={secret:'isolated-wa-test-webhook-secret',apiKey:'fixture-wa',accountId:'test-wa-account',profileId:'garden-profile',allowedSender:'5215551239876'};
const ig={secret:'isolated-ig-test-webhook-secret',apiKey:'fixture-ig',accountId:'test-ig-account',profileId:'garden-profile',allowedSender:'ig-test-sender'};
const waPath='/webhooks/zernio/whatsapp';
const fixture='PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: entrega; Nombre: Persona QA; Dirección: Calle de prueba; Pago: efectivo';
function message(text,overrides={}){
 return {id:randomUUID(),event:'message.received',account:{accountId:wa.accountId,profileId:wa.profileId},
  message:{id:randomUUID(),platformMessageId:'wamid.qa-fixture',conversationId:'wa-test-conversation',platform:'whatsapp',
   direction:'incoming',sender:{id:wa.allowedSender},text,sentAt:new Date().toISOString()},...overrides};
}
async function harness(t,{configured=true}={}){
 const db=openStore(':memory:'),out=[];
 const app=makeServer({db,site,operatorKey,printToken,zernio:ig,zernioWhatsApp:configured?wa:{},fetcher:async(url,init)=>{
  assert.equal(new URL(url).origin,'https://zernio.com');
  const data=JSON.parse(init.body);
  out.push({data,route:new URL(url).pathname,key:init.headers.authorization});
  return Response.json({ok:true});
 }});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key:operatorKey},{origin:site});
 assert.equal(login.status,200);
 const ops={origin:site,cookie:login.headers.get('set-cookie').split(';')[0]};
 const deliver=(body,path=waPath,secret=wa.secret)=>post(path,body,{'x-zernio-event':body.event,
  'x-zernio-event-id':body.id,'x-zernio-signature':createHmac('sha256',secret).update(JSON.stringify(body)).digest('hex')});
 const claim=async()=>{const r=await post('/api/print/claim',{},{authorization:'Bearer '+printToken});assert.equal(r.status,200);return (await r.json()).job};
 const orders=async()=>{const r=await fetch(base+'/api/operators/orders',{headers:ops});assert.equal(r.status,200);return (await r.json()).orders};
 return {db,out,ops,deliver,claim,orders,post};
}
async function waitFor(predicate){
 const timeout=Date.now()+5000;
 while(!predicate()&&Date.now()<timeout)await new Promise(r=>setTimeout(r,30));
 assert.ok(predicate(),'No llegó la respuesta simulada al inbox');
}

test('WhatsApp legítimo cotiza, confirma por cobrar y encola solo una vez, sin publicar datos de cliente',async t=>{
 const h=await harness(t);
 h.db.inventory.setupIngredient({id:'masa',name:'Masa QA',unit:'g'});
 h.db.inventory.movement({ingredientId:'masa',quantity:50,kind:'receipt',requestId:randomUUID()});
 h.db.inventory.setRecipe('fresa',{ingredients:[{ingredientId:'masa',quantity:20}]});
 // IG and WA polling may run in either order; neither worker may take the other's row.
 const igEvent=message('MENU',{account:{accountId:ig.accountId,profileId:ig.profileId}});
 Object.assign(igEvent.message,{platform:'instagram',conversationId:'ig-test-conversation',sender:{id:ig.allowedSender}});
 assert.equal((await h.deliver(igEvent,'/webhooks/zernio',ig.secret)).status,200);
 const asked=message(fixture);
 assert.deepEqual(await (await h.deliver(asked)).json(),{ok:true,queued:true});
 assert.deepEqual(await (await h.deliver(asked)).json(),{ok:true,duplicate:true});
 assert.equal(await h.claim(),null);
 assert.equal(h.db.inventory.dto().ingredients[0].quantity,50);
 await waitFor(()=>h.out.length===2);
 const igText=h.out.find(o=>o.data.accountId===ig.accountId);
 const quote=h.out.find(o=>o.data.accountId===wa.accountId);
 assert.equal(igText.key,'Bearer fixture-ig');
 assert.equal(quote.key,'Bearer fixture-wa');
 assert.equal(quote.route,'/api/v1/inbox/conversations/wa-test-conversation/messages');
 assert.match(quote.data.message,/135\.00/);
 const code=quote.data.message.match(/CONFIRMO ([a-f\d]{8})/)[1];
 const confirmed=message('CONFIRMO '+code);
 assert.equal((await h.deliver(confirmed)).status,200);
 assert.deepEqual(await (await h.deliver(confirmed)).json(),{ok:true,duplicate:true});
 assert.equal((await h.deliver(message('CONFIRMO '+code))).status,200);
 const [order,...other]=await h.orders();
 assert.equal(other.length,0);
 assert.equal(order.source,'whatsapp');
 assert.equal(order.checkoutStatus,'cash_due');
 assert.equal(order.fulfillmentStatus,'received');
 assert.equal(order.total,13500);
 assert.equal(order.printStatus,'queued');
 assert.equal(order.inventoryStatus,'deducted');
 const ledger=h.db.inventory.dto();assert.equal(ledger.ingredients[0].quantity,30);
 assert.equal(ledger.movements.filter(m=>m.kind==='sale'&&m.orderFolio===order.folio).length,1);
 const jobs=(await Promise.all([h.claim(),h.claim()])).filter(Boolean);
 assert.equal(jobs.length,1);
 assert.equal(jobs[0].folio,order.folio);
 assert.match(jobs[0].lines.join(' '),/WHATSAPP.*NO PREPARAR.*135\.00/);
 assert.doesNotMatch(jobs[0].lines.join(' '),/5215551239876|Calle de prueba|Persona QA/);
 const path='/api/operators/orders/'+order.folio;
 for(const status of ['preparing','out_for_delivery'])assert.equal((await h.post(path+'/fulfillment',{status},h.ops)).status,200);
 assert.equal((await h.post(path+'/fulfillment',{status:'completed'},h.ops)).status,409);
 assert.equal((await h.post(path+'/cash-received',{amountCents:13500},h.ops)).status,200);
 assert.equal((await h.post(path+'/fulfillment',{status:'completed'},h.ops)).status,200);
 assert.equal((await h.orders())[0].checkoutStatus,'cash_received');
});

test('WhatsApp cerrado a remitentes, cuentas y perfiles ajenos; la muestra no solicita ni imprime',async t=>{
 const h=await harness(t);
 const unconfigured=await harness(t,{configured:false});
 assert.equal((await unconfigured.deliver(message(fixture))).status,503);
 const wrongAccount=message(fixture,{account:{accountId:'another-wa',profileId:wa.profileId}});
 const wrongProfile=message(fixture,{account:{accountId:wa.accountId,profileId:'another-profile'}});
 const sample=message(fixture,{test:true});
 const wrongSender=message(fixture);wrongSender.message.sender.id='5215550000000';
 const wrongPlatform=message(fixture);wrongPlatform.message.platform='instagram';
 for(const e of [wrongSender,wrongAccount,wrongProfile,wrongPlatform,sample]){
  assert.deepEqual(await (await h.deliver(e)).json(),{ok:true,ignored:true});
 }
 assert.equal(h.db.zTake(Date.now(),wa.accountId),undefined);
 assert.deepEqual(await h.orders(),[]);
 assert.equal(await h.claim(),null);
});

test('pausa, falta de consentimiento de efectivo, cambio de precio o agotado no generan orden o comanda',async t=>{
 const h=await harness(t);
 const reply=async e=>{
  await h.deliver(e);
  const row=h.db.zTake(Date.now(),wa.accountId);assert.ok(row);
  h.db.zMark(row.event,'sent');return row.reply;
 };
 assert.match(await reply(message(fixture.replace('Pago: efectivo','Pago: transferencia'))),/Pago: efectivo/);
 const code=(await reply(message(fixture))).match(/CONFIRMO ([a-f\d]{8})/)[1];
 h.db.setOrdersOpen(false);
 assert.match(await reply(message('CONFIRMO '+code)),/pausados/);
 h.db.setOrdersOpen(true);
 h.db.saveMenu('fresa',{revision:0,cents:9750,paused:false});
 assert.match(await reply(message('CONFIRMO '+code)),/precio cambió/);
 const next=(await reply(message(fixture))).match(/CONFIRMO ([a-f\d]{8})/)[1];
 h.db.saveMenu('fresa',{revision:1,cents:9750,paused:true});
 assert.match(await reply(message('CONFIRMO '+next)),/agotó/);
 assert.equal(await h.claim(),null);
 assert.deepEqual(await h.orders(),[]);
});

test('migración de SQLite conserva pedidos, estado y referencia de la cola de impresión anteriores',()=>{
 const dir=mkdtempSync(join(tmpdir(),'gw-wa-migration-')),path=join(dir,'app.db');
 let db=new DatabaseSync(path);
 let migrated;
 try{
  db.exec(`CREATE TABLE gw_orders(
   request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, folio TEXT UNIQUE NOT NULL,
   created TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('web','pos','instagram')),
   payment TEXT NOT NULL CHECK(payment IN ('unpaid','paid','cash')),
   fulfillment TEXT NOT NULL,total_minor INTEGER NOT NULL,payload TEXT NOT NULL,stripe_session TEXT UNIQUE);
   CREATE TABLE gw_fulfillment(order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
    stage TEXT NOT NULL,changed TEXT NOT NULL);
   ${kitchenPrintSchema}`);
  const created=new Date().toISOString(),request_id=randomUUID(),folio=randomUUID();
  db.prepare('INSERT INTO gw_orders VALUES(?,?,?,?,?,?,?,?,?,?)').run(request_id,'previous',folio,created,'web','paid','pickup',9500,'{"lines":[]}','cs_test_previous');
  db.prepare('INSERT INTO gw_fulfillment VALUES(?,?,?)').run(request_id,'preparing',created);
  db.prepare("INSERT INTO gw_kitchen_print_jobs(order_id,state,created) VALUES(?,'spooled',?)").run(request_id,Date.now());
  db.close();db=null;
  migrated=openStore(path);
  assert.equal(migrated.folio(folio).fulfillment_stage,'preparing');
  assert.equal(migrated.folio(folio).stripe_session,'cs_test_previous');
  assert.equal(migrated.print.state(request_id,Date.now()),'spooled');
  const saved=new DatabaseSync(path+'.pre-wa-v1.sqlite',{readOnly:true});
  try{
   assert.doesNotMatch(saved.prepare("SELECT sql FROM sqlite_schema WHERE name='gw_orders'").get().sql,/'whatsapp'/);
   assert.equal(saved.prepare('SELECT stripe_session FROM gw_orders WHERE folio=?').get(folio).stripe_session,'cs_test_previous');
   assert.equal(saved.prepare('SELECT state FROM gw_kitchen_print_jobs WHERE order_id=?').get(request_id).state,'spooled');
  }finally{saved.close();}
  assert.equal(existsSync(path+'.pre-wa-v1.sqlite.part'),false);
  assert.equal(migrated.put({request_id:randomUUID(),folio:randomUUID(),created,source:'whatsapp',payment:'cash',fulfillment:'pickup',
   total_minor:9500,fingerprint:'new',details:{lines:[]}}).source,'whatsapp');
  migrated.close();migrated=null;
  migrated=openStore(path);
  assert.equal(migrated.list().length,2);
  const unchanged=new DatabaseSync(path+'.pre-wa-v1.sqlite',{readOnly:true});
  try{assert.equal(unchanged.prepare('SELECT count(*) n FROM gw_orders').get().n,1);}finally{unchanged.close();}
 }finally{db?.close();migrated?.close();rmSync(dir,{recursive:true,force:true});}
});


test('si la copia SQLite pre-migración no puede publicarse, el arranque conserva la base antigua',()=>{
 const dir=mkdtempSync(join(tmpdir(),'gw-wa-backup-fail-')),path=join(dir,'app.db'),backup=path+'.pre-wa-v1.sqlite';
 const legacy=new DatabaseSync(path);
 try{
  legacy.exec(`CREATE TABLE gw_orders(
   request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, folio TEXT UNIQUE NOT NULL,
   created TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('web','pos','instagram')),
   payment TEXT NOT NULL CHECK(payment IN ('unpaid','paid','cash')),
   fulfillment TEXT NOT NULL,total_minor INTEGER NOT NULL,payload TEXT NOT NULL,stripe_session TEXT UNIQUE);`);
  legacy.prepare('INSERT INTO gw_orders VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),'old',randomUUID(),new Date().toISOString(),'web','paid','pickup',9500,'{}','cs_test_old');
 }finally{legacy.close();}
 try{
  mkdirSync(backup); // A directory cannot be replaced by SQLite's backup file.
  assert.throws(()=>openStore(path),/La migración no se inició/);
  assert.equal(existsSync(backup+'.part'),false);
  const stillOld=new DatabaseSync(path,{readOnly:true});
  try{
   assert.doesNotMatch(stillOld.prepare("SELECT sql FROM sqlite_schema WHERE name='gw_orders'").get().sql,/'whatsapp'/);
   assert.equal(stillOld.prepare('SELECT total_minor FROM gw_orders').get().total_minor,9500);
  }finally{stillOld.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
