import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {openStore} from '../store.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeServer} from '../server.mjs';

const site='https://garden.example',secret='whsec_inventory_fixture',key='operator-inventory-fixture-key';

async function fixture(t){
 const db=openStore(':memory:'),calls=[],sessions=new Map();
 const app=makeServer({db,site,stripeKey:'sk_test_inventory',webhookSecret:secret,operatorKey:key,fetcher:async(raw,req)=>{
  calls.push(raw);
  if(!req.method)return Response.json(sessions.get(raw.split('/').at(-1)));
  const id=req.body.get('metadata[request_id]'),s='cs_test_'+id.replaceAll('-','');
  let total=0;
  for(let i=0;req.body.has('line_items['+i+'][quantity]');i++)total+=Number(req.body.get('line_items['+i+'][quantity]'))*Number(req.body.get('line_items['+i+'][price_data][unit_amount]'));
  const o={id:s,amount_total:total,currency:'mxn',livemode:false,payment_status:'unpaid',status:'open',url:'https://checkout.stripe.com/c/pay/'+s,metadata:{request_id:id}};
  sessions.set(s,o);return Response.json(o);
 }});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>app.close(r));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const post=(route,body,headers={})=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key},{origin:site});
 assert.equal(login.status,200);
 const operator={origin:site,cookie:login.headers.get('set-cookie').split(';')[0]};
 const inv=()=>fetch(base+'/api/operators/inventory',{headers:operator}).then(r=>r.json());
 const auth=(route,body)=>post('/api/operators'+route,body,operator);
 const product=async(id)=>(await (await fetch(base+'/api/catalog')).json()).catalog.find(x=>x.id===id);
 const status=folio=>fetch(base+'/api/status/'+folio).then(r=>r.json());
 const orders=()=>fetch(base+'/api/operators/orders',{headers:operator}).then(r=>r.json()).then(v=>v.orders);
 const ingredient=(id,unit='g')=>auth('/inventory/ingredients',{id,name:'Ingrediente '+id,unit});
 const move=(ingredientId,quantity,{kind='receipt',note='',requestId=randomUUID()}={})=>auth('/inventory/movements',{ingredientId,quantity,kind,note,requestId});
 const recipe=(id,ingredients)=>auth('/inventory/recipes/'+id,{ingredients});
 const purchase=(items,requestId=randomUUID(),extra={})=>post('/api/checkout',{requestId,items,mode:'pickup',name:'QA inventario',...extra});
 const cash=(items,requestId=randomUUID())=>auth('/sales',{requestId,items,cash:50000});
 const fulfill=(folio,status)=>auth('/orders/'+folio+'/fulfillment',{status});
 const retry=folio=>auth('/orders/'+folio+'/inventory/retry',{});
 const paid=async(o,{duplicate=false}={})=>{
  const row=db.folio(o.folio),s=sessions.get(row.stripe_session);
  const event={id:'evt_'+row.request_id,livemode:false,type:'checkout.session.completed',data:{object:{...s,payment_intent:'pi_'+row.request_id.replaceAll('-',''),status:'complete',payment_status:'paid'}}};
  const ts=Math.floor(Date.now()/1000),sig=createHmac('sha256',secret).update(ts+'.'+JSON.stringify(event)).digest('hex'),h={'stripe-signature':'t='+ts+',v1='+sig};
  assert.equal((await post('/webhooks/stripe',event,h)).status,200);
  if(duplicate)assert.equal((await post('/webhooks/stripe',event,h)).status,200);
 };
 return {db,base,operator,post,inv,ingredient,move,recipe,product,status,orders,purchase,cash,paid,fulfill,retry,calls};
}
const part=(ingredientId,quantity)=>({ingredientId,quantity});
const line=(id='fresa',quantity=1)=>({id,quantity});

