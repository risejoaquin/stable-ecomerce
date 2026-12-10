import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

const code='platano-chocolate-una-compra',site='https://garden.example',account='acct_promo_fixture',secret='whsec_promo_fixture';
const printToken='e'.repeat(64),sku='platano_chocolate',extra='chocolate_recoger';
async function fixture(t,{loseReply=false,cents=2000}={}){
 const db=openStore(':memory:',{pickupChocolateCents:1200,curatedRecipes:true});
 const sessions=new Map();
 const checkoutCreates=[];
 const server=makeServer({db,site,liveStripe:true,liveAccountId:account,liveStripeKey:'rk_live_promo_fixture',liveWebhookSecret:secret,printToken,
  platanoPromoCents:cents,fetcher:async(url,init)=>{
  const path=new URL(url).pathname;
  if(path==='/v1/account')return Response.json({object:'account',id:account,charges_enabled:true});
  if(path==='/v1/checkout/sessions'&&init.method==='POST'){
   const b=init.body,request_id=b.get('metadata[request_id]'),id='cs_live_promo_'+request_id.replaceAll('-','');
   assert.equal(init.headers['Idempotency-Key'],request_id);
   const total=Number(b.get('line_items[0][price_data][unit_amount]'));
   assert.equal(b.get('line_items[0][price_data][currency]'),'mxn');
   assert.equal(b.get('line_items[0][quantity]'),'1');assert.equal(b.has('line_items[1][quantity]'),false);
   if(total===2000){
    assert.match(b.get('line_items[0][price_data][product_data][name]'),/Plátano con chocolate \+ Chocolate/);
    const expiry=Number(b.get('expires_at')),now=Math.floor(Date.now()/1000);assert.ok(expiry>=now+1800&&expiry<=now+2100);
    assert.equal(b.get('adaptive_pricing[enabled]'),'false');
   }
   const s={id,object:'checkout.session',metadata:{request_id,gw_stripe_mode:'live'},currency:'mxn',amount_total:total,payment_status:'unpaid',
    status:'open',livemode:true,url:'https://checkout.stripe.com/pay/'+id,payment_intent:'pi_'+id};
   if(!sessions.has(id)){checkoutCreates.push(id);sessions.set(id,s);if(loseReply&&total===2000)throw Error('simulated lost reply');}
   return Response.json(sessions.get(id));
  }
  const id=path.split('/').at(-1);assert.ok(sessions.has(id));return Response.json(sessions.get(id));
 }});
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 t.after(async()=>{await new Promise(ok=>server.close(ok));db.close();});
 const base='http://127.0.0.1:'+server.address().port;
 const post=(path,body,h={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...h},body:JSON.stringify(body)});
 const catalog=async()=>await (await fetch(base+'/api/catalog')).json();
 const promo=(id,fields={})=>post('/api/checkout/promo',{name:'Persona de prueba',requestId:id,code,expectedCents:2000,expectedStripeMode:'live',...fields});
 const session=(id)=>sessions.get('cs_live_promo_'+id.replaceAll('-',''));
 const event=async(id,type,state={})=>{
   const ts=Math.floor(Date.now()/1000);
   const body={type,livemode:true,account,data:{object:{...session(id),...state}}};
   const sig=createHmac('sha256',secret).update(ts+'.'+JSON.stringify(body)).digest('hex');
   return post('/webhooks/stripe',body,{'Stripe-Signature':'t='+ts+',v1='+sig});
 };
 const claim=async()=>await (await post('/api/print/claim',{},{Authorization:'Bearer '+printToken})).json();
 return {db,post,catalog,promo,event,claim,checkoutCreates};
}

