import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

const key='operator-test-key-fixture',secret='whsec_testfixture';
const now=()=>Math.floor(Date.now()/1000);
const stubId=(prefix)=>prefix+randomUUID().replaceAll('-','');
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});

async function fixture(t,{stripeKey='sk_test_fixture'}={}){
 const db=openStore(':memory:'),provider=new Map(),requests=new Map(),calls=[];
 let timeoutOnce=false;
 const statuses=[];
 const webhook=event=>{
  const time=now();
  const sig=createHmac('sha256',secret).update(time+'.'+JSON.stringify(event)).digest('hex');
  return post('/webhooks/stripe',event,{'stripe-signature':'t='+time+',v1='+sig});
 };
 const fetcher=async(input,init)=>{
  const u=new URL(input);
  const method=init.method??'GET';
  calls.push({method,url:u.href,key:init.headers['Idempotency-Key']});
  assert.equal(u.hostname,'api.stripe.com');
  assert.equal(init.headers.Authorization,'Bearer sk_test_fixture');
  if(u.pathname.startsWith('/v1/checkout/sessions/')){
   const session=u.pathname.split('/').at(-1);
   const row=db.folio([...db.list()].find(x=>x.stripe_session===session)?.folio??'none');
   return json({id:session,livemode:false,payment_status:'paid',amount_total:row.total_minor,currency:'mxn',payment_intent:row.details.pi,metadata:{request_id:row.request_id}});
  }
  if(u.pathname==='/v1/refunds'&&method==='GET'){
   const pi=u.searchParams.get('payment_intent');
   return json({object:'list',has_more:false,data:[...provider.values()].filter(r=>r.payment_intent===pi)});
  }
  if(u.pathname==='/v1/refunds'&&method==='POST'){
   const id=init.headers['Idempotency-Key'];
   assert.match(id,/^gw-refund-/);
   if(requests.has(id))return json(provider.get(requests.get(id)));
   const args=init.body;
   const r={id:stubId('re_'),object:'refund',payment_intent:args.get('payment_intent'),amount:Number(args.get('amount')),currency:'mxn',status:statuses.shift()??'succeeded',created:now(),metadata:{gw_refund_request:args.get('metadata[gw_refund_request]')}};
   provider.set(r.id,r);requests.set(id,r.id);
   if(timeoutOnce){timeoutOnce=false;throw new Error('timeout con solicitud aplicada');}
   return json(r);
  }
  throw new Error('unexpected Stripe request');
 };
 const app=makeServer({db,operatorKey:key,stripeKey,webhookSecret:secret,site:'https://garden.example',fetcher});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>app.close(resolve));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const post=(p,b,h={})=>fetch(base+p,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(b)});
 const origin='https://garden.example',login=await post('/api/operators/login',{key},{origin});
 assert.equal(login.status,200);const ops={cookie:login.headers.get('set-cookie').split(';')[0],origin};
 function order({source='web',payment='paid',total=9500,legacy=false}={}){
  const pi=stubId('pi_'),session=stubId('cs_test_');
  const o=db.put({request_id:randomUUID(),folio:randomUUID(),fingerprint:'test',source,payment,created:new Date().toISOString(),fulfillment:'pickup',total_minor:total,details:{pi}});
  if(source==='web'){db.checkout(o.request_id,session);if(!legacy)db.bindPaymentIntent(o.request_id,pi);}
  return {...o,pi};
 }
 return {db,base,post,ops,order,calls,provider,webhook,makeTimeout:()=>{timeoutOnce=true;},nextStatus:s=>statuses.push(s)};
}
const route=o=>'/api/operators/orders/'+o.folio+'/refunds';
const refund=(f,o,requestId=randomUUID(),amount)=>f.post(route(o),{requestId,...(amount===undefined?{}:{amountCents:amount})},f.ops);
const refundPosts=f=>f.calls.filter(x=>x.method==='POST');

