import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

const origin='https://garden.example',operatorKey='garden-qa-operator-fixture',secret='whsec_fixture_live';
const testSecret='whsec_fixture_test',account='acct_fixture_garden',liveKey='rk_live_fixture_not_real',printToken='a'.repeat(64);
async function fixture(t,opts={}){
 const db=openStore(':memory:'),calls=[],sessions=new Map(),refunds=[];
 const app=makeServer({db,operatorKey,site:origin,liveStripe:true,liveAccountId:account,liveStripeKey:liveKey,liveWebhookSecret:secret,
  stripeKey:'sk_test_fixture_not_real',webhookSecret:testSecret,printToken,...opts.config,
  fetcher:async(url,init)=>{
   const p=new URL(url);
   assert.equal(p.origin,'https://api.stripe.com');assert.equal(init.headers.Authorization,'Bearer '+liveKey);
   calls.push({p,init});
   if(p.pathname==='/v1/account')return Response.json({object:'account',id:opts.actualAccount??account,charges_enabled:opts.chargesEnabled??true});
   if(p.pathname==='/v1/checkout/sessions'&&init.method==='POST'){
    assert.equal(init.body.get('payment_method_types[0]'),'card');
    const id='cs_live_'+calls.length,request_id=init.body.get('metadata[request_id]');
    const metadata={request_id,gw_stripe_mode:init.body.get('metadata[gw_stripe_mode]')};
    assert.equal(metadata.gw_stripe_mode,'live');assert.equal(init.headers['Idempotency-Key'],request_id);
    const order=db.get(request_id);
    const s={id,object:'checkout.session',status:'open',payment_status:'unpaid',livemode:true,currency:'mxn',amount_total:order.total_minor,
     payment_intent:'pi_live_fixture_'+calls.length,metadata,url:'https://checkout.stripe.com/pay/'+id};
    sessions.set(id,s);return Response.json(s);
   }
   if(p.pathname.startsWith('/v1/checkout/sessions/'))return Response.json(sessions.get(p.pathname.split('/').at(-1)));
   if(p.pathname==='/v1/refunds'&&init.method==='POST'){
    const r={id:'re_fixture_'+calls.length,object:'refund',payment_intent:init.body.get('payment_intent'),amount:Number(init.body.get('amount')),
     currency:'mxn',status:'succeeded',metadata:{gw_refund_request:init.body.get('metadata[gw_refund_request]')}};
    refunds.push(r);return Response.json(r);
   }
   if(p.pathname==='/v1/refunds')return Response.json({data:refunds,has_more:false});
   throw Error('unexpected simulated provider call');
  }});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));t.after(async()=>{await new Promise(resolve=>app.close(resolve));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const get=(path,headers={})=>fetch(base+path,{headers});
 const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key:operatorKey},{origin});assert.equal(login.status,200);
 const ops={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
 const webhook=(object,input={})=>{
  const {eventSecret=secret,...override}=input;
  const created=Math.floor(Date.now()/1000),event={created,livemode:true,type:'checkout.session.completed',data:{object},...override};
  const signature=createHmac('sha256',eventSecret).update(created+'.'+JSON.stringify(event)).digest('hex');
  return post('/webhooks/stripe',event,{'stripe-signature':'t='+created+',v1='+signature});
 };
 const claim=async()=>{const r=await post('/api/print/claim',{},{authorization:'Bearer '+printToken});assert.equal(r.status,200);return (await r.json()).job;};
 const order=(stripe_mode='test',stripe_private=false,testDetails={})=>db.put({request_id:randomUUID(),folio:randomUUID(),fingerprint:'old '+randomUUID(),source:'web',
  payment:'unpaid',created:new Date().toISOString(),fulfillment:'pickup',total_minor:9500,details:{lines:[{id:'fresa',name:'Fresa',unit:9500,quantity:1}],...testDetails},
  stripe_mode,stripe_private});
 return {db,calls,sessions,ops,get,post,webhook,claim,order};
}
const checkout=(overrides={})=>({requestId:randomUUID(),name:'Cliente ficticio',items:[{id:'fresa',quantity:1}],expectedUnits:{fresa:9500},mode:'pickup',expectedStripeMode:'live',...overrides});
test('Stripe público: sesión sin Caja, validación firmada, stock y comanda real con deduplicación',async t=>{
 const f=await fixture(t),p=checkout();
 f.db.inventory.setupIngredient({id:'masa',name:'Masa',unit:'g'});
 f.db.inventory.movement({requestId:randomUUID(),ingredientId:'masa',kind:'receipt',quantity:250,note:''});
 f.db.inventory.setRecipe('fresa',{ingredients:[{ingredientId:'masa',quantity:20}]});
 assert.deepEqual((await (await f.get('/api/catalog')).json()).stripeMode,'live');
 assert.equal((await f.post('/api/checkout',{...p,expectedStripeMode:undefined})).status,409);
 const opened=await f.post('/api/checkout',p);assert.equal(opened.status,200);
 const order=await opened.json(),sid=f.db.get(p.requestId).stripe_session,s=f.sessions.get(sid);
 assert.equal(order.privateStripeTrial,undefined);assert.equal(order.stripeMode,'live');assert.equal(order.total,9500);
 assert.equal((await f.post('/api/checkout',p)).status,200);
 assert.equal(await f.claim(),null);
 const paid={...s,status:'complete',payment_status:'paid'};
 for(const [object,options,state] of [[paid,{eventSecret:testSecret},400],[paid,{account:'acct_other'},400],
  [{...paid,amount_total:9501},{},200],[{...paid,currency:'usd'},{},200],[{...paid,metadata:{request_id:p.requestId}},{},200],
  [{...paid,livemode:false},{livemode:false},200]]){
  assert.equal((await f.webhook(object,options)).status,state);
  assert.equal(f.db.get(p.requestId).payment,'unpaid');assert.equal(await f.claim(),null);
 }
 assert.equal((await f.webhook(paid,{account})).status,200);
 assert.equal((await f.webhook(paid)).status,200);
 const status=await (await f.get('/api/status/'+order.folio)).json();
 assert.equal(status.checkoutStatus,'paid');assert.equal(status.fulfillmentStatus,'received');assert.equal(status.details,undefined);
 assert.equal(f.db.inventory.dto().ingredients.find(v=>v.id==='masa').quantity,230);
 const jobs=(await Promise.all([f.claim(),f.claim()])).filter(Boolean);assert.equal(jobs.length,1);
 assert.match(jobs[0].lines.join(' '),/PAGO CONFIRMADO.*Stripe: \$95\.00/);
 assert.doesNotMatch(jobs[0].lines.join(' '),/SIMULADA|NO PREPARAR/);
 assert.equal((await f.post('/api/operators/orders/'+order.folio+'/fulfillment',{status:'preparing'},f.ops)).status,200);
 const refundPath='/api/operators/orders/'+order.folio+'/refunds',requestId=randomUUID();
 assert.equal((await f.post(refundPath,{requestId},f.ops)).status,200);
 assert.equal((await f.post(refundPath,{requestId},f.ops)).status,200);
 assert.equal(f.calls.filter(x=>x.p.pathname==='/v1/account').length,1);
 assert.equal(f.calls.filter(x=>x.p.pathname==='/v1/refunds'&&x.init.method==='POST').length,1);
});

