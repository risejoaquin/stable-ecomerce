import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';

const token='a'.repeat(64),origin='https://garden.example',secret='whsec_fixture_print';
async function harness(t,enabled=true){
 const db=openStore(':memory:');
 let now=100;
 const app=makeServer({db,site:origin,operatorKey:'fixture-operator-key-very-long',stripeKey:'sk_test_fixture',webhookSecret:secret,
  printToken:enabled?token:'',printNow:()=>now,
  fetcher:async(_,req)=>{
   const id=req.body.get('metadata[request_id]');
   return Response.json({id:'cs_test_'+id.replaceAll('-',''),url:'https://checkout.stripe.com/pay/fixture',currency:'mxn',amount_total:13500,
    payment_status:'unpaid',status:'open',livemode:false,metadata:{request_id:id}});
  }});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key:'fixture-operator-key-very-long'},{origin});
 assert.equal(login.status,200);
 const ops={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
 const auth={authorization:'Bearer '+token};
 const claim=async()=>{const res=await post('/api/print/claim',{},auth);assert.equal(res.status,200);return (await res.json()).job;};
 const finish=(job,result,lease=job.lease)=>post('/api/print/finish',{folio:job.folio,lease,result},auth);
 const manual=(o,headers=ops)=>post('/api/operators/orders/'+o.folio+'/print-manual',{},headers);
 const orders=()=>fetch(base+'/api/operators/orders',{headers:ops}).then(r=>r.json()).then(x=>x.orders);
 async function checkout(){
  const id=randomUUID();
  const r=await post('/api/checkout',{requestId:id,items:[{id:'fresa',quantity:1}],mode:'delivery',name:'Privado',address:'Calle Privada'});
  assert.equal(r.status,200);return {id,...await r.json()};
 }
 async function pay(o){
  const event={livemode:false,type:'checkout.session.completed',data:{object:{id:'cs_test_'+o.id.replaceAll('-',''),amount_total:13500,
   currency:'mxn',payment_status:'paid',metadata:{request_id:o.id}}}};
  const time=Math.floor(Date.now()/1000);
  const value=createHmac('sha256',secret).update(time+'.'+JSON.stringify(event)).digest('hex');
  assert.equal((await post('/webhooks/stripe',event,{'stripe-signature':`t=${time},v1=${value}`})).status,200);
 }
 return {db,claim,finish,manual,orders,checkout,pay,post,auth,ops,advance:ms=>now+=ms};
}
test('cola apagada por defecto y separada de sesión operador',async t=>{
 const h=await harness(t,false);
 const o=await h.checkout();
 await h.pay(o);
 assert.equal(h.db.print.state(o.id,100),null);
 assert.equal((await h.post('/api/print/claim',{},h.auth)).status,503);
});
test('pago firmado genera una comanda privada, solo una vez aun con dos conectores',async t=>{
 const h=await harness(t);
 const o=await h.checkout();
 assert.equal(await h.claim(),null);
 assert.equal((await h.post('/api/print/claim',{},h.ops)).status,401);
 assert.equal((await h.manual(o,{})).status,401);
 await h.pay(o);await h.pay(o);
 const results=await Promise.all([h.claim(),h.claim()]);
 const jobs=results.filter(Boolean);
 assert.equal(jobs.length,1);
 assert.deepEqual(Object.keys(jobs[0]).sort(),['folio','lease','lines']);
 assert.equal(jobs[0].folio,o.folio);
 assert.match(jobs[0].lines.join(' '),/ENTREGA A DOMICILIO.*1 x Fresa/);
 assert.doesNotMatch(jobs[0].lines.join(' '),/Privad/);
 assert.equal((await h.manual(o)).status,409);
 assert.equal((await h.finish(jobs[0],'spooled',randomUUID())).status,409);
 assert.equal((await h.finish(jobs[0],'spooled')).status,200);
 assert.equal((await h.finish(jobs[0],'spooled')).status,200);
 assert.equal((await h.orders()).find(x=>x.folio===o.folio).printStatus,'spooled');
 assert.equal(await h.claim(),null);
});
test('si vence el envío no se reimprime; manual reserva el folio antes del diálogo',async t=>{
 const h=await harness(t);
 const o=await h.checkout();await h.pay(o);
 const job=await h.claim();
 h.advance(121_000);
 assert.equal(await h.claim(),null);
 assert.equal((await h.orders()).find(x=>x.folio===o.folio).printStatus,'review');
 assert.equal((await (await h.manual(o)).json()).printStatus,'review');
 assert.equal((await h.finish(job,'spooled')).status,409);
 const p=await h.checkout();await h.pay(p);
 assert.equal((await (await h.manual(p)).json()).printStatus,'queued');
 assert.equal(await h.claim(),null);
});
test('cola vieja, pedidos que ya avanzaron y ventas de caja no se envían automáticamente',async t=>{
 const h=await harness(t);
 const o=await h.checkout();await h.pay(o);
 h.db.fulfillmentStage(o.id,'preparing',new Date().toISOString());
 assert.equal(await h.claim(),null);
 const p=await h.checkout();await h.pay(p);
 h.advance(31*60_000);assert.equal(await h.claim(),null);
 const sale=await h.post('/api/operators/sales',{requestId:randomUUID(),items:[{id:'fresa',quantity:1}],cash:20000},h.ops);
 assert.equal(sale.status,200);assert.equal((await sale.json()).printStatus,null);
 assert.equal(await h.claim(),null);
});
