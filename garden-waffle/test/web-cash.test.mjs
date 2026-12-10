import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';

const site='https://garden.example',key='long-operator-key-for-test',token='f'.repeat(64);
async function harness(t,webCash){
 const db=openStore(':memory:');
 const app=makeServer({db,operatorKey:key,site,webCash,printToken:token,fetcher:async()=>assert.fail('No debe llamar a Stripe')});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const get=path=>fetch(base+path);
 const post=(path,body,headers)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key},{origin:site});
 const ops={origin:site,cookie:login.headers.get('set-cookie').split(';')[0]};
 const checkout=body=>post('/api/checkout',body);
 const order={requestId:randomUUID(),items:[{id:'fresa',quantity:1}],expectedUnits:{fresa:9500},name:'Prueba',address:'Domicilio privado',mode:'delivery',paymentMethod:'cash'};
 const claim=async()=>{const r=await post('/api/print/claim',{}, {authorization:'Bearer '+token});assert.equal(r.status,200);return (await r.json()).job;};
 return {db,get,post,ops,checkout,order,claim};
}
test('efectivo web viene desactivado y no crea borradores ni comandas',async t=>{
 const h=await harness(t,false);
 assert.equal((await (await h.get('/api/catalog')).json()).webCash,undefined);
 const r=await h.checkout(h.order);assert.equal(r.status,409);assert.equal((await r.json()).code,'cash_disabled');
 assert.equal(h.db.list().length,0);assert.equal(await h.claim(),null);
});
test('pedido web en efectivo se cobra al entregar, cuesta $135 domicilio y genera una sola comanda',async t=>{
 const h=await harness(t,true);
 assert.equal((await (await h.get('/api/catalog')).json()).webCash,true);
 const o=await (await h.checkout(h.order)).json();
 assert.equal(o.total,13500);assert.equal(o.checkoutStatus,'cash_due');assert.equal(o.fulfillmentStatus,'received');assert.equal(o.url,undefined);
 assert.equal((await (await h.checkout(h.order)).json()).folio,o.folio);
 const j=await h.claim();assert.equal(j.folio,o.folio);assert.deepEqual(j.lines.slice(1,5),['COMANDA · PAGO EN EFECTIVO','Cobrar: $135.00','Folio: '+o.folio.slice(0,8).toUpperCase(),'ENTREGA A DOMICILIO']);
 assert.doesNotMatch(j.lines.join(' '),/privado/);assert.equal(await h.claim(),null);
 const path='/api/operators/orders/'+o.folio,cash=path+'/cash-received',fulfill=path+'/fulfillment';
 assert.equal((await h.post(cash,{amountCents:13500})).status,401);
 assert.equal((await h.post(cash,{amountCents:13500},h.ops)).status,409);
 for(const status of ['preparing','out_for_delivery'])assert.equal((await h.post(fulfill,{status},h.ops)).status,200);
 assert.equal((await h.post(fulfill,{status:'completed'},h.ops)).status,409);
 assert.equal((await h.post(cash,{amountCents:1},h.ops)).status,400);
 for(let i=0;i<2;i++)assert.equal((await (await h.post(cash,{amountCents:13500},h.ops)).json()).order.checkoutStatus,'cash_received');
 assert.equal((await h.post(fulfill,{status:'completed'},h.ops)).status,200);
 const shown=await (await h.get('/api/status/'+o.folio)).json();assert.equal(shown.checkoutStatus,'cash_received');assert.equal(shown.fulfillmentStatus,'completed');assert.equal(shown.details,undefined);
});
