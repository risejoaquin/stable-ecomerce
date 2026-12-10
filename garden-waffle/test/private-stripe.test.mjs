import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

const origin='https://trial.garden.example',operatorKey='private-trial-fixture-operator-only';
const liveKey='rk_live_fixture_not_usable',liveSecret='whsec_fixture_live',testSecret='whsec_fixture_test';
const response=body=>new Response(JSON.stringify(body));
async function fixture(t,{privateStripeTrial=true,trialOrigin=origin,trialMaxCents=15000,key=liveKey}={}){
 const db=openStore(':memory:'),calls=[],refunds=[],sessions=new Map();
 const app=makeServer({db,operatorKey,site:origin,privateStripeTrial,trialOrigin,trialMaxCents,
  liveStripeKey:key,liveWebhookSecret:liveSecret,stripeKey:'sk_test_fixture_not_usable',webhookSecret:testSecret,
  printToken:'a'.repeat(64),webCash:true,fetcher:async(url,init)=>{
   const u=new URL(url);
   assert.equal(u.hostname,'api.stripe.com');
   assert.equal(init.headers.Authorization,'Bearer '+(privateStripeTrial?liveKey:'sk_test_fixture_not_usable'));
   calls.push({u,init});
   if(u.pathname==='/v1/checkout/sessions'&&init.method==='POST'){
    const request=init.body.get('metadata[request_id]');
    const order=db.get(request);
    assert.equal(init.headers['Idempotency-Key'],request);
    if(privateStripeTrial){
     assert.equal(init.body.get('payment_method_types[0]'),'card');
     assert.equal(init.body.get('metadata[gw_stripe_mode]'),'live');
    }
    assert.equal(init.body.get('line_items[0][price_data][unit_amount]'),String(order.total_minor));
    const sid='cs_'+(privateStripeTrial?'live':'test')+'_fixture'+calls.length;
    const session={id:sid,url:'https://checkout.stripe.com/pay/'+sid,livemode:privateStripeTrial,payment_status:'unpaid',status:'open',
     currency:'mxn',amount_total:order.total_minor,payment_intent:'pi_fixture'+calls.length,
     metadata:{request_id:request,gw_stripe_mode:privateStripeTrial?'live':undefined}};
    sessions.set(sid,session);return response(session);
   }
   if(u.pathname.startsWith('/v1/checkout/sessions/'))return response(sessions.get(u.pathname.split('/').at(-1)));
   if(u.pathname==='/v1/refunds'&&init.method==='POST'){
    const refund={id:'re_fixture'+calls.length,object:'refund',payment_intent:init.body.get('payment_intent'),amount:Number(init.body.get('amount')),
     currency:'mxn',status:'succeeded',metadata:{gw_refund_request:init.body.get('metadata[gw_refund_request]')}};
    refunds.push(refund);return response(refund);
   }
   if(u.pathname==='/v1/refunds')return response({data:refunds,has_more:false});
   throw Error('unexpected test request');
  }});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));t.after(async()=>{await new Promise(resolve=>app.close(resolve));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const get=(path,headers={})=>fetch(base+path,{headers});
 const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key:operatorKey},{origin});assert.equal(login.status,200);
 const ops={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
 const webhook=(object,{mode=true,secret=liveSecret,type='checkout.session.completed'}={})=>{
  const created=Math.floor(Date.now()/1000);
  const event={created,livemode:mode,type,data:{object}};
  const mac=createHmac('sha256',secret).update(created+'.'+JSON.stringify(event)).digest('hex');
  return post('/webhooks/stripe',event,{'stripe-signature':'t='+created+',v1='+mac});
 };
 const legacy=()=>{
  const o=db.put({request_id:randomUUID(),folio:randomUUID(),fingerprint:'historic-test',source:'web',payment:'unpaid',created:new Date().toISOString(),fulfillment:'pickup',total_minor:9500,details:{lines:[{id:'fresa',name:'Fresa',unit:9500,quantity:1}]}});
  const sid='cs_test_historic';db.checkout(o.request_id,sid);db.pay(o.request_id,sid,9500);db.bindPaymentIntent(o.request_id,'pi_test_historic');
  db.print.enqueue(o.request_id,Date.now());return db.get(o.request_id);
 };
 return {db,ops,get,post,webhook,sessions,calls,legacy};
}
const payload=(extras={})=>({requestId:randomUUID(),name:'Persona de prueba',items:[{id:'fresa',quantity:1}],expectedUnits:{fresa:9500},mode:'pickup',expectedStripeMode:'live',...extras});
test('Stripe privado: visitantes y origen ajeno no generan sesiones, disponibilidad privada y límite',async t=>{
 const f=await fixture(t),p=payload();
 assert.equal((await (await f.get('/api/catalog')).json()).stripe,false);
 assert.equal((await (await f.get('/api/catalog',f.ops)).json()).stripe,true);
 assert.equal((await f.post('/api/checkout',p)).status,401);
 assert.equal((await f.post('/api/checkout',p,{...f.ops,origin:'https://wrong.example'})).status,403);
 assert.equal((await f.post('/api/checkout',{...p,expectedStripeMode:undefined},f.ops)).status,409);
 assert.equal((await f.post('/api/checkout',{...p,expectedUnits:undefined},f.ops)).status,400);
 assert.equal((await f.post('/api/checkout',{...p,items:[{id:'fresa',quantity:2}]},f.ops)).status,409);
 assert.equal((await f.post('/api/checkout',{...p,paymentMethod:'cash'},f.ops)).status,409);
 assert.equal(f.calls.length,0);assert.equal(f.db.list().length,0);
});

