import {test} from 'node:test';
import {DatabaseSync, backup} from 'node:sqlite';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

const origin='https://garden.example',key='fixture-cash-operator-key',secret='whsec_fixture_sandbox';
const route='/api/operators/cash-register';
async function fixture(t,{path=':memory:',initial='2026-12-07T18:00:00Z'}={}){
 const db=openStore(path);
 let now=Date.parse(initial),session=null;
 const app=makeServer({db,operatorKey:key,site:origin,cashNow:()=>now,webhookSecret:secret,stripeKey:'sk_test_fixture',
  fetcher:async(input,request)=>{
   assert.equal(new URL(input).origin,'https://api.stripe.com');
   assert.equal(request.method,'POST');
   const requestId=request.body.get('metadata[request_id]');
   session={id:'cs_test_fixture_'+requestId.replaceAll('-',''),url:'https://checkout.stripe.com/pay/test',payment_status:'unpaid',status:'open',currency:'mxn',amount_total:9500,livemode:false,metadata:{request_id:requestId}};
   return new Response(JSON.stringify(session));
  }});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const req=(p,body,headers={})=>fetch(base+p,{method:body===undefined?'GET':'POST',headers:{...headers,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const login=await req('/api/operators/login',{key},{origin});
 assert.equal(login.status,200);
 const ops={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
 return {req,ops,db,setClock:value=>{now=Date.parse(value);},
  get:(before='')=>req(route+before,undefined,ops),
  open:body=>req(route+'/open',body,ops),
  close:body=>req(route+'/close',body,ops),
  sale:(requestId=randomUUID(),items=[{id:'fresa',quantity:1}],cash=20000)=>req('/api/operators/sales',{requestId,items,cash},ops),
  async paidStripe(){
   const order=await req('/api/checkout',{requestId:randomUUID(),items:[{id:'fresa',quantity:1}],mode:'pickup',name:'Cliente de prueba'});
   assert.equal(order.status,200);
   const event={type:'checkout.session.completed',livemode:false,data:{object:{...session,payment_status:'paid',status:'complete',payment_intent:'pi_fixture_stripe'}}};
   const time=Math.floor(Date.now()/1000);
   const signature=createHmac('sha256',secret).update(time+'.'+JSON.stringify(event)).digest('hex');
   const res=await req('/webhooks/stripe',event,{'stripe-signature':'t='+time+',v1='+signature});
   assert.equal(res.status,200);
   const status=await (await req('/api/status/'+(await order.json()).folio)).json();
   assert.equal(status.payment,'paid');
  }
 };
}
const json=async response=>{assert.equal(response.status,200);return response.json();};
const request=(openingCents=0)=>({requestId:randomUUID(),openingCents});

test('corte protegido; solo moneda en centavos enteros, nota válida y misma procedencia',async t=>{
 const f=await fixture(t);
 assert.equal((await f.req(route)).status,401);
 const argv=request(500);
 assert.equal((await f.req(route+'/open',argv)).status,401);
 assert.equal((await f.req(route+'/open',argv,{...f.ops,origin:'https://other.example'})).status,403);
 for(const openingCents of [null,-1,0.25,'0',1_000_000_001]) assert.equal((await f.open(request(openingCents))).status,400);
 assert.equal((await f.open(null)).status,400);
 const started=(await json(await f.open(argv))).active;
 assert.equal(started.openingCents,500);
 assert.equal((await f.close({shiftId:started.id,requestId:randomUUID(),countedCents:500,note:'A'.repeat(161)})).status,400);
 assert.equal((await f.close({requestId:randomUUID(),shiftId:started.id,countedCents:0,expectedCents:null})).status,400);
 assert.equal((await json(await f.get())).active.id,started.id);
});

test('corte cuenta venta neta una vez y excluye efectivo previo, Stripe confirmado e Instagram',async t=>{
 const f=await fixture(t);
 const prior=randomUUID();
 await json(await f.sale(prior));
 const opening=request(15000),started=(await json(await f.open(opening))).active;
 const saleId=randomUUID(),sale=await json(await f.sale(saleId));
 assert.equal(sale.total,9500);assert.equal(sale.details.cash,20000);assert.equal(sale.details.change,10500);
 const retry=await json(await f.sale(saleId));
 assert.equal(sale.folio,retry.folio);
 await json(await f.sale(prior));
 await f.paidStripe();
 const ig=randomUUID();
 f.db.zTransaction(()=>{
  f.db.put({request_id:ig,folio:randomUUID(),fingerprint:'fixture',source:'instagram',payment:'cash',created:new Date().toISOString(),fulfillment:'pickup',total_minor:35000,details:{}});
  assert.equal(f.db.cashRegister.capture(ig),0);
 });
 assert.deepEqual((await json(await f.get())).active,{...started,salesCents:9500,expectedCents:24500});
 const stale={requestId:randomUUID(),shiftId:started.id,countedCents:24000,expectedCents:15000};
 const drift=await f.close(stale);assert.equal(drift.status,409);assert.equal((await drift.json()).code,'cash_changed');
 const close={...stale,expectedCents:24500,note:'   Conteo   manual   '};
 const closed=await json(await f.close(close));
 assert.equal(closed.active,null);assert.equal(closed.history[0].expectedCents,24500);
 assert.equal(closed.history[0].countedCents,24000);assert.equal(closed.history[0].differenceCents,-500);
 assert.equal(closed.history[0].note,'Conteo manual');assert.equal(closed.history.length,1);
 assert.deepEqual((await json(await f.close(close))).history,closed.history);
 assert.equal((await f.close({...close,countedCents:24001})).status,409);
 await json(await f.sale(saleId));
 assert.deepEqual((await json(await f.get())).history,closed.history);
});

test('una apertura activa, solicitudes repetidas no reabren, cortes consecutivos no comparten ventas',async t=>{
 const f=await fixture(t);
 const requestA=request(2000),requestB=request(1000);
 const other=await Promise.all([f.open(requestA),f.open(requestB)]);
 assert.deepEqual(other.map(x=>x.status).sort(),[200,409]);
 const active=(await json(await f.get())).active;
 const openA=active.id===requestA.requestId?requestA:requestB,openB=active.id===requestA.requestId?requestB:requestA;
 assert.equal((await json(await f.open(openA))).active.id,active.id);
 assert.equal((await f.open({...openA,openingCents:openA.openingCents+1})).status,409);
 const saleA=randomUUID();
 await json(await f.sale(saleA));
 const closeA={requestId:randomUUID(),shiftId:openA.requestId,countedCents:openA.openingCents+9501};
 await json(await f.close(closeA));
 const shiftB=(await json(await f.open(openB))).active;
 assert.equal(shiftB.openedAt,active.openedAt);
 await json(await f.sale(saleA));
 assert.equal((await json(await f.open(openA))).active.id,shiftB.id);
 assert.equal((await json(await f.close(closeA))).active.id,shiftB.id);
 assert.equal((await f.open(request(10))).status,409);
 await json(await f.sale());
 const closeB={requestId:randomUUID(),shiftId:shiftB.id,countedCents:shiftB.openingCents+9500};
 const history=(await json(await f.close(closeB))).history;
 assert.deepEqual(history.map(x=>[x.id,x.salesCents,x.differenceCents]),[[shiftB.id,9500,0],[active.id,9500,1]]);
 assert.equal((await f.open({requestId:closeB.requestId,openingCents:0})).status,409);
});

test('corte activo conserva fecha Sonora al cruzar medianoche y cierre histórico persiste',async t=>{
 const temp=mkdtempSync(join(tmpdir(),'gw-cash-test-')),path=join(temp,'store.sqlite');
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const f=await fixture(t,{path,initial:'2026-12-08T06:59:59Z'});
 const body=request(100);
 assert.equal((await json(await f.open(body))).date,'2026-12-07');
 f.setClock('2026-12-08T07:00:00Z');
 await json(await f.sale());
 const check=await json(await f.get());
 assert.equal(check.date,'2026-12-08');assert.equal(check.timezone,'America/Hermosillo');
 assert.equal(check.active.date,'2026-12-07');
 const close={requestId:randomUUID(),shiftId:body.requestId,countedCents:9600};
 const expected=(await json(await f.close(close))).history[0];
 const reopened=openStore(path);
 try{
  const latest=reopened.cashRegister.dto(Date.parse('2026-12-08T07:02:00Z'));
  assert.deepEqual(latest.history,[expected]);
  assert.deepEqual(reopened.zTransaction(()=>reopened.cashRegister.close(close,Date.parse('2026-12-08T07:03:00Z'))).history,[expected]);
 }finally{reopened.close();}
});

test('historial pagina sin omitir cortes cerrados en el mismo segundo',()=>{
 const db=openStore(':memory:');
 try{
  const ids=[],instant=Date.parse('2026-12-07T12:00:00Z');
  for(let i=0;i<52;i++){
   const body=request(i);ids.unshift(body.requestId);
   db.zTransaction(()=>db.cashRegister.open(body,instant));
   db.zTransaction(()=>db.cashRegister.close({requestId:randomUUID(),shiftId:body.requestId,countedCents:i},instant));
  }
  const first=db.cashRegister.dto(instant);
  assert.equal(first.history.length,50);assert.equal(first.nextCursor,ids[49]);
  const more=db.cashRegister.dto(instant,first.nextCursor);
  assert.deepEqual(more.history.map(x=>x.id),ids.slice(50));
  assert.equal(more.nextCursor,null);
  assert.throws(()=>db.cashRegister.dto(instant,randomUUID()),{status:400});
 }finally{db.close();}
});

test('respaldo SQLite con WAL activo recupera corte, venta, precio y receta en una copia aislada',async t=>{
 const temp=mkdtempSync(join(tmpdir(),'gw-restore-test-'));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const path=join(temp,'source.sqlite'),copy=join(temp,'restore.sqlite');
 const f=await fixture(t,{path});
 const ops=(p,body)=>f.req('/api/operators'+p,body,f.ops);
 await json(await ops('/menu/fresa',{revision:0,cents:10000,paused:false}));
 await json(await ops('/inventory/ingredients',{id:'masa',name:'Masa',unit:'g'}));
 await json(await ops('/inventory/movements',{requestId:randomUUID(),ingredientId:'masa',quantity:120,kind:'receipt'}));
 await json(await ops('/inventory/recipes/fresa',{ingredients:[{ingredientId:'masa',quantity:40}]}));
 const started=(await json(await f.open(request(20000)))).active;
 const saleID=randomUUID(),sale=await json(await f.sale(saleID));
 const snapshot=(await json(await f.get())).active;
 const contents=await json(await ops('/inventory'));
 assert.equal(snapshot.expectedCents,30000);
 assert.equal(contents.ingredients[0].quantity,80);

 const source=new DatabaseSync(path,{readOnly:true});
 try{await backup(source,copy);}finally{source.close();}
 await json(await f.sale());

 const restored=await fixture(t,{path:copy});
 assert.deepEqual((await json(await restored.get())).active,snapshot);
 assert.deepEqual(await json(await restored.req('/api/operators/inventory',undefined,restored.ops)),contents);
 const restoredMenu=(await json(await restored.req('/api/catalog'))).catalog;
 assert.equal(restoredMenu.find(p=>p.id==='fresa').cents,10000);
 assert.equal((await json(await restored.sale(saleID))).folio,sale.folio);
 assert.deepEqual((await json(await restored.get())).active,snapshot);
 const closed=await json(await restored.close({requestId:randomUUID(),shiftId:started.id,countedCents:30000}));
 assert.equal(closed.history[0].differenceCents,0);
 assert.equal((await json(await f.get())).active.expectedCents,40000);
});
