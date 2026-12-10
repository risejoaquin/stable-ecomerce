import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {quote} from '../domain.mjs';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';
const key='testing-operator-key-long',secret='whsec_testfixture',sid='cs_test_123';
const fixture=()=>({requestId:randomUUID(),items:[{id:'fresa',quantity:2}],mode:'delivery',name:'Persona de prueba',address:'Calle ficticia 1'});
let app,db,url,calls,ops;
before(async()=>{
 db=openStore(':memory:');calls=[];
 app=makeServer({db,operatorKey:key,stripeKey:'sk_test_example',webhookSecret:secret,site:'https://garden.example',fetcher:async(u,req)=>{calls.push(req);return new Response(JSON.stringify({id:sid,url:'https://checkout.stripe.com/pay/cs_test_123',currency:'mxn',amount_total:23000,payment_status:'unpaid',status:'open',livemode:false,metadata:{request_id:req.body.get('metadata[request_id]')}}),{status:200});}});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));url='http://127.0.0.1:'+app.address().port;
 const origin='https://garden.example',login=await post('/api/operators/login',{key},{origin});
 assert.equal(login.status,200);ops={cookie:login.headers.get('set-cookie').split(';')[0],origin};
});
after(async()=>{await new Promise(done=>app.close(done));db.close();});
const post=(path,body,headers={})=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
test('el monto de entrega es exactamente MXN $40; recogida no paga envío',()=>{
 assert.equal(quote(fixture().items,'pickup').total,19000);assert.equal(quote(fixture().items,'delivery').total,23000);
 assert.throws(()=>quote([{id:'fresa',quantity:11}],'pickup'));
});
test('inicio, catálogo y salud',async()=>{
 assert.equal((await fetch(url+'/')).status,200);
 assert.equal((await fetch(url+'/healthz')).status,200);
 assert.equal((await (await fetch(url+'/api/catalog')).json()).catalog.length,6);
});
test('caja no expone pedidos sin operador',async()=>{
 assert.equal((await fetch(url+'/api/operators/orders')).status,401);
 assert.equal((await post('/api/operators/sales',fixture())).status,401);
});
test('venta de caja guarda ticket, efectivo y cambio sin duplicar',async()=>{
 const input={...fixture(),cash:20000};const a=await post('/api/operators/sales',input,ops);
 assert.equal(a.status,200);const o=await a.json();
 assert.equal(o.total,19000);assert.equal(o.details.change,1000);
 const b=await (await post('/api/operators/sales',input,ops)).json();
 assert.equal(o.folio,b.folio);
 assert.equal((await post('/api/operators/sales',{...input,cash:21000},ops)).status,409);
 const data=await (await fetch(url+'/api/operators/orders',{headers:ops})).json();
 assert.equal(data.orders.filter(x=>x.folio===o.folio).length,1);
});
test('Stripe test cotiza en servidor y solo confirma webhook firmado',async()=>{
 const input={...fixture(),total:1};const a=await post('/api/checkout',input);assert.equal(a.status,200);
 const o=await a.json();assert.equal(o.total,23000);assert.equal(o.payment,'unpaid');
 assert.equal(calls[0].body.get('line_items[1][price_data][unit_amount]'),'4000');
 const ev={livemode:false,type:'checkout.session.completed',data:{object:{id:sid,amount_total:23000,currency:'mxn',payment_status:'paid',metadata:{request_id:input.requestId}}}};
 assert.equal((await post('/webhooks/stripe',ev)).status,400);
 const sig=body=>{const t=Math.floor(Date.now()/1000);return {'stripe-signature':'t='+t+',v1='+createHmac('sha256',secret).update(t+'.'+JSON.stringify(body)).digest('hex')};};
 assert.equal((await post('/webhooks/stripe',ev,sig(ev))).status,200);
 assert.equal((await post('/webhooks/stripe',ev,sig(ev))).status,200);
 const status=await (await fetch(url+'/api/status/'+o.folio)).json();
 assert.equal(status.payment,'paid');assert.equal(status.address,undefined);
});
test('la caja tiene una pantalla separada',async()=>{
 const [store,pos]=await Promise.all([fetch(url+'/').then(r=>r.text()),fetch(url+'/caja').then(r=>r.text())]);
 assert.match(store,/data-page="store"/);assert.match(pos,/data-page="pos"/);assert.match(pos,/id="print-receipt"/);
});
test('webhook de Instagram no se abre sin configuración de pruebas',async()=>{
 assert.equal((await post('/webhooks/zernio',{id:'sample'})).status,503);
});