test('Stripe privado: webhook aislado, recibo privado, reembolso verificable y ninguna comanda',async t=>{
 const f=await fixture(t),legacy=f.legacy(),p=payload();
 const created=await f.post('/api/checkout',p,f.ops);assert.equal(created.status,200);
 const order=await created.json(),sid=f.db.get(p.requestId).stripe_session,s=f.sessions.get(sid);
 assert.equal(order.stripeMode,'live');assert.match(sid,/^cs_live_/);
 assert.equal((await f.get('/api/status/'+order.folio)).status,401);
 assert.equal((await f.post('/api/checkout',p,f.ops)).status,200);
 assert.equal(f.calls.filter(x=>x.init.method==='POST').length,1);
 const paid={...s,payment_status:'paid',status:'complete'};
 assert.equal((await f.webhook(paid,{secret:testSecret})).status,400);
 assert.equal((await f.webhook({...paid,livemode:false},{mode:false})).status,200);
 assert.equal((await f.webhook({...paid,amount_total:1})).status,200);
 assert.equal(f.db.get(p.requestId).payment,'unpaid');
 assert.equal((await f.webhook(paid)).status,200);
 assert.equal((await f.webhook(paid)).status,200);
 const tracking=await (await f.get('/api/status/'+order.folio,f.ops)).json();
 assert.equal(tracking.checkoutStatus,'paid');assert.equal(tracking.fulfillmentStatus,'awaiting_payment');
 assert.equal(tracking.details,undefined);
 assert.equal(f.db.inventory.state(p.requestId),'untracked');assert.equal(f.db.print.state(p.requestId,Date.now()),null);
 assert.equal((await f.post('/api/operators/orders/'+order.folio+'/print-manual',{},f.ops)).status,409);
 assert.equal((await f.post('/api/operators/orders/'+order.folio+'/fulfillment',{status:'preparing'},f.ops)).status,409);
 assert.equal((await f.post('/api/operators/orders/'+legacy.folio+'/print-manual',{},f.ops)).status,409);
 assert.equal((await f.post('/api/operators/orders/'+legacy.folio+'/refunds',{requestId:randomUUID()},f.ops)).status,409);
 const requestId=randomUUID(),path='/api/operators/orders/'+order.folio+'/refunds';
 const fx=await f.post(path,{requestId},f.ops);assert.equal(fx.status,200);
 assert.equal((await fx.json()).order.refundStatus,'full');
 assert.equal((await f.post(path,{requestId},f.ops)).status,200);
 assert.equal(f.calls.filter(x=>x.init.method==='POST'&&x.u.pathname==='/v1/refunds').length,1);
});

test('Stripe privado: configuración inválida no usa test y sin opt-in jamás solicita sesión live',async t=>{
 const wrong=await fixture(t,{trialOrigin:'https://public.garden.example'});
 assert.equal((await wrong.post('/api/checkout',payload(),wrong.ops)).status,503);
 assert.equal(wrong.calls.length,0);
 const miskey=await fixture(t,{key:'sk_test_misconfigured'});
 assert.equal((await miskey.post('/api/checkout',payload(),miskey.ops)).status,503);
 assert.equal(miskey.calls.length,0);
 const normal=await fixture(t,{privateStripeTrial:false});
 assert.equal((await normal.post('/api/checkout',payload())).status,409);
 const sandbox=await normal.post('/api/checkout',payload({expectedStripeMode:undefined}));
 assert.equal(sandbox.status,200);
 assert.equal((await sandbox.json()).stripeMode,'test');
 assert.equal(normal.calls.filter(x=>x.init.method==='POST').length,1);
});
