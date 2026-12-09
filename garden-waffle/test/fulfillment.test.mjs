import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../store.mjs';
import {quote} from '../domain.mjs';
import {makeServer} from '../server.mjs';

const key='testing-fulfillment-operator-key',secret='whsec_test_fulfillment',origin='https://garden.example';
const orderInput=(mode='pickup',id='fresa')=>({requestId:randomUUID(),mode,items:[{id,quantity:1}],name:'Cliente ficticio',address:mode==='delivery'?'Calle privada ficticia 400':''});
const fulfillmentPath=o=>'/api/operators/orders/'+o.folio+'/fulfillment';
const signed=body=>{const t=Math.floor(Date.now()/1000);return {'stripe-signature':'t='+t+',v1='+createHmac('sha256',secret).update(t+'.'+JSON.stringify(body)).digest('hex')};};
async function setup(t){
 const temp=mkdtempSync(join(tmpdir(),'gw-fulfillment-')),path=join(temp,'orders.sqlite'),db=openStore(path),sessions=new Map();
 const app=makeServer({db,operatorKey:key,stripeKey:'sk_test_fulfillment',webhookSecret:secret,site:origin,pickupAddress:'Lugar  42,  Empalme',fetcher:async(raw,req)=>{
  if((req.method??'GET')==='GET')return Response.json(sessions.get(raw.split('/').at(-1)));
  const id=req.body.get('metadata[request_id]');
  const total=Number(req.body.get('line_items[0][price_data][unit_amount]'))+(Number(req.body.get('line_items[1][price_data][unit_amount]'))||0);
  const sid='cs_test_'+id.replaceAll('-','');
  const s={id:sid,livemode:false,amount_total:total,currency:'mxn',payment_status:'unpaid',status:'open',metadata:{request_id:id},url:'https://checkout.stripe.com/pay/'+sid};
  sessions.set(sid,s);return Response.json(s);
 }});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>app.close(resolve));db.close();rmSync(temp,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+app.address().port;
 const post=(p,b,h={})=>fetch(base+p,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(b)});
 const auth=await post('/api/operators/login',{key},{origin});
 assert.equal(auth.status,200);
 const cookie=auth.headers.get('set-cookie').split(';')[0];
 const op={origin,cookie,'sec-fetch-site':'same-origin'};
 const status=folio=>fetch(base+'/api/status/'+folio).then(r=>r.json());
 async function start(body=orderInput()){
  const response=await post('/api/checkout',body);assert.equal(response.status,200);
  return response.json();
 }
 async function pay(order){
  const original=db.folio(order.folio),s=sessions.get(original.stripe_session);
  const body={livemode:false,type:'checkout.session.completed',data:{object:{...s,payment_status:'paid',payment_intent:'pi_'+original.request_id.replaceAll('-','')}}};
  const r=await post('/webhooks/stripe',body,signed(body));assert.equal(r.status,200);
 }
 const step=(o,status,headers=op)=>post(fulfillmentPath(o),{status},headers);
 return {db,path,base,post,op,status,start,pay,step};
}

test('recogida web: solo tras confirmación Stripe, recorre pasos válidos y no expone datos operativos al cliente',async t=>{
 const f=await setup(t),o=await f.start();
 assert.equal(o.fulfillmentStatus,'awaiting_payment');assert.equal(o.fulfillment,'pickup');
 assert.equal((await f.step(o,'preparing',{origin})).status,401);
 assert.equal((await (await f.step(o,'preparing')).json()).code,'fulfillment_unpaid');
 await f.pay(o);
 assert.equal((await f.status(o.folio)).fulfillmentStatus,'received');
 assert.equal((await f.step(o,'ready_pickup')).status,409);
 const ready=await f.step(o,'preparing');
 assert.equal(ready.status,200);
 const a=(await ready.json()).order;
 assert.equal(a.fulfillmentStatus,'preparing');assert.match(a.fulfillmentUpdatedAt,/Z$/);
 assert.equal((await (await f.step(o,'preparing')).json()).order.fulfillmentUpdatedAt,a.fulfillmentUpdatedAt);
 assert.equal((await f.step(o,'out_for_delivery')).status,409);
 assert.equal((await (await f.step(o,'ready_pickup')).json()).order.fulfillmentStatus,'ready_pickup');
 const done=(await (await f.step(o,'completed')).json()).order;
 assert.equal(done.fulfillmentStatus,'completed');assert.equal(done.payment,'paid');
 assert.equal((await f.step(o,'preparing')).status,409);
 const customer=await f.status(o.folio);
 assert.equal(customer.fulfillmentStatus,'completed');assert.equal(customer.fulfillmentUpdatedAt,undefined);
 assert.equal(customer.details,undefined);assert.equal(customer.refunds,undefined);
 const reloaded=openStore(f.path);
 try{assert.equal(reloaded.folio(o.folio).fulfillment_stage,'completed');}finally{reloaded.close();}
});

