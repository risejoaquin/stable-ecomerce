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
 const printing=(folio,headers=ops)=>fetch(base+'/api/operators/printing'+(folio?'?folio='+folio:''),{headers});
 return {db,claim,finish,manual,orders,checkout,pay,post,auth,ops,printing,advance:ms=>now+=ms};
}
test('cola apagada por defecto y separada de sesión operador',async t=>{
 const h=await harness(t,false);
 const o=await h.checkout();
 await h.pay(o);
 assert.equal(h.db.print.state(o.id,100),null);
 assert.deepEqual(await (await h.printing()).json(),{connection:'disabled',state:null});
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
test('cola vieja y pedidos web que ya avanzaron no se envían automáticamente',async t=>{
 const h=await harness(t);
 const o=await h.checkout();await h.pay(o);
 h.db.fulfillmentStage(o.id,'preparing',new Date().toISOString());
 assert.equal(await h.claim(),null);
 const p=await h.checkout();await h.pay(p);
 h.advance(31*60_000);assert.equal(await h.claim(),null);
});
test('mostrador: una venta de $400 con $500 imprime un solo ticket fiscalmente no válido',async t=>{
 const h=await harness(t);
 const sale={requestId:randomUUID(),items:[{id:'fresa',quantity:2},{id:'pollo_picante',quantity:2}],cash:50000};
 assert.equal((await h.printing(null,{})).status,401);
 assert.deepEqual(await (await h.printing()).json(),{connection:'offline',state:null});
 const r=await h.post('/api/operators/sales',sale,h.ops);
 assert.equal(r.status,200);const o=await r.json();
 assert.equal(o.total,40000);assert.equal(o.details.change,10000);
 assert.equal(o.printStatus,'queued');assert.equal(o.printerConnection,'offline');
 assert.equal((await (await h.post('/api/operators/sales',sale,h.ops)).json()).folio,o.folio);
 const [j,k]=await Promise.all([h.claim(),h.claim()]);
 assert.equal([j,k].filter(Boolean).length,1);
 const job=j??k;
 assert.equal(job.folio,o.folio);
 assert.ok(job.lines.includes('TICKET DE MOSTRADOR'));
 assert.ok(job.lines.includes('SIN VALIDEZ FISCAL'));
 assert.ok(job.lines.includes('Total: $400.00'));
 assert.ok(job.lines.includes('Efectivo: $500.00'));
 assert.ok(job.lines.includes('Cambio: $100.00'));
 assert.ok(job.lines.includes('2 x Chicken Waffle Spicy Honey'));
 assert.deepEqual(await (await h.printing(o.folio)).json(),{connection:'connected',state:'sending'});
 assert.equal((await h.manual(o)).status,409);
 assert.equal((await h.finish(job,'spooled')).status,200);
 assert.deepEqual(await (await h.printing(o.folio)).json(),{connection:'connected',state:'spooled'});
 h.advance(21000);
 assert.deepEqual(await (await h.printing(o.folio)).json(),{connection:'offline',state:'spooled'});
 assert.equal(await h.claim(),null);
});
test('respaldo manual de mostrador retira el ticket pendiente aun con un conector desconectado',async t=>{
 const h=await harness(t);
 const sale={requestId:randomUUID(),items:[{id:'fresa',quantity:1}],cash:10000};
 const o=await (await h.post('/api/operators/sales',sale,h.ops)).json();
 assert.equal((await (await h.manual(o)).json()).printStatus,'queued');
 assert.equal(await h.claim(),null);
 assert.deepEqual(await (await h.printing(o.folio)).json(),{connection:'connected',state:'manual'});
});
test('un pedido Stripe todavía impago no tiene respaldo manual ni comanda automática',async t=>{
 const h=await harness(t),o=await h.checkout();
 assert.equal(await h.claim(),null);
 const res=await h.manual(o);
 assert.equal(res.status,409);
 assert.equal((await res.json()).code,'print_unpaid');
 await h.pay(o);
 assert.equal((await h.manual(o)).status,200);
 assert.equal(await h.claim(),null);
});

test('operador distingue offline, cola Windows averiada, pendiente, recuperación y revisión después de vencer',async t=>{
 const h=await harness(t);
 const monitor=async(headers=h.ops)=>await h.printing(' ',headers); // monitor itself must require session.
 const read=async()=>{
  const r=await h.printing();
  assert.equal(r.status,200);
  // Build a monitor URL from the already authorized path without exposing job details.
  return fetch(r.url+'?monitor=1',{headers:h.ops}).then(x=>x.json());
 };
 assert.equal((await monitor({})).status,401);
 assert.deepEqual(await read(),{connection:'offline',state:null,pending:0,review:0});
 assert.equal((await h.post('/api/print/heartbeat',{status:'queue_unavailable'},h.ops)).status,401);
 assert.equal((await h.post('/api/print/heartbeat',{status:'ready'},h.auth)).status,400);
 const o=await h.checkout();await h.pay(o);
 assert.deepEqual(await read(),{connection:'offline',state:null,pending:1,review:0});
 assert.equal((await h.post('/api/print/heartbeat',{status:'queue_unavailable'},h.auth)).status,200);
 assert.deepEqual(await read(),{connection:'queue_unavailable',state:null,pending:1,review:0});
 const first=await h.claim();assert.equal(first.folio,o.folio);
 assert.deepEqual(await read(),{connection:'connected',state:null,pending:1,review:0});
 h.advance(120001);
 assert.deepEqual(await read(),{connection:'offline',state:null,pending:0,review:1});
 assert.equal(await h.claim(),null);
 assert.deepEqual(await read(),{connection:'connected',state:null,pending:0,review:1});
 assert.equal((await h.manual(o)).status,200);
 assert.deepEqual(await read(),{connection:'connected',state:null,pending:0,review:0});
});

test('el interruptor informa solo los canales configurados sin anunciar WhatsApp',async t=>{
 const db=openStore(':memory:');
 const app=makeServer({db,site:origin,operatorKey:'qa-key-only-for-this-fixture',instagramOrderQA:true,
  zernio:{accountId:'ig_test',allowedConversation:'conv_test',apiKey:'fixture',secret:'a'.repeat(24)}});
 await new Promise(ok=>app.listen(0,'127.0.0.1',ok));
 t.after(async()=>{await new Promise(ok=>app.close(ok));db.close();});
 const url='http://127.0.0.1:'+app.address().port;
 const login=await fetch(url+'/api/operators/login',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({key:'qa-key-only-for-this-fixture'})});
 assert.equal(login.status,200);
 const headers={origin,cookie:login.headers.get('set-cookie').split(';')[0],'Content-Type':'application/json'};
 assert.deepEqual(await (await fetch(url+'/api/operators/shop',{headers})).json(),{ordersOpen:true,channels:['web','instagram']});
 assert.deepEqual(await (await fetch(url+'/api/operators/shop',{method:'POST',headers,body:'{"ordersOpen":false}'})).json(),{ordersOpen:false,channels:['web','instagram']});
 assert.equal(db.ordersOpen(),false);
});

test('acceso Windows es una descarga de Caja y solo abre una tarea fija',async t=>{
 const h=await harness(t);
 const base=new URL((await h.printing()).url).origin;
 const route=base+'/api/operators/printing/instalar-reconexion';
 assert.equal((await fetch(route)).status,401);
 const response=await fetch(route,{headers:h.ops});
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-disposition'),/attachment; filename="instalar-reconexion.ps1"/);
 assert.equal(response.headers.get('cache-control'),'no-store');
 const script=await response.text();
 assert.match(script,/scheduler|Schedule.Service/i);
 assert.match(script,/GetTask\("Garden Waffles - Comandera"\)/);
 assert.match(script,/If task.State <> 4 Then\s+task.Run Empty/);
 assert.doesNotMatch(script,/Read-Host|WScript.Arguments|Invoke-Expression|Bearer/);
});
