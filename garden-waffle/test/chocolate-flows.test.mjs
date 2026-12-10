import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';

const id='chocolate_recoger',origin='https://garden.example',opsKey='fixture-caja-not-a-real-secret';
const token='a'.repeat(64),secret='whsec_fixture_not_real';
async function fixture(t){
 const db=openStore(':memory:',{pickupChocolateCents:1200}),calls=[];
 let session;
 const app=makeServer({db,site:origin,operatorKey:opsKey,stripeKey:'sk_test_fixture',webhookSecret:secret,printToken:token,fetcher:async(url,opts)=>{
  calls.push(opts.method??'GET');
  assert.match(url,/^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions/);
  if(opts.method==='POST'){
   const form=opts.body;
   assert.equal(form.get('line_items[0][price_data][product_data][name]'),'Chocolate');
   assert.equal(form.get('line_items[0][price_data][unit_amount]'),'1200');
   assert.equal(form.get('line_items[0][price_data][currency]'),'mxn');
   assert.equal(form.get('line_items[1][quantity]'),null);
   const request_id=form.get('metadata[request_id]');
   session={id:'cs_test_'+request_id.replaceAll('-',''),payment_intent:'pi_fixture_chocolate',
    status:'open',currency:'mxn',payment_status:'unpaid',livemode:false,amount_total:1200,
    metadata:{request_id},url:'https://checkout.stripe.com/pay/fixture'};
  }
  return Response.json(session);
 }});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port,auth={authorization:'Bearer '+token};
 const get=(path,headers={})=>fetch(base+path,{headers});
 const post=(path,body,h={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key:opsKey},{origin});
 assert.equal(login.status,200);const ops={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
 const claim=async()=>{const r=await post('/api/print/claim',{},auth);assert.equal(r.status,200);return (await r.json()).job;};
 const finish=(job)=>post('/api/print/finish',{folio:job.folio,lease:job.lease,result:'spooled'},auth);
 const settled=async(overrides={},eventSecret=secret)=>{
  const created=Math.floor(Date.now()/1000);
  const event={livemode:false,type:'checkout.session.completed',data:{object:{...session,status:'complete',payment_status:'paid',...overrides}}};
  const sig=createHmac('sha256',eventSecret).update(created+'.'+JSON.stringify(event)).digest('hex');
  return post('/webhooks/stripe',event,{'stripe-signature':'t='+created+',v1='+sig});
 };
 return {db,get,post,ops,claim,finish,settled,calls};
}
const lines=[{id,quantity:1}],expectedUnits={[id]:1200};

test('Chocolate en Caja: $12 en efectivo, folio estable y solo un ticket',async t=>{
 const f=await fixture(t),requestId=randomUUID(),sale={requestId,items:lines,expectedUnits,cash:2000};
 assert.equal((await f.post('/api/operators/sales',sale)).status,401);
 assert.equal((await f.post('/api/operators/sales',{...sale,cash:1000},f.ops)).status,400);
 const saved=await f.post('/api/operators/sales',sale,f.ops);assert.equal(saved.status,200);
 const order=await saved.json();
 assert.equal(order.source,'pos');assert.equal(order.payment,'cash');assert.equal(order.total,1200);
 assert.equal(order.fulfillment,'pickup');assert.equal(order.details.change,800);assert.equal(order.printStatus,'queued');
 assert.equal((await (await f.post('/api/operators/sales',sale,f.ops)).json()).folio,order.folio);
 const stored=f.db.folio(order.folio);assert.equal(stored?.request_id,requestId);assert.deepEqual(stored.details.lines,[{id,name:'Chocolate',unit:1200,quantity:1}]);
 const checks=(await Promise.all([f.claim(),f.claim()])).filter(Boolean);
 assert.equal(checks.length,1);const job=checks[0];assert.equal(job.folio,order.folio);
 for(const line of ['TICKET DE MOSTRADOR','1 x Chocolate','Total: $12.00','Efectivo: $20.00','Cambio: $8.00'])assert.ok(job.lines.includes(line));
 assert.equal((await f.finish(job)).status,200);assert.equal((await f.finish(job)).status,200);assert.equal(await f.claim(),null);
 const orders=await (await f.get('/api/operators/orders',f.ops)).json();
 assert.equal(orders.orders.find(x=>x.folio===order.folio)?.printStatus,'spooled');
 assert.equal(f.calls.length,0);
});

test('Chocolate web: rechaza domicilio, Stripe simulado mantiene $12 y un único ticket al pagar',async t=>{
 const f=await fixture(t),requestId=randomUUID(),body={requestId,items:lines,expectedUnits,mode:'pickup',name:'Cliente ficticio'};
 const delivery=await f.post('/api/checkout',{...body,mode:'delivery',address:'Calle de prueba'});
 assert.equal(delivery.status,400);assert.match((await delivery.json()).error,/solo está disponible para recoger/);
 assert.equal(f.db.list().length,0);assert.equal(f.calls.length,0);
 const checkout=await f.post('/api/checkout',body);assert.equal(checkout.status,200);
 const order=await checkout.json();assert.equal(order.total,1200);assert.equal(order.checkoutStatus,'open');assert.equal(order.fulfillment,'pickup');
 assert.equal((await (await f.post('/api/checkout',body)).json()).folio,order.folio);
 assert.equal(await f.claim(),null);
 assert.equal((await f.settled({},'bad_key')).status,400);
 assert.equal((await f.settled({amount_total:1201})).status,200);
 const path='/api/status/'+order.folio;assert.equal((await (await f.get(path)).json()).payment,'unpaid');
 assert.equal(await f.claim(),null);
 assert.equal((await f.settled()).status,200);assert.equal((await f.settled()).status,200);
 const status=await (await f.get(path)).json();assert.equal(status.total,1200);assert.equal(status.checkoutStatus,'paid');assert.equal(status.fulfillmentStatus,'received');assert.equal(status.details,undefined);
 const jobs=(await Promise.all([f.claim(),f.claim()])).filter(Boolean);
 assert.equal(jobs.length,1);
 assert.ok(jobs[0].lines.includes('RECOGER'));assert.ok(jobs[0].lines.includes('1 x Chocolate'));
 assert.ok(jobs[0].lines.includes('COMANDA SIMULADA'));assert.ok(jobs[0].lines.includes('NO PREPARAR'));
 assert.equal((await f.finish(jobs[0])).status,200);assert.equal(await f.claim(),null);
 assert.deepEqual(f.calls,['POST','GET']);
});