test('Stripe público: clave ausente, cuenta ausente/deshabilitada o de otro dueño no crea sesión',async t=>{
 for(const cfg of [{config:{liveStripeKey:''}},{config:{liveAccountId:''}},{actualAccount:'acct_wrong'},{chargesEnabled:false}]){
  const f=await fixture(t,cfg);
  assert.equal((await f.post('/api/checkout',checkout())).status,503);
  assert.equal(f.db.list().length,0);
  assert.ok(f.calls.every(v=>v.p.pathname==='/v1/account'));
 }
});

test('Stripe público: históricos sandbox y prueba privada no imprimen, cambian ni reembolsan en producción',async t=>{
 const f=await fixture(t);
 for(const [mode,priv] of [['test',false],['live',true]]){
  const order=f.order(mode,priv),sid='cs_'+mode+'_old_'+Number(priv);
  f.db.checkout(order.request_id,sid);f.db.pay(order.request_id,sid,9500);f.db.print.enqueue(order.request_id,Date.now());
  assert.equal((await f.post('/api/operators/orders/'+order.folio+'/print-manual',{},f.ops)).status,409);
  assert.equal((await f.post('/api/operators/orders/'+order.folio+'/fulfillment',{status:'preparing'},f.ops)).status,409);
  assert.equal((await f.post('/api/operators/orders/'+order.folio+'/refunds',{requestId:randomUUID()},f.ops)).status,409);
  assert.equal((await f.get('/api/status/'+order.folio)).status,priv?401:200);
 }
 assert.equal(await f.claim(),null);
});
