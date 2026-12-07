import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';
const site='https://garden.example',key='testing-operator-key-long';
const draft=(amount=9500)=>({requestId:randomUUID(),mode:'pickup',items:[{id:'fresa',quantity:1}],name:'QA',cash:15000,expectedUnits:{fresa:amount}});
const edit={cents:11000,paused:false,revision:0};
async function fixture(t){
 const db=openStore(':memory:'),calls=[],sessions=new Map();
 const app=makeServer({db,site,operatorKey:key,stripeKey:'sk_test_QA',webhookSecret:'whsec_QA',fetcher:async(u,opts)=>{
  calls.push([u,opts]);
  if(opts.method==='POST'){
   const id='cs_test_'+calls.length,request_id=opts.body.get('metadata[request_id]');
   const amount_total=Number(opts.body.get('line_items[0][price_data][unit_amount]'));
   sessions.set(id,{id,amount_total,payment_status:'unpaid',status:'open',currency:'mxn',livemode:false,metadata:{request_id},url:'https://checkout.stripe.com/pay/'+id});
  }
  return Response.json(sessions.get(u.split('/').at(-1))??[...sessions.values()].at(-1));
 }});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const get=(p,headers)=>fetch(base+p,{headers});
 const post=(p,body,headers)=>fetch(base+p,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key},{origin:site});
 const ops={origin:site,cookie:login.headers.get('set-cookie').split(';')[0]};
 return {db,calls,get,post,ops};
}
test('Menú exige sesión, controla origen y validación, y evita sobrescritura entre sesiones',async t=>{
 const {post,get,ops}=await fixture(t),path='/api/operators/menu/fresa';
 assert.equal((await get('/api/operators/menu')).status,401);
 assert.equal((await post(path,edit)).status,401);
 assert.equal((await post(path,edit,{...ops,origin:'https://wrong.example'})).status,403);
 assert.equal((await post(path,{...edit,cents:0},ops)).status,400);
 assert.equal((await post('/api/operators/menu/no_existe',edit,ops)).status,404);
 assert.equal((await post(path,edit,ops)).status,200);
 const conflict=await post(path,{...edit,cents:12000},ops);
 assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'menu_conflict');
 const [sku]=(await (await get('/api/catalog')).json()).catalog;
 assert.equal(sku.cents,11000);assert.equal(sku.revision,undefined);
});
test('agotar bloquea pedidos nuevos de Caja y web, no modifica venta y no mueve stock',async t=>{
 const {db,post,get,ops,calls}=await fixture(t),path='/api/operators/menu/fresa',sale=draft();
 const original=await (await post('/api/operators/sales',sale,ops)).json();
 const stock=db.inventory.dto();
 assert.equal((await post(path,{...edit,paused:true},ops)).status,200);
 const [sku]=(await (await get('/api/catalog')).json()).catalog;
 assert.equal(sku.paused,true);assert.equal(sku.available,0);
 for(const [endpoint,headers] of [['/api/operators/sales',ops],['/api/checkout',{}]]){
  const res=await post(endpoint,draft(11000),headers);assert.equal(res.status,409);assert.equal((await res.json()).code,'inventory_unavailable');
 }
 assert.equal(calls.length,0);
 const reused=await (await post('/api/operators/sales',sale,ops)).json();
 assert.equal(reused.folio,original.folio);assert.equal(reused.total,9500);
 assert.deepEqual(db.inventory.dto(),stock);
 assert.equal((await post(path,{...edit,revision:1},ops)).status,200);
 const active=await (await post('/api/operators/sales',draft(11000),ops)).json();assert.equal(active.total,11000);
});
test('precios viejos no inician cobro ni venta nuevos; el mismo intento de Stripe conserva su monto',async t=>{
 const {post,ops,calls,db}=await fixture(t);
 const original=draft();
 const started=await post('/api/checkout',original);assert.equal(started.status,200);
 assert.equal((await post('/api/operators/menu/fresa',edit,ops)).status,200);
 for(const [endpoint,headers] of [['/api/operators/sales',ops],['/api/checkout',{}]]){
  const res=await post(endpoint,draft(),headers);assert.equal(res.status,409);assert.equal((await res.json()).code,'menu_price_changed');
 }
 assert.equal(calls.length,1);assert.equal(db.list().length,1);
 const reused=await (await post('/api/checkout',{...original,expectedUnits:{fresa:11000}})).json();assert.equal(reused.total,9500);assert.equal(calls.length,2);
 const newOrder=await (await post('/api/checkout',draft(11000))).json();assert.equal(newOrder.total,11000);
});
test('el precio y agotado sobreviven reinicio sin alterar el otro producto',()=>{
 const dir=mkdtempSync(join(tmpdir(),'gw-menu-test-')),path=join(dir,'app.sqlite');
 try{
  const first=openStore(path);first.saveMenu('fresa',{...edit,paused:true});first.close();
  const second=openStore(path);try{assert.deepEqual(second.catalog().map(x=>[x.id,x.cents,x.paused]),[['fresa',11000,true],['pollo_picante',10500,false]]);}finally{second.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
