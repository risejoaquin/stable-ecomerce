import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';
import {catalog,menuDisplay,quote} from '../domain.mjs';
import {processZernio} from '../instagram.mjs';

const expected=Object.freeze([
 ['fresa','Fresa y crema',9500,'fresa-y-crema'],
 ['pollo_picante','Chicken Waffle Spicy Honey',10500,'chicken-spicy-honey'],
 ['pollo_bbq','Pollo BBQ',10500,'pollo-bbq'],
 ['jamon_queso','Jamón y queso',8900,'jamon-y-queso'],
 ['platano_chocolate','Plátano con chocolate',9900,'platano-chocolate'],
 ['azucar_canela','Azúcar y canela',7900,'azucar-canela']
]);
test('seis identificadores y precios definitivos para revisión; envío agregado una vez',()=>{
 assert.deepEqual(catalog.map(p=>[p.id,p.title,p.cents]),expected.map(row=>row.slice(0,3)));
 const items=expected.map(([id])=>({id,quantity:1}));
 assert.equal(quote(items,'pickup').total,57200);
 assert.equal(quote(items,'delivery').total,61200);
 assert.equal(quote(items,'delivery').delivery,4000);
 assert.throws(()=>quote([{id:'chocolate',quantity:1}],'pickup'),/Producto o cantidad inválidos/);
});
function zMenu(db,platform='instagram'){
 const now=Date.now(),profileId='profile',accountId='a_'+platform,allowedSender='fixture';
 const body={id:randomUUID(),event:'message.received',account:{accountId,profileId},
  message:{direction:'incoming',platform,conversationId:'conv',sender:{id:allowedSender},text:'MENÚ',sentAt:new Date(now).toISOString()}};
 assert.deepEqual(processZernio({db,body,profileId,accountId,allowedSender,now,platform}),{queued:true});
 const job=db.zTake(now,accountId);assert.ok(job);db.zMark(job.event,'sent');return job.reply;
}
test('los consumidores web y Zernio muestran los mismos nombres, precios y modalidad; sin fotos inexistentes',async t=>{
 const db=openStore(':memory:'),server=makeServer({db});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>server.close(done));db.close();});
 const host='http://127.0.0.1:'+server.address().port;
 const {catalog:items,deliveryFee}=await (await fetch(host+'/api/catalog')).json();
 assert.equal(deliveryFee,4000);
 assert.equal(items.length,6);
 const ig=zMenu(db),wa=zMenu(db,'whatsapp');
 for(const p of items){
  const row=expected.find(([id])=>id===p.id);assert.ok(row);
  assert.equal(p.displayTitle,row[1]);
  assert.deepEqual({displayTitle:p.displayTitle,displayPrice:p.displayPrice},menuDisplay(p));
  assert.ok(ig.includes(p.displayTitle+' · '+p.displayPrice));
  assert.ok(wa.includes(p.displayTitle+' · '+p.displayPrice));
  const path='/brand/'+row[3]+'.webp',present=existsSync(new URL('../public'+path,import.meta.url));
  const asset=await fetch(host+path);
  if(present){assert.equal(p.photo.url,path);assert.equal(asset.status,200);assert.equal(asset.headers.get('content-type'),'image/webp');}
  else{assert.equal(p.photo,undefined);assert.equal(asset.status,404);}
  await asset.body?.cancel();
 }
 assert.match(wa,/Recoger sin cargo de envío · Domicilio \+\$40\.00 MXN/);
});
test('reabrir una base anterior conserva edición de precio e historial sin seeding de insumos o recetas',()=>{
 const dir=mkdtempSync(join(tmpdir(),'gw-menu6-')),path=join(dir,'old.sqlite');let db=openStore(path);
 try{
  db.saveMenu('fresa',{cents:10900,revision:0,paused:false});
  const id=randomUUID(),folio=randomUUID(),details=quote([{id:'chocolate',quantity:1}],'pickup',{includeLegacy:true});
  db.put({request_id:id,folio,fingerprint:'old-order',source:'pos',payment:'cash',created:new Date().toISOString(),fulfillment:'pickup',total_minor:details.total,details});
  db.close();db=null;
  db=openStore(path);
  assert.equal(db.catalog().length,6);
  assert.equal(db.catalog().find(p=>p.id==='fresa').cents,10900);
  assert.match(zMenu(db),/Fresa y crema · \$109\.00/);
  assert.equal(db.folio(folio).details.lines[0].name,'Chocolate');
  assert.equal(db.folio(folio).total_minor,10500);
  assert.equal(db.inventory.dto().ingredients.length,0);
  assert.ok(db.inventory.dto().products.every(p=>p.recipe.length===0));
 }finally{db?.close();rmSync(dir,{recursive:true,force:true});}
});

test('chocolate de $12: se vende solo para recoger, sin habilitar otros extras sueltos ni alterar el chocolate histórico',async t=>{
 const db=openStore(':memory:',{pickupChocolateCents:1200});
 const id='chocolate_recoger',order={requestId:randomUUID(),items:[{id,quantity:1}],mode:'pickup',name:'QA',expectedUnits:{[id]:1200}};
 let created=0;
 const server=makeServer({db,site:'https://garden.example',stripeKey:'sk_test_fixture',webhookSecret:'whsec_test_fixture',fetcher:async(url,opts)=>{
  assert.match(String(url),/\/checkout\/sessions$/);
  const form=new URLSearchParams(opts.body);
  assert.equal(form.get('line_items[0][price_data][unit_amount]'),'1200');
  assert.equal(form.get('line_items[0][price_data][product_data][name]'),'Chocolate');
  created++;
  return new Response(JSON.stringify({id:'cs_test_chocolatepickup',livemode:false,currency:'mxn',amount_total:1200,metadata:{request_id:form.get('metadata[request_id]')},status:'open',payment_status:'unpaid',url:'https://checkout.stripe.com/c/pay/cs_test_chocolatepickup'}),{status:200});
 }});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>server.close(done));db.close();});
 const host='http://127.0.0.1:'+server.address().port;
 const menu=(await (await fetch(host+'/api/catalog')).json()).catalog;
 const chocolate=menu.find(p=>p.id===id);assert.equal(chocolate.kind,'topping');assert.equal(chocolate.pickupOnly,true);assert.equal(chocolate.cents,1200);
 assert.equal(chocolate.photo?.url,'/brand/chocolate-recoger.webp');
 assert.match(chocolate.photo.alt,/chocolate/i);
 const image=await fetch(host+chocolate.photo.url);
 assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/webp');
 assert.equal(Buffer.from(await image.arrayBuffer()).subarray(8,12).toString(),'WEBP');
 assert.throws(()=>quote([{id:'nutella',quantity:1}],'pickup',{products:[{id:'nutella',kind:'topping',cents:1000}]}),/Agrega al menos un waffle/);
 assert.equal(quote([{id:'chocolate',quantity:1}],'pickup',{includeLegacy:true}).total,10500);
 const post=b=>fetch(host+'/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
 const delivery=await post({...order,mode:'delivery',address:'Calle de prueba'});assert.equal(delivery.status,400);
 assert.match((await delivery.json()).error,/solo está disponible para recoger/);assert.equal(created,0);
 const checkout=await post(order);
 assert.equal(checkout.status,200);assert.equal(created,1);
 const status=await (await fetch(host+'/api/status/'+(await checkout.json()).folio)).json();
 assert.equal(status.total,1200);assert.equal(status.payment,'unpaid');assert.equal(status.fulfillment,'pickup');
});
