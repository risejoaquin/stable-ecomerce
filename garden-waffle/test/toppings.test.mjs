import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';

const id='chocolate_recoger',origin='https://garden.example',opsKey='fixture-caja-not-a-real-secret';
const token='a'.repeat(64),secret='whsec_fixture_not_real';
async function fixture(t){
 const stripeLines=[];
 const db=openStore(':memory:',{pickupChocolateCents:1200}),calls=[];
 let session;
 const app=makeServer({db,site:origin,operatorKey:opsKey,stripeKey:'sk_test_fixture',webhookSecret:secret,printToken:token,fetcher:async(url,opts)=>{
  calls.push(opts.method??'GET');
  assert.match(url,/^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions/);
  if(opts.method==='POST'){
   const form=opts.body;
   for(let i=0;form.has('line_items['+i+'][quantity]');i++){
    const prefix='line_items['+i+']';
    assert.equal(form.get(prefix+'[price_data][currency]'),'mxn');
    stripeLines.push({name:form.get(prefix+'[price_data][product_data][name]'),
     quantity:Number(form.get(prefix+'[quantity]')),unit:Number(form.get(prefix+'[price_data][unit_amount]'))});
   }
   const request_id=form.get('metadata[request_id]');
   session={id:'cs_test_'+request_id.replaceAll('-',''),payment_intent:'pi_fixture_chocolate',
    status:'open',currency:'mxn',payment_status:'unpaid',livemode:false,amount_total:stripeLines.reduce((n,l)=>n+l.unit*l.quantity,0),
    metadata:{request_id},url:'https://checkout.stripe.com/pay/fixture'};
  }
  return Response.json(session);
 }});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port,auth={authorization:'Bearer '+token};
 const get=(path,headers={})=>fetch(base+path,{headers});
 const post=(path,body,h={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(body)});
 const login=await post('/api/operators/login',{key:opsKey},{origin});
 assert.equal(login.status,200);const ops={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
 const claim=async()=>{const r=await post('/api/print/claim',{},auth);assert.equal(r.status,200);return (await r.json()).job;};
 const finish=(job)=>post('/api/print/finish',{folio:job.folio,lease:job.lease,result:'spooled'},auth);
 const settled=async(overrides={},eventSecret=secret)=>{
  const created=Math.floor(Date.now()/1000);
  const event={livemode:false,type:'checkout.session.completed',data:{object:{...session,status:'complete',payment_status:'paid',...overrides}}};
  const sig=createHmac('sha256',eventSecret).update(created+'.'+JSON.stringify(event)).digest('hex');
  return post('/webhooks/stripe',event,{'stripe-signature':'t='+created+',v1='+sig});
 };
 return {db,get,post,ops,claim,finish,settled,calls,stripeLines};
}
const chocolate=id,waffle='fresa',syrup='qa_syrup';
const part=(ingredientId,quantity)=>({ingredientId,quantity});
const stock=(db,id)=>db.inventory.dto().ingredients.find(x=>x.id===id).quantity;
const setProduct=(db,id,cents,details)=>db.saveMenu(id,{
 cents,paused:false,...(db.catalog().some(p=>p.id===id)?{revision:db.catalog().find(p=>p.id===id).revision}:{create:true}),details
});
const addSyrup=(db,opts={})=>setProduct(db,syrup,opts.cents??700,{title:'Miel de prueba',description:'Solo para QA',tag:'Extra',kind:'topping',hidden:false});
function bom(t,db,chocolateQuantity){
 // All amounts are isolated in in-memory SQLite. No recipe or stock is published.
 addSyrup(db);
 for(const [id,quantity,unit] of [['qa_mix',500,'g'],['qa_choco',chocolateQuantity,'g'],['qa_honey',30,'ml']]){
  db.inventory.setupIngredient({id,name:id,unit});
  db.inventory.movement({requestId:randomUUID(),ingredientId:id,kind:'receipt',quantity});
 }
 db.inventory.setRecipe(waffle,{ingredients:[part('qa_mix',100)]});
 db.inventory.setRecipe(chocolate,{ingredients:[part('qa_choco',20)]});
 db.inventory.setRecipe(syrup,{ingredients:[part('qa_honey',10)]});
}
const expectedUnits={[waffle]:9500,[chocolate]:1200,[syrup]:700};
const items=[
 {id:waffle,quantity:1,toppings:[chocolate]},
 {id:waffle,quantity:1,toppings:[syrup,chocolate]},
 {id:waffle,quantity:1,toppings:[chocolate,syrup]},
 {id:chocolate,quantity:2},
 {id:waffle,quantity:1}
];
const body=extra=>({requestId:randomUUID(),items,expectedUnits,mode:'pickup',name:'Cliente ficticio',...extra});
const orderTotal=45400;

test('toppings por waffle: combinaciones separadas, precio canónico, reintento con snapshot, Stripe y una comanda',async t=>{
 const f=await fixture(t);
 bom(t,f.db,125);
 const request=body();
 const checkout=await f.post('/api/checkout',request);
 assert.equal(checkout.status,200);
 const order=await checkout.json();
 assert.equal(order.total,orderTotal);
 const staff=await (await f.get('/api/operators/orders',f.ops)).json();
 assert.deepEqual(staff.orders[0].details.lines.map(l=>[l.id,l.quantity,l.unit,l.baseUnit??null,l.toppings?.map(t=>t.id)??[]]),[
  [chocolate,2,1200,null,[]],
  [waffle,2,11400,9500,[chocolate,syrup]],
  [waffle,1,10700,9500,[chocolate]],
  [waffle,1,9500,null,[]]
 ]);
 assert.deepEqual(f.stripeLines,[{name:'Chocolate',quantity:2,unit:1200},
  {name:'Fresa y crema + Chocolate + Miel de prueba',quantity:2,unit:11400},
  {name:'Fresa y crema + Chocolate',quantity:1,unit:10700},
  {name:'Fresa y crema',quantity:1,unit:9500}]);
 assert.equal(stock(f.db,'qa_mix'),500);assert.equal(stock(f.db,'qa_choco'),125);assert.equal(await f.claim(),null);
 setProduct(f.db,waffle,9700);setProduct(f.db,chocolate,2200);addSyrup(f.db,{cents:900});
 const retried=await f.post('/api/checkout',{...request,items:[...items].reverse().map(l=>({...l,...(l.toppings?{toppings:[...l.toppings].reverse()}: {})}))});
 assert.equal(retried.status,200);assert.equal((await retried.json()).folio,order.folio);
 const tampered=await f.post('/api/checkout',{...request,items:[{id:waffle,quantity:1,toppings:[chocolate]}]});
 assert.equal(tampered.status,409);
 assert.equal((await f.settled()).status,200);
 assert.equal((await f.settled()).status,200);
 const jobs=(await Promise.all([f.claim(),f.claim()])).filter(Boolean);
 assert.equal(jobs.length,1);assert.equal(jobs[0].folio,order.folio);
 assert.ok(jobs[0].lines.join('\n').includes('2 x Fresa y crema\n  + Chocolate\n  + Miel de prueba'));
 assert.equal((await f.finish(jobs[0])).status,200);assert.equal(await f.claim(),null);
 assert.equal(stock(f.db,'qa_mix'),100);assert.equal(stock(f.db,'qa_choco'),25);assert.equal(stock(f.db,'qa_honey'),10);
 assert.equal(f.db.inventory.dto().movements.filter(x=>x.kind==='sale').length,3);
 assert.deepEqual(f.calls,['POST','GET']);
});

test('toppings: los rechazos no crean sesiones, ventas, comandas ni consumos',async t=>{
 const f=await fixture(t);bom(t,f.db,95);
 const notEnough=await f.post('/api/checkout',body());
 assert.equal(notEnough.status,409);
 assert.equal((await notEnough.json()).code,'inventory_unavailable');
 const simple=[{id:waffle,quantity:1,toppings:[chocolate]}];
 assert.equal((await f.post('/api/checkout',body({items:simple,mode:'delivery',address:'Calle de prueba'}))).status,400);
 for(const toppings of [[waffle],['bad_topping'],[chocolate,chocolate],{[chocolate]:true},[chocolate,syrup,'a','b','c','d']]){
  const resp=await f.post('/api/checkout',body({items:[{id:waffle,quantity:1,toppings}]}));
  assert.equal(resp.status,400);
 }
 const stale=await f.post('/api/checkout',body({items:simple,expectedUnits:{[waffle]:9500,[chocolate]:100}}));
 assert.equal(stale.status,409);assert.equal((await stale.json()).code,'menu_price_changed');
 const missing=await f.post('/api/checkout',body({items:simple,expectedUnits:{[waffle]:9500}}));
 assert.equal(missing.status,400);
 const tooMany=await f.post('/api/checkout',body({items:[{id:waffle,quantity:6},{id:waffle,quantity:5,toppings:[chocolate]}]}));
 assert.equal(tooMany.status,400);
 const extrasAsWaffle=await f.post('/api/checkout',body({items:[{id:chocolate,quantity:1,toppings:[syrup]}]}));
 assert.equal(extrasAsWaffle.status,400);
 f.db.saveMenu(chocolate,{revision:0,paused:true,cents:1200});
 const unavailable=await f.post('/api/checkout',body({items:simple,expectedUnits:{[waffle]:9500,[chocolate]:1200}}));
 assert.equal(unavailable.status,409);assert.equal((await unavailable.json()).code,'inventory_unavailable');
 assert.equal(await f.claim(),null);
 assert.equal(f.db.list().length,0);assert.equal(f.calls.length,0);assert.equal(stock(f.db,'qa_choco'),95);
});

test('topping sin límite de recogida conserva domicilio y aparece en Caja',async t=>{
 const f=await fixture(t);bom(t,f.db,125);
 const items=[{id:waffle,quantity:1,toppings:[syrup]}],expectedUnits={[waffle]:9500,[syrup]:700};
 const sale=()=>f.post('/api/operators/sales',{requestId:randomUUID(),items,expectedUnits,cash:15000},f.ops);
 const charged=await sale();assert.equal(charged.status,200);
 const saved=await charged.json();
 assert.equal(saved.total,10200);assert.equal(saved.details.change,4800);
 const printed=await f.claim();
 assert.ok(printed.lines.includes('  + Miel de prueba'));
 const delivery=await f.post('/api/checkout',body({items,expectedUnits,mode:'delivery',address:'Calle de prueba'}));
 assert.equal(delivery.status,200);assert.equal((await delivery.json()).total,14200);
});