test('inventario inicia sin cantidades inventadas; valida unidad, receta, autorización y ajustes idempotentes',async t=>{
 const f=await fixture(t);
 assert.equal((await f.inv()).ingredients.length,0);
 assert.equal((await f.product('fresa')).available,null);
 assert.equal((await f.post('/api/operators/inventory/ingredients',{id:'leche',name:'Leche',unit:'ml'},{origin:site})).status,401);
 assert.equal((await f.ingredient('masa','kg')).status,400);
 assert.equal((await f.ingredient('masa')).status,200);
 assert.equal((await f.recipe('fresa',[part('masa',11),part('masa',22)])).status,400);
 assert.equal((await f.recipe('fresa',[part('leche',11)])).status,404);
 assert.equal((await f.recipe('fresa',[part('masa',20)])).status,200);
 assert.equal((await f.product('fresa')).available,0);
 const requestId=randomUUID();
 assert.equal((await f.move('masa',50,{requestId})).status,200);
 assert.equal((await f.move('masa',50,{requestId})).status,200);
 assert.equal((await f.move('masa',55,{requestId})).status,409);
 assert.equal((await f.move('masa',-51,{kind:'adjustment',note:'Conteo'})).status,409);
 assert.equal((await f.move('masa',-1,{kind:'adjustment'})).status,400);
 assert.equal((await f.move('masa',-10,{kind:'adjustment',note:'Conteo físico'})).status,200);
 assert.equal((await f.inv()).ingredients[0].quantity,40);
 assert.equal((await f.inv()).movements.length,2);
 assert.equal((await f.product('fresa')).available,2);
});

test('caja: demanda de ambos productos se suma; sin stock no registra venta; confirmación repetida no deduce dos veces',async t=>{
 const f=await fixture(t);
 await f.ingredient('masa');await f.move('masa',70);
 await f.recipe('fresa',[part('masa',40)]);await f.recipe('pollo_picante',[part('masa',40)]);
 const insufficient=await f.cash([line(),line('pollo_picante')]);
 assert.equal(insufficient.status,409);assert.equal((await insufficient.json()).code,'inventory_unavailable');
 assert.equal((await f.orders()).length,0);assert.equal((await f.inv()).ingredients[0].quantity,70);
 const idem=randomUUID(),order=await (await f.cash([line()],idem)).json();
 assert.equal(order.inventoryStatus,'deducted');
 const again=await (await f.cash([line()],idem)).json();
 assert.equal(again.folio,order.folio);
 const inv=await f.inv();
 assert.equal(inv.ingredients[0].quantity,30);assert.equal(inv.movements.filter(x=>x.kind==='sale').length,1);assert.equal(inv.movements[0].orderFolio,order.folio);
});

test('Stripe: descuenta receta capturada al pagar, no en el intento, y el webhook duplicado no repite el consumo',async t=>{
 const f=await fixture(t);
 await f.ingredient('masa');await f.move('masa',20);await f.recipe('fresa',[part('masa',20)]);
 const insuff=await f.purchase([line('fresa',2)]);
 assert.equal(insuff.status,409);
 assert.equal(f.calls.length,0);
 const started=await (await f.purchase([line()])).json();
 assert.equal((await f.inv()).ingredients[0].quantity,20);
 await f.recipe('fresa',[part('masa',40)]);
 await f.paid(started,{duplicate:true});
 const inv=await f.inv(),order=(await f.orders()).find(o=>o.folio===started.folio);
 assert.equal(inv.ingredients[0].quantity,0);assert.equal(inv.movements.filter(x=>x.kind==='sale').length,1);
 assert.equal(order.inventoryStatus,'deducted');
 const publicOrder=await f.status(started.folio);
 assert.equal(publicOrder.payment,'paid');assert.equal(publicOrder.inventoryStatus,undefined);
});

