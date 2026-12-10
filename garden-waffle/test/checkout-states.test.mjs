import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {quote} from '../domain.mjs';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

const secret='whsec_fixture';
const bodyFor=()=>({requestId:randomUUID(),mode:'pickup',items:[{id:'fresa',quantity:1}],name:'Cliente ficticio'});
const json=(x,status=200)=>new Response(JSON.stringify(x),{status});
async function fixture(t){
 const db=openStore(':memory:'),sessions=new Map(),call=[];
 const app=makeServer({db,site:'https://garden.example',stripeKey:'sk_test_fixture',webhookSecret:secret,fetcher:async(url,req)=>{
  const method=req.method??'GET';
  call.push({url,method,key:req.headers['Idempotency-Key']});
  if(method==='GET')return json(sessions.get(url.split('/').at(-1)));
  assert.equal(req.body.get('payment_method_types[0]'),null);
  const id='cs_test_'+req.headers['Idempotency-Key'].replaceAll('-','');
  if(sessions.has(id))return json(sessions.get(id));
  const s={object:'checkout.session',id,livemode:false,amount_total:9500,currency:'mxn',payment_status:'unpaid',status:'open',url:'https://checkout.stripe.com/pay/'+id,metadata:{request_id:req.headers['Idempotency-Key']}};
  sessions.set(s.id,s);return json(s);
 }});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const url='http://127.0.0.1:'+app.address().port;
 const post=(path,body,headers={})=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const send=(type,s,livemode=false)=>{
  const ev={livemode,type,data:{object:s}};
  const time=Math.floor(Date.now()/1000);
  const sign=createHmac('sha256',secret).update(time+'.'+JSON.stringify(ev)).digest('hex');
  return post('/webhooks/stripe',ev,{'stripe-signature':'t='+time+',v1='+sign});
 };
 async function start(order=bodyFor()){
  const resp=await post('/api/checkout',order);assert.equal(resp.status,200);
  const data=await resp.json(),s=sessions.get(db.get(order.requestId).stripe_session);
  return {data,s,order};
 }
 const status=folio=>fetch(url+'/api/status/'+folio).then(r=>r.json());
 return {post,send,start,status,sessions,call,db};
}

test('la vuelta sin pagar conserva el pedido abierto y reusa la sesión sin crear otra',async t=>{
 const f=await fixture(t),a=await f.start();
 assert.equal((await f.status(a.data.folio)).checkoutStatus,'open');
 const reused=await f.post('/api/checkout',a.order);assert.equal(reused.status,200);
 assert.equal((await reused.json()).url,a.data.url);
 assert.equal(f.call.filter(x=>x.method==='POST').length,1);
 assert.equal(f.call.filter(x=>x.method==='GET').length,1);
});

test('vencimiento firmado detiene el intento anterior y permite iniciar uno nuevo',async t=>{
 const f=await fixture(t),a=await f.start();
 const ex={...a.s,status:'expired'};
 assert.equal((await f.send('checkout.session.expired',{...ex,amount_total:1})).status,200);
 assert.equal((await f.status(a.data.folio)).checkoutStatus,'open');
 assert.equal((await f.send('checkout.session.expired',ex)).status,200);
 const b=await f.status(a.data.folio);assert.equal(b.checkoutStatus,'expired');assert.equal(b.payment,'unpaid');
 const retry=await f.post('/api/checkout',a.order);assert.equal(retry.status,409);assert.equal((await retry.json()).code,'checkout_expired');
 assert.equal(f.call.length,1);
 const fresh=await f.start({...a.order,requestId:randomUUID()});
 assert.notEqual(fresh.data.folio,a.data.folio);
});

test('el GET autenticado a Stripe descubre un vencimiento aun sin webhook',async t=>{
 const f=await fixture(t),a=await f.start();
 f.sessions.set(a.s.id,{...a.s,status:'expired',url:null});
 const retry=await f.post('/api/checkout',a.order);assert.equal(retry.status,409);assert.equal((await retry.json()).code,'checkout_expired');
 assert.equal((await f.status(a.data.folio)).checkoutStatus,'expired');
 assert.equal(f.call.filter(x=>x.method==='POST').length,1);
});

test('el pago diferido no se marca pagado hasta éxito y sus fallos no reabren el intento',async t=>{
 const f=await fixture(t),a=await f.start();
 const unpaid={...a.s,status:'complete',payment_status:'unpaid'};
 await f.send('checkout.session.completed',unpaid);
 assert.equal((await f.status(a.data.folio)).checkoutStatus,'processing');
 assert.equal((await (await f.post('/api/checkout',a.order)).json()).code,'checkout_processing');
 await f.send('checkout.session.async_payment_failed',unpaid);
 await f.send('checkout.session.completed',unpaid);
 assert.equal((await f.status(a.data.folio)).checkoutStatus,'failed');
 const ref=await f.post('/api/checkout',a.order);assert.equal(ref.status,409);assert.equal((await ref.json()).code,'checkout_failed');
 const b=await f.start(),paid={...b.s,status:'complete',payment_status:'paid',payment_intent:'pi_fixture'};
 await f.send('checkout.session.completed',{...paid,id:'cs_test_wrong'});
 await f.send('checkout.session.async_payment_succeeded',paid,true);
 assert.equal((await f.status(b.data.folio)).payment,'unpaid');
 await f.send('checkout.session.async_payment_succeeded',paid);
 await f.send('checkout.session.async_payment_failed',{...paid,payment_status:'unpaid'});
 const good=await f.status(b.data.folio);
 assert.equal(good.payment,'paid');assert.equal(good.checkoutStatus,'paid');assert.equal(good.refundStatus,'none');assert.equal(good.refundedCents,0);assert.equal(good.refunds,undefined);
 assert.equal(f.db.getPaymentIntent(b.order.requestId),'pi_fixture');
 assert.equal((await (await f.post('/api/checkout',b.order)).json()).code,'checkout_paid');
});

test('estima vencimiento de la ventana de idempotencia sin generar un segundo cobro',async t=>{
 const f=await fixture(t),a=bodyFor();
 const q={...quote(a.items,a.mode),name:a.name,address:'',cash:null,change:null};
 const fp=createHash('sha256').update(JSON.stringify(['web',a.mode,q])).digest('hex');
 f.db.put({request_id:a.requestId,fingerprint:fp,folio:randomUUID(),created:new Date(Date.now()-24*3600*1000).toISOString(),source:'web',payment:'unpaid',fulfillment:a.mode,total_minor:9500,details:q});
 const r=await f.post('/api/checkout',a);
 assert.equal(r.status,409);assert.equal((await r.json()).code,'checkout_retry_window_closed');
 assert.equal(f.call.length,0);
});