test('envío web $40: sigue una ruta distinta sin divulgar dirección privada',async t=>{
 const f=await setup(t),o=await f.start(orderInput('delivery','pollo_picante'));
 assert.equal(o.total,14500);assert.equal(o.fulfillment,'delivery');
 await f.pay(o);
 await f.step(o,'preparing');
 assert.equal((await f.step(o,'ready_pickup')).status,409);
 const outbound=await (await f.step(o,'out_for_delivery')).json();
 assert.equal(outbound.order.fulfillmentStatus,'out_for_delivery');
 assert.equal(outbound.order.details.address,'Calle privada ficticia 400');
 const customer=await f.status(o.folio);
 assert.equal(customer.fulfillmentStatus,'out_for_delivery');assert.equal(customer.details,undefined);
 assert.equal(JSON.stringify(customer).includes('privada'),false);
 assert.equal((await (await f.step(o,'completed')).json()).order.fulfillmentStatus,'completed');
});

test('el CRM distingue caja en efectivo, Instagram sin cobro y un pedido Stripe con reembolso total',async t=>{
 const f=await setup(t);
 const a=await f.post('/api/operators/sales',{items:[{id:'pollo_picante',quantity:1}],cash:11000,requestId:randomUUID()},f.op);
 assert.equal(a.status,200);
 const cash=await a.json();assert.equal(cash.payment,'cash');assert.equal(cash.details.change,500);assert.equal(cash.fulfillmentStatus,'received');
 const mockIG=f.db.put({request_id:randomUUID(),folio:randomUUID(),fingerprint:'ig',source:'instagram',payment:'unpaid',created:new Date().toISOString(),fulfillment:'delivery',total_minor:13500,details:{name:'Prueba IG'}});
 assert.equal((await (await f.step(mockIG,'preparing')).json()).code,'fulfillment_unpaid');
 assert.equal((await f.status(mockIG.folio)).fulfillmentStatus,'awaiting_payment');
 const o=await f.start();await f.pay(o);
 const saved=f.db.folio(o.folio);
 f.db.refundAdd({id:randomUUID(),order_id:saved.request_id,requested_minor:null,amount_minor:9500,status:'pending',provider_id:'re_fake',created:new Date().toISOString(),event_time:0});
 assert.equal((await (await f.step(o,'preparing')).json()).code,'fulfillment_refund_hold');
 const firstRefund=f.db.refundByProvider('re_fake');
 f.db.refundSave(firstRefund.id,'re_fake','succeeded',1);
 assert.equal((await (await f.step(o,'preparing')).json()).code,'fulfillment_refund_hold');
 assert.equal((await f.status(o.folio)).refundStatus,'full');
});

test('catálogo ficticio, dirección configurable, y registros de Chocolate conservados sin venderlo de nuevo',async t=>{
 const f=await setup(t),catalog=await (await fetch(f.base+'/api/catalog')).json();
 assert.equal(catalog.demo,true);assert.equal(catalog.pickupAddress,'Lugar 42, Empalme');
 assert.deepEqual(catalog.catalog.map(p=>[p.id,p.title,p.cents]),[['fresa','Fresa y crema',9500],['pollo_picante','Chicken Waffle Spicy Honey',10500],['pollo_bbq','Pollo BBQ',10500],['jamon_queso','Jamón y queso',8900],['platano_chocolate','Plátano con chocolate',9900],['azucar_canela','Azúcar y canela',7900]]);
 const old=orderInput('pickup','chocolate'), rejected=await f.post('/api/checkout',old);
 assert.equal(rejected.status,400);
 const q=quote(old.items,old.mode,{includeLegacy:true});
 const details={...q,name:old.name,address:'',cash:null,change:null},fingerprint=createHash('sha256').update(JSON.stringify(['web',old.mode,details])).digest('hex');
 f.db.put({request_id:old.requestId,folio:randomUUID(),fingerprint,source:'web',payment:'unpaid',created:new Date().toISOString(),fulfillment:old.mode,total_minor:q.total,details});
 assert.equal((await f.post('/api/checkout',old)).status,200);
 assert.equal(f.db.get(old.requestId).details.lines[0].name,'Chocolate');
 assert.equal((await f.post('/api/checkout',{...old,name:'Un nombre nuevo'})).status,409);
});