test('Stripe: dos sesiones con el mismo stock retienen sólo la segunda; el pago queda registrado y requiere reintento explícito',async t=>{
 const f=await fixture(t);
 await f.ingredient('masa');await f.ingredient('salsa','ml');
 await f.move('masa',20);await f.move('salsa',100);
 await f.recipe('fresa',[part('masa',20),part('salsa',15)]);
 const a=await (await f.purchase([line()])).json(),b=await (await f.purchase([line()])).json();
 await f.paid(a);
 await f.paid(b,{duplicate:true});
 assert.equal((await f.status(b.folio)).payment,'paid');
 assert.equal((await f.orders()).find(o=>o.folio===b.folio).inventoryStatus,'hold');
 assert.deepEqual((await f.inv()).ingredients.map(i=>i.quantity),[0,85]);
 assert.equal((await (await f.fulfill(b.folio,'preparing')).json()).code,'inventory_hold');
 assert.equal((await f.retry(b.folio)).status,409);
 await f.move('masa',20);
 await f.paid(b,{duplicate:true});
 assert.equal((await f.orders()).find(o=>o.folio===b.folio).inventoryStatus,'hold');
 assert.equal((await (await f.retry(b.folio)).json()).order.inventoryStatus,'deducted');
 assert.equal((await f.retry(b.folio)).status,200);
 assert.deepEqual((await f.inv()).ingredients.map(i=>i.quantity),[0,70]);
 assert.equal((await f.inv()).movements.filter(x=>x.kind==='sale').length,4);
 assert.equal((await f.fulfill(b.folio,'preparing')).status,200);
});

test('pedidos históricos o productos sin receta no inventan consumo retroactivo',async t=>{
 const f=await fixture(t);
 const existing=await (await f.purchase([line()])).json();
 await f.ingredient('masa');await f.move('masa',50);await f.recipe('fresa',[part('masa',20)]);
 await f.paid(existing);
 assert.equal((await f.inv()).ingredients[0].quantity,50);
 assert.equal((await f.orders())[0].inventoryStatus,'untracked');
 assert.equal((await f.fulfill(existing.folio,'preparing')).status,200);
});

test('pausar tienda rechaza pedidos web nuevos, sin cerrar caja ni perder pagos ya iniciados',async t=>{
 const f=await fixture(t);
 const existing=await f.purchase([line()]);
 assert.equal(existing.status,200);
 const order=await existing.json();
 const pause=await f.post('/api/operators/shop',{ordersOpen:false},f.operator);
 assert.deepEqual(await pause.json(),{ordersOpen:false,channels:['web']});
 assert.equal((await f.post('/api/operators/shop',{ordersOpen:true},{origin:site})).status,401);
 const blocked=await f.purchase([line()]);
 assert.equal(blocked.status,409);
 assert.equal((await blocked.json()).code,'store_closed');
 assert.equal((await f.cash([line()])).status,200);
 await f.paid(order,{duplicate:true});
 assert.equal((await f.status(order.folio)).payment,'paid');
 assert.equal((await f.fulfill(order.folio,'preparing')).status,200);
 assert.equal((await f.status(order.folio)).fulfillmentStatus,'preparing');
 assert.deepEqual(await (await f.post('/api/operators/shop',{ordersOpen:true},f.operator)).json(),{ordersOpen:true,channels:['web']});
 assert.equal((await f.purchase([line()])).status,200);
});

