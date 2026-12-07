import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {catalog} from '../domain.mjs';

class Element {
 constructor(tag='div'){this.tagName=tag;this.children=[];this.handlers=new Map();this.value='';this.textContent='';}
 append(...nodes){this.children.push(...nodes);if(this.tagName==='select'&&!this.value)this.value=nodes.find(n=>n.tagName==='option')?.value??'';}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}
 cloneNode(deep){const clone=new Element(this.tagName);clone.textContent=this.textContent;if(deep)clone.children=this.children.map(node=>node.cloneNode(true));return clone;}
 addEventListener(type,handler){this.handlers.set(type,handler);}
 setAttribute(name,value){this[name]=value;}
 removeAttribute(name){delete this[name];}
 focus(){}
 async fire(type){return this.handlers.get(type)?.({currentTarget:this,submitter:this,preventDefault(){}});}
 text(){return [this.textContent,...this.children.flatMap(node=>node.text())].filter(Boolean);}
 find(predicate){return predicate(this)?this:this.children.map(node=>node.find(predicate)).find(Boolean);}
}

test('POS: calibración y reimpresión solo abren el diálogo y conservan folio y totales',async()=>{
 const [html,js,css]=await Promise.all(['index.html','app.mjs','style.css'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 assert.match(css,/@media print\{[\s\S]*?body>#print-receipt:not\(\[hidden\]\)\{display:block!important;width:42mm/);
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id);
 const document={body:{dataset:{page:'pos'}},getElementById:get,createElement:tag=>new Element(tag)};
 const folio='0ca84395-2222-4000-8888-0123456789ab',orders=[],requests=[],sheets=[],events=new Map();
 const window={addEventListener:(type,handler)=>events.set(type,handler),print(){
  const receipt=get('print-receipt');
  assert.equal(receipt.hidden,false);
  sheets.push(receipt.text());
  events.get('afterprint')?.();
 }};
 const fetch=async(path,options)=>{
  requests.push([path,options.method]);
  let data={authenticated:true};
  if(path==='/api/catalog')data={catalog,stripe:false};
  else if(path==='/api/operators/orders')data={orders};
  else if(path==='/api/operators/sales'){
   const sale=JSON.parse(options.body);
   assert.equal(sale.items[0].id,'fresa');assert.equal(sale.cash,10000);
   data={folio,source:'pos',payment:'cash',fulfillment:'pickup',created:'2026-12-07T08:00:00Z',total:9500,details:{lines:[{name:'Fresa y crema',quantity:1,unit:9500}],cash:10000,change:500}};
   orders.push(data);
  }
  return {ok:true,json:async()=>data};
 };
 const turn=()=>new Promise(setImmediate);
 await runInNewContext('(async()=>{"use strict";\n'+js+'\n})()',{
  document,window,fetch,location:{search:''},URLSearchParams,crypto:{randomUUID}
 },{filename:'public/app.mjs'});
 await turn();
 assert.equal(get('operator-panel').hidden,false);

 await get('print-calibration').fire('click');
 assert.match(sheets[0].join(' '),/SIN VENTA/);
 assert.equal(requests.filter(([,m])=>m==='POST').length,0);
 assert.equal(get('print-receipt').hidden,true);
 assert.equal(get('print-receipt').children.length,0);

 get('pos-item').value='fresa';get('pos-qty').value='1';await get('add-pos').fire('click');
 get('cash').value='100';await get('cash').fire('input');
 await get('cashier').fire('submit');await turn();
 const salePrint=get('ticket').find(n=>n.textContent==='Imprimir ticket');
 await salePrint.fire('click');
 assert.match(sheets[1].join(' '),/Folio: 0CA84395/);
 await get('orders').find(n=>n['aria-label']==='Ver pedido 0CA84395').fire('click');
 await get('order-detail').find(n=>n.textContent==='Ver ticket de esta venta').fire('click');
 await get('ticket').find(n=>n.textContent==='Reimprimir copia').fire('click');
 assert.match(sheets[2].join(' '),/TICKET DE PRUEBA · COPIA/);
 assert.deepEqual(sheets[2].slice(2),sheets[1].slice(2));
 assert.equal(requests.filter(([path,m])=>path==='/api/operators/sales'&&m==='POST').length,1);
});

async function pilotPage(page,search,read){
 const [html,js]=await Promise.all(['index.html','app.mjs'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id),document={body:{dataset:{page}},getElementById:get,createElement:tag=>new Element(tag)};
 const requests=[],location={search};
 const fetch=async(path,options)=>{
  requests.push(path);const data=await read(path,options);
  return {ok:true,json:async()=>data};
 };
 await runInNewContext('(async()=>{"use strict";\n'+js+'\n})()',{
  document,window:{addEventListener(){}},fetch,location,URL,URLSearchParams,crypto:{randomUUID}
 },{filename:'public/app.mjs'});
 await new Promise(setImmediate);
 return {get,requests,location};
}

test('Tienda: muestra las dos opciones, enlaza solo la dirección configurada y refresca preparación',async()=>{
 const address='Punto ficticio, Empalme, Sonora',folio=randomUUID();
 let fulfillmentStatus='preparing',refundStatus='none',fulfillment='pickup';
 const page=await pilotPage('store','?pedido='+folio,path=>{
  if(path==='/api/catalog')return {catalog:[{...catalog[0],title:'Waffle de Fresa y Crema'},{id:'pollo_picante',title:'Chicken Waffle Spicy Honey',name:'Chicken Waffle Spicy Honey',tag:'Salado',color:'spicy',cents:10500}],pickupAddress:address,pickupMapEmbed:'https://www.google.com/maps/embed?pb=mapa-demo',stripe:true};
  if(path==='/api/status/'+folio)return {folio,payment:'paid',fulfillmentStatus,fulfillment,refundStatus};
  throw Error('Solicitud inesperada');
 });
 assert.match(page.get('products').text().join(' '),/Waffle de Fresa y Crema.*Chicken Waffle Spicy Honey/);
 assert.equal(page.get('pickup-address').textContent,address);
 const map=new URL(page.get('pickup-directions').href);
 assert.equal(map.origin,'https://www.google.com');
 assert.equal(page.get('pickup-map').hidden,false);
 assert.equal(page.get('pickup-map').src,'https://www.google.com/maps/embed?pb=mapa-demo');
 assert.equal(map.searchParams.get('api'),'1');
 assert.equal(map.searchParams.get('destination'),address);
 assert.equal(page.requests.some(path=>path.startsWith('https:')),false);
 assert.equal(page.get('seguimiento').hidden,false);
 assert.equal(page.location.hash,'seguimiento');
 assert.equal(page.get('tracking-state').textContent,'En preparación');
 assert.equal(page.get('tracking-steps').find(n=>n['aria-current']==='step').textContent,'En preparación');
 fulfillmentStatus='ready_pickup';await page.get('tracking-refresh').fire('click');
 assert.equal(page.get('tracking-state').textContent,'Listo para recoger');
 assert.equal(page.get('tracking-directions').hidden,false);
 refundStatus='full';await page.get('tracking-refresh').fire('click');
 assert.equal(page.get('tracking-state').textContent,'Pago de prueba reembolsado.');
 assert.equal(page.get('tracking-directions').hidden,true);
 fulfillment='delivery';fulfillmentStatus='out_for_delivery';refundStatus='none';await page.get('tracking-refresh').fire('click');
 assert.equal(page.get('tracking-state').textContent,'En reparto');
 assert.equal(page.get('tracking-directions').hidden,true);
 const unconfigured=await pilotPage('store','',()=>({catalog,stripe:false}));
 assert.equal(unconfigured.get('pickup-directions').href,undefined);
 assert.equal(unconfigured.get('pickup-directions').hidden,true);
 assert.equal(unconfigured.get('pickup-map').hidden,true);
 const unsafe=await pilotPage('store','',()=>({catalog,pickupAddress:address,pickupMapEmbed:'https://example.com/maps/embed?pb=demo'}));
 assert.equal(unsafe.get('pickup-map').hidden,true);
 assert.equal(unsafe.get('pickup-directions').hidden,false);
 assert.equal(unconfigured.get('pickup-unavailable').hidden,false);
});

test('Caja: envía solo la siguiente etapa y no ofrece cambios para pedidos sin pago o reembolsados',async()=>{
 const folio='0ca84395-2222-4000-8888-0123456789ab',withoutPay='bc123456-2222-4000-8888-0123456789ab',refunded='ca123456-2222-4000-8888-0123456789ab',statuses=[];
 let order={folio,payment:'paid',fulfillmentStatus:'received',fulfillment:'pickup',source:'web',details:{lines:[{name:'Fresa y crema',quantity:1,unit:9500}]},total:9500,created:'2026-12-07T08:00:00Z'};
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[order,{...order,folio:withoutPay,payment:'unpaid',fulfillmentStatus:'awaiting_payment'},{...order,folio:refunded,refundStatus:'full'}]};
  if(path==='/api/operators/orders/'+folio+'/fulfillment'){
   assert.equal(options.method,'POST');const {status}=JSON.parse(options.body);statuses.push(status);order={...order,fulfillmentStatus:status};
   return {order};
  }
  throw Error('Solicitud inesperada');
 });
 const all=page.get('orders'),detail=page.get('order-detail');
 const buttonWith=text=>detail.find(node=>node.tagName==='button'&&node.textContent===text);
 await all.find(n=>n['aria-label']==='Ver pedido BC123456').fire('click');
 assert.equal(buttonWith('Marcar en preparación'),undefined);
 assert.equal(buttonWith('Imprimir comanda de cocina'),undefined);
 await all.find(n=>n['aria-label']==='Ver pedido CA123456').fire('click');
 assert.equal(buttonWith('Marcar en preparación'),undefined);
 assert.equal(buttonWith('Imprimir comanda de cocina'),undefined);
 await all.find(n=>n['aria-label']==='Ver pedido 0CA84395').fire('click');
 assert.ok(buttonWith('Imprimir comanda de cocina'));
 await buttonWith('Marcar en preparación').fire('click');
 await buttonWith('Marcar listo para recoger').fire('click');
 await buttonWith('Completar entrega').fire('click');
 assert.deepEqual(statuses,['preparing','ready_pickup','completed']);
 assert.equal(buttonWith('Completar entrega'),undefined);
 assert.match(detail.text().join(' '),/Completado/);
});