test('Stripe: reembolso parcial + remanente total, sin duplicar ni exceder el pago',async t=>{
 const f=await fixture(t),o=f.order({legacy:true}),id=randomUUID();
 const a=await refund(f,o,id,2500);assert.equal(a.status,200);
 const r=await a.json();assert.equal(r.order.refundStatus,'partial');assert.equal(r.order.refundableCents,7000);assert.equal(r.refund.status,'succeeded');
 assert.equal((await (await refund(f,o,id,2500)).json()).refund.providerId,r.refund.providerId);
 assert.equal((await refund(f,o,id,2400)).status,409);
 assert.equal((await refund(f,o,undefined,7001)).status,409);
 assert.equal((await refund(f,o,undefined,0)).status,400);
 assert.equal((await refund(f,o,undefined,null)).status,400);
 const full=await (await refund(f,o)).json();
 assert.equal(full.order.refundStatus,'full');assert.equal(full.order.refundedCents,9500);assert.equal(full.refund.amountCents,7000);
 assert.equal((await refund(f,o)).status,409);assert.equal(refundPosts(f).length,2);
 assert.ok(f.calls.some(x=>x.url.includes('/checkout/sessions/cs_test_')));
 const pub=await (await fetch(f.base+'/api/status/'+o.folio)).json();
 assert.equal(pub.refunds,undefined);
});

test('Stripe: se rechazan accesos no autorizados, pedidos sin pago, caja, Instagram y clave live',async t=>{
 const f=await fixture(t),o=f.order();
 const body={requestId:randomUUID()};
 assert.equal((await f.post(route(o),body)).status,401);
 assert.equal((await f.post(route(o),body,{...f.ops,'sec-fetch-site':'cross-site'})).status,403);
 assert.equal((await refund(f,f.order({payment:'unpaid'}))).status,409);
 assert.equal((await refund(f,f.order({source:'pos',payment:'cash'}))).status,409);
 assert.equal((await refund(f,f.order({source:'instagram'}))).status,409);
 assert.equal(f.calls.length,0);
 const live=await fixture(t,{stripeKey:'sk_live_should_never_use'});
 assert.equal((await refund(live,live.order())).status,503);assert.equal(live.calls.length,0);
});

test('Stripe: un fallo incierto se concilia al reintentar el mismo ID y no duplica',async t=>{
 const f=await fixture(t),o=f.order(),id=randomUUID();
 f.makeTimeout();
 assert.equal((await refund(f,o,id,2300)).status,502);
 assert.equal(f.db.refundById(id).status,'submitting');
 const second=await refund(f,o,id,2300);
 assert.equal(second.status,200);
 const result=await second.json();
 assert.equal(result.refund.status,'succeeded');assert.equal(result.order.refundedCents,2300);assert.equal(refundPosts(f).length,1);
});

test('Stripe: conciliación de reembolso externo y webhook firmado; ignora eventos live y atrasados',async t=>{
 const f=await fixture(t),o=f.order(),id=randomUUID();
 f.nextStatus('pending');
 const pending=await (await refund(f,o,id,2500)).json();
 assert.equal(pending.order.refundStatus,'pending');assert.equal(pending.order.refundableCents,7000);
 const r=f.provider.get(pending.refund.providerId);
 const ev={livemode:false,type:'refund.updated',created:now()-2,data:{object:{...r,status:'succeeded'}}};
 assert.equal((await f.post('/webhooks/stripe',ev)).status,400);
 assert.equal((await f.webhook({...ev,livemode:true})).status,200);
 assert.equal(f.db.refundById(id).status,'pending');
 assert.equal((await f.webhook(ev)).status,200);assert.equal(f.db.refundById(id).status,'succeeded');
 assert.equal((await f.webhook({...ev,data:{object:r}})).status,200);assert.equal(f.db.refundById(id).status,'succeeded');
 const outside={...r,id:stubId('re_'),amount:1000,status:'succeeded',metadata:{}};
 f.provider.set(outside.id,outside);
 f.provider.set(r.id,{...r,status:'succeeded'});
 const sync=await f.post(route(o)+'/sync',{},f.ops);assert.equal(sync.status,200);
 assert.equal((await sync.json()).order.refundedCents,3500);
 assert.equal((await f.webhook({livemode:false,type:'refund.failed',created:now()+1,data:{object:{...outside,status:'failed'}}})).status,200);
 const orders=await (await fetch(f.base+'/api/operators/orders',{headers:f.ops})).json();
 assert.equal(orders.orders[0].refundedCents,2500);assert.equal(orders.orders[0].refundableCents,7000);
});