test('piloto completo: pedido para recoger, domicilio y mostrador comparten recetas sin mezclar efectivo con Stripe',async t=>{
 const f=await fixture(t);
 const postCash=(action,body)=>f.post('/api/operators/cash-register/'+action,body,f.operator);
 const opened=await postCash('open',{requestId:randomUUID(),openingCents:20000});
 assert.equal(opened.status,200);
 const shift=(await opened.json()).active;
 assert.equal((await f.ingredient('harina')).status,200);
 assert.equal((await f.move('harina',180)).status,200);
 assert.equal((await f.recipe('fresa',[part('harina',40)])).status,200);
 assert.equal((await f.recipe('pollo_picante',[part('harina',60)])).status,200);
 const pickupResponse=await f.purchase([line()],randomUUID(),{expectedUnits:{fresa:9500}});
 const deliveryResponse=await f.purchase([line('pollo_picante')],randomUUID(),{mode:'delivery',address:'Dirección ficticia de QA',expectedUnits:{pollo_picante:10500}});
 assert.equal(pickupResponse.status,200);assert.equal(deliveryResponse.status,200);
 const pickup=await pickupResponse.json(),delivery=await deliveryResponse.json();
 assert.equal(pickup.total,9500);assert.equal(delivery.total,14500);
 assert.equal((await f.fulfill(delivery.folio,'preparing')).status,409);
 await f.paid(pickup,{duplicate:true});await f.paid(delivery,{duplicate:true});
 const counterId=randomUUID(),counter=await (await f.cash([line()],counterId)).json();
 assert.equal(counter.details.change,40500);
 assert.equal((await (await f.cash([line()],counterId)).json()).folio,counter.folio);
 for(const [order,middle] of [[pickup,'ready_pickup'],[delivery,'out_for_delivery'],[counter,'ready_pickup']]){
  for(const status of ['preparing',middle,'completed'])assert.equal((await f.fulfill(order.folio,status)).status,200);
  const tracked=await f.status(order.folio);assert.equal(tracked.fulfillmentStatus,'completed');assert.equal(tracked.address,undefined);assert.equal(tracked.details,undefined);
 }
 const inv=await f.inv();assert.equal(inv.ingredients[0].quantity,40);
 assert.equal(inv.movements.filter(x=>x.kind==='sale').length,3);
 const totals=await (await fetch(f.base+'/api/operators/cash-summary',{headers:f.operator})).json();
 assert.equal(totals.totalCents,9500);assert.equal(totals.sales,1);
 const close={requestId:randomUUID(),shiftId:shift.id,countedCents:29000,expectedCents:29500,note:'Prueba aislada'};
 for(let n=0;n<2;n++){
  const response=await postCash('close',close);assert.equal(response.status,200);
  const report=await response.json();assert.equal(report.active,null);assert.equal(report.history.length,1);
  assert.equal(report.history[0].differenceCents,-500);assert.equal(report.history[0].salesCents,9500);
 }

});

test('el mínimo avisa al llegar al umbral sin bloquear recetas; reponer o limpiar el mínimo quita el aviso',async t=>{
 const set=(minimum)=>f.post("/api/operators/inventory/minimum",{ingredientId:"harina",minimum},f.operator);
 const f=await fixture(t),path='/api/operators/inventory/alerts';
 const alerts=async()=>await (await fetch(f.base+path,{headers:f.operator})).json();
 assert.equal((await fetch(f.base+path)).status,401);
 assert.equal((await f.post('/api/operators/inventory/minimum',{ingredientId:'harina',minimum:500},{origin:site})).status,401);
 assert.equal((await f.ingredient('harina')).status,200);
 assert.equal((await set(-1)).status,400);
 assert.equal((await set('500')).status,400);
 assert.equal((await f.recipe('fresa',[part('harina',100)])).status,200);
 assert.equal((await f.move('harina',600)).status,200);
 assert.equal((await set(500)).status,200);
 assert.deepEqual((await alerts()).lowStock,[]);
 assert.equal((await f.cash([line()])).status,200);
 const rows=(await alerts()).lowStock;
 assert.deepEqual(rows.map(i=>[i.id,i.quantity,i.minimum,i.unit]),[['harina',500,500,'g']]);
 assert.equal((await f.inv()).ingredients[0].lowStock,true);
 assert.equal((await f.product('fresa')).available,5);
 assert.equal((await f.move('harina',100)).status,200);
 assert.deepEqual((await alerts()).lowStock,[]);
 assert.equal((await f.move('harina',-501,{kind:'adjustment',note:'Conteo'})).status,200);
 assert.equal((await f.product('fresa')).available,0);
 assert.equal((await set(null)).status,200);
 assert.deepEqual((await alerts()).lowStock,[]);
 assert.equal((await f.product('fresa')).available,0);
});

test('el mínimo se conserva al volver a abrir un archivo SQLite',()=>{
 const tmp=mkdtempSync(join(tmpdir(),'gw-stock-alert-')),path=join(tmp,'data.sqlite');
 let db=openStore(path);
 try{
  db.inventory.setupIngredient({id:'harina',name:'Harina',unit:'g'});
  db.inventory.setMinimum({ingredientId:'harina',minimum:0});
  db.close();db=openStore(path);
  assert.deepEqual(db.inventory.lowStock().map(i=>[i.id,i.minimum]),[['harina',0]]);
 }finally{db.close();rmSync(tmp,{recursive:true,force:true});}
});