test('promo pública: dos compradores simultáneos, precio fijo, caducidad, compra siguiente y cierre definitivo',async t=>{
 const f=await fixture(t);
 const initial=await f.catalog();
 assert.deepEqual(initial.publicPromo,{code,cents:2000,state:'available'});
 assert.equal(initial.catalog.find(x=>x.id===sku).cents,9900);
 assert.equal(initial.catalog.find(x=>x.id===extra).cents,1200);
 const first=randomUUID(),second=randomUUID();
 assert.equal((await f.promo(first,{expectedCents:1999})).status,409);
 for(const fields of [{mode:'delivery'},{quantity:2},{items:[{id:sku,quantity:1}]},{paymentMethod:'cash'}])
  assert.equal((await f.promo(first,fields)).status,400);
 const responses=await Promise.all([f.promo(first),f.promo(second)]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 let [winner,loser]=responses[0].ok?[first,second]:[second,first];
 assert.equal(f.checkoutCreates.length,1);assert.equal(f.db.list().length,1);
 const original=await responses.find(r=>r.ok).json();
 assert.equal(original.total,2000);assert.equal(original.fulfillment,'pickup');
 assert.equal((await f.catalog()).publicPromo.state,'reserved');
 const retry=await f.promo(winner);assert.equal(retry.status,200);assert.equal((await retry.json()).url,original.url);
 assert.equal((await f.claim()).job,null);
 assert.equal((await f.event(winner,'checkout.session.expired',{status:'expired'})).status,200);
 assert.equal((await f.catalog()).publicPromo.state,'available');
 assert.equal((await f.promo(winner)).status,409);
 assert.equal((await f.promo(loser)).status,200);
 // A replay of the previous expiry must not clear the next customer's slot.
 await f.event(winner,'checkout.session.expired',{status:'expired'});
 assert.equal((await f.catalog()).publicPromo.state,'reserved');
 // A signed event with a different amount can't consume the promotion.
 await f.event(loser,'checkout.session.completed',{status:'complete',payment_status:'paid',amount_total:1999});
 assert.equal((await f.catalog()).publicPromo.state,'reserved');
 const paid={status:'complete',payment_status:'paid'};
 assert.equal((await f.event(loser,'checkout.session.completed',paid)).status,200);
 assert.equal((await f.event(loser,'checkout.session.completed',paid)).status,200);
 assert.equal((await f.catalog()).publicPromo,undefined);
 assert.equal((await f.promo(randomUUID())).status,409);
 assert.equal(f.db.get(loser).total_minor,2000);
 assert.deepEqual(f.db.get(loser).details.lines.map(l=>[l.id,l.quantity,l.toppings.map(t=>t.id)]),[[sku,1,[extra]]]);
 const {job}=await f.claim();assert.ok(job.lines.includes('  + Chocolate'));
 assert.ok(job.lines.includes('Stripe: $20.00'));assert.equal((await f.claim()).job,null);
 const regular=await f.post('/api/checkout',{requestId:randomUUID(),mode:'pickup',name:'Precio regular',items:[{id:sku,quantity:1,toppings:[extra]}],
  expectedUnits:{[sku]:9900,[extra]:1200},expectedStripeMode:'live'});
 assert.equal(regular.status,200);assert.equal((await regular.json()).total,11100);
});
test('evento firmado recupera sesión tras perder respuesta; no se vende si otra compra está pendiente',async t=>{
 const f=await fixture(t,{loseReply:true}),id=randomUUID();
 assert.equal((await f.promo(id)).status,502);
 assert.equal(f.db.get(id).stripe_session,null);
 assert.equal((await f.promo(randomUUID())).status,409);
 assert.equal((await f.event(id,'checkout.session.completed',{status:'complete',payment_status:'paid'})).status,200);
 assert.equal(f.db.get(id).payment,'paid');
 assert.equal((await f.catalog()).publicPromo,undefined);
});
test('la promoción no está disponible sin habilitarla o con el producto agotado',async t=>{
 const off=await fixture(t,{cents:0});
 assert.equal((await off.catalog()).publicPromo,undefined);
 assert.equal((await off.promo(randomUUID())).status,404);
 const f=await fixture(t);
 f.db.saveMenu(extra,{revision:0,paused:true,cents:1200});
 assert.equal((await f.catalog()).publicPromo,undefined);
 assert.equal((await f.promo(randomUUID())).status,409);
 assert.equal(f.db.list().length,0);
});
