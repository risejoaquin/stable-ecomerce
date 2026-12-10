import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {randomUUID,webcrypto} from 'node:crypto';
import {catalog,menuDisplay} from '../domain.mjs';

class Element {
 constructor(tag='div'){this.tagName=tag;this.children=[];this.handlers=new Map();this.value='';this.textContent='';this.dataset={};}
 append(...nodes){this.children.push(...nodes);if(this.tagName==='select'&&!this.value)this.value=nodes.find(n=>n.tagName==='option')?.value??'';}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}
 cloneNode(deep){const clone=new Element(this.tagName);clone.textContent=this.textContent;if(deep)clone.children=this.children.map(node=>node.cloneNode(true));return clone;}
 addEventListener(type,handler){this.handlers.set(type,handler);}
 setAttribute(name,value){this[name]=value;}
 getAttribute(name){return this[name]??null;}
 removeAttribute(name){delete this[name];}
 focus(options){this.focused=true;this.focusOptions=options;}
 showModal(){this.open=true;}
 close(){this.open=false;}
 async fire(type){return this.handlers.get(type)?.({currentTarget:this,submitter:this,preventDefault(){}});}
 text(){return [this.textContent,...this.children.flatMap(node=>node.text())].filter(Boolean);}
 find(predicate){return predicate(this)?this:this.children.map(node=>node.find(predicate)).find(Boolean);}
 contains(node){return node===this||this.children.some(child=>child.contains?.(node));}
}

test('POS: calibración y reimpresión solo abren el diálogo y conservan folio y totales',async()=>{
 const [html,js,css]=await Promise.all(['index.html','app.mjs','style.css'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 assert.match(css,/@media print\{[\s\S]*?body>#print-receipt:not\(\[hidden\]\)\{display:block!important;width:42mm/);
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id);
 const document={body:{dataset:{page:'pos'}},getElementById:get,createElement:tag=>new Element(tag)};
 const folio='0ca84395-2222-4000-8888-0123456789ab',orders=[],requests=[],sheets=[],events=new Map();
 let printerUnavailable=false;
 const window={addEventListener:(type,handler)=>events.set(type,handler),print(){
  const receipt=get('print-receipt');
  assert.equal(receipt.hidden,false);
  if(printerUnavailable)throw new Error('Diálogo no disponible');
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
 assert.ok(sheets[0].includes('|123456789012345678901234567890|'));
 assert.ok(sheets[0].includes('Canción · Café'));
 assert.ok(sheets[0].includes('Waffle de pollo con miel picante × 2'));
 assert.ok(sheets[0].includes('$210.50'));
 assert.ok(sheets[0].includes('FIN DE CALIBRACIÓN'));
 printerUnavailable=true;
 await get('print-calibration').fire('click');
 assert.match(get('print-status').textContent,/No se abrió el diálogo/);
 printerUnavailable=false;
 assert.equal(sheets.length,1);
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
 assert.match(sheets[2].join(' '),/TICKET · COPIA/);
 assert.deepEqual(sheets[2].slice(2),sheets[1].slice(2));
 assert.equal(requests.filter(([path,m])=>path==='/api/operators/sales'&&m==='POST').length,1);
});

async function pilotPage(page,search,read,extras={}){
 const [html,js]=await Promise.all(['index.html','app.mjs'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id),document={body:{dataset:{page}},getElementById:get,createElement:tag=>new Element(tag),...extras.document};
 const requests=[],location={search,assign(url){this.destination=url;}};
 const fetch=async(path,options)=>{
  requests.push(path);const data=await read(path,options);
  return data?.httpError?{ok:false,status:data.httpError,json:async()=>({error:data.error,code:data.code})}:{ok:true,json:async()=>data};
 };
 await runInNewContext('(async()=>{"use strict";\n'+js+'\n})()',{
  document,window:{addEventListener(){},...extras.window},fetch,location,URL,URLSearchParams,TextEncoder,crypto:{randomUUID,subtle:webcrypto.subtle}
 },{filename:'public/app.mjs'});
 await new Promise(setImmediate);
 return {get,requests,location,document};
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
 assert.equal(page.get('tracking-state').textContent,'Pago simulado reembolsado.');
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

test('Inventario: captura entrada con idempotencia y edita receta sin modificar existencias',async()=>{
 const data={ingredients:[{id:'harina',name:'Harina',unit:'g',quantity:0}],products:[{id:'fresa',name:'Fresa y crema',title:'Waffle de Fresa',available:null,recipe:[]}],movements:[]};
 const moves=[];let savedRecipe;
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[]};
  if(path==='/api/operators/inventory')return data;
  if(path==='/api/operators/inventory/movements'){
   const body=JSON.parse(options.body);moves.push(body);
   if(moves.length===1)return {httpError:502,error:'Reintenta.'};
   data.ingredients[0].quantity=1500;
   data.movements.push({ingredientId:'harina',delta:1500,kind:'receipt',created:'2026-12-07T08:00:00Z'});
   return {inventory:data};
  }
  if(path==='/api/operators/inventory/recipes/fresa'){
   savedRecipe=JSON.parse(options.body);data.products[0].recipe=savedRecipe.ingredients;data.products[0].available=15;
   return {inventory:data};
  }
  throw Error('Solicitud inesperada');
 });
 const {get}=page;
 await get('view-inventory').fire('click');await new Promise(setImmediate);
 assert.equal(get('inventory').hidden,false);assert.equal(get('panel-pos').hidden,true);
 assert.match(get('stock-list').text().join(' '),/Harina.*0 g/);
 get('movement-kind').value='adjustment';get('movement-quantity').value='-50';await get('movement-form').fire('submit');
 assert.equal(moves.length,0);
 get('movement-kind').value='receipt';get('movement-quantity').value='1500';await get('movement-form').fire('submit');await get('movement-form').fire('submit');
 assert.equal(moves.length,2);assert.equal(moves[0].requestId,moves[1].requestId);
 assert.equal(moves[1].quantity,1500);assert.match(get('movement-list').text().join(' '),/Entrada · Harina/);
 get('recipe-quantity').value='100';await get('recipe-add').fire('click');await get('recipe-form').fire('submit');
 assert.deepEqual(savedRecipe,{ingredients:[{ingredientId:'harina',quantity:100}]});
 assert.match(get('recipe-availability').textContent,/Piezas con existencias actuales: 15/);
 assert.equal(data.ingredients[0].quantity,1500);
});

test('Cocina: retiene falta de stock, excluye sin pago y habilita avance después de reintento',async()=>{
 const folio='0ca84395-2222-4000-8888-0123456789ab',withoutPay='bc123456-2222-4000-8888-0123456789ab';
 let order={folio,payment:'paid',fulfillmentStatus:'received',fulfillment:'delivery',source:'web',inventoryStatus:'hold',details:{lines:[{name:'Fresa',quantity:2}]},total:23000,created:'2026-12-07T08:00:00Z'};
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[order,{...order,folio:withoutPay,payment:'unpaid',fulfillmentStatus:'awaiting_payment'}]};
  if(path==='/api/operators/orders/'+folio+'/inventory/retry'){
   assert.equal(options.method,'POST');order={...order,inventoryStatus:'deducted'};return {order};
  }
  throw Error('Solicitud inesperada');
 });
 await page.get('view-kitchen').fire('click');
 const kitchen=page.get('kitchen-list');
 assert.doesNotMatch(kitchen.text().join(' '),/BC123456|Empezar a preparar/);
 assert.match(kitchen.text().join(' '),/Retenido.*2 × Fresa/);
 await kitchen.find(n=>n.textContent==='Reintentar descuento de inventario').fire('click');
 assert.match(kitchen.text().join(' '),/Empezar a preparar/);
 assert.equal(kitchen.find(n=>n.textContent==='Empezar a preparar').className,'btn');
 assert.equal(kitchen.find(n=>n.textContent==='Imprimir comanda').className,'outline');
 assert.equal(kitchen.find(n=>n.textContent==='Ver en pedidos').className,'text-action');
 assert.doesNotMatch(kitchen.text().join(' '),/Retenido/);
});

test('Menú: stock cero deshabilita compra, pero sin receta mantiene venta de piloto',async()=>{
 const page=await pilotPage('store','',()=>({catalog:[{...catalog[0],available:0},{...catalog[1],available:null}],stripe:true}));
 const cards=page.get('products').children;
 assert.match(cards[0].text().join(' '),/Agotado/);
 assert.equal(cards[0].find(n=>n.textContent==='Agregar al carrito').disabled,true);
 assert.equal(cards[1].find(n=>n.textContent==='Agregar al carrito').disabled,false);
});

test('Tienda pausada: conserva el carrito visible pero no permite iniciar checkout',async()=>{
 const page=await pilotPage('store','',()=>({catalog,stripe:true,ordersOpen:false}));
 await page.get('products').children[0].find(n=>n.textContent==='Agregar al carrito').fire('click');
 assert.equal(page.get('shop-paused').hidden,false);
 assert.equal(page.get('checkout').disabled,true);
 assert.match(page.get('lines').text().join(' '),/Fresa/);
});

test('Caja: el operador puede pausar la web y ver el efectivo registrado',async()=>{
 let open=true,mayPause=false,confirmed=0;
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[]};
  if(path==='/api/operators/cash-summary')return {sales:2,totalCents:19000};
  if(path==='/api/operators/shop'){if(options?.method==='POST')open=JSON.parse(options.body).ordersOpen;return {ordersOpen:open,channels:['web','instagram']};}
  throw Error('Solicitud inesperada');
 },{window:{confirm(note){assert.match(note,/Los pedidos que ya entraron/);confirmed++;return mayPause;}}});
 assert.equal(page.get('shop-toggle').textContent,'Pausar pedidos en web e Instagram');
 assert.match(page.get('cash-today').textContent,/190\.00.*2 ventas/);
 await page.get('shop-toggle').fire('click');
 assert.equal(open,true);assert.equal(confirmed,1);
 mayPause=true;await page.get('shop-toggle').fire('click');
 assert.equal(open,false);
 assert.equal(page.get('shop-toggle').textContent,'Reanudar pedidos en web e Instagram');
 assert.match(page.get('shop-status').textContent,/Los anteriores se siguen atendiendo/);
 await page.get('shop-toggle').fire('click');
 assert.equal(open,true);assert.equal(confirmed,2);
});

test('Menú de Caja cambia precio y agotado manual y actualiza el selector de venta',async()=>{
 let edited;
 const rows=catalog.map(p=>({...p,revision:0,available:null,paused:false}));
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog'||path==='/api/operators/menu')return {catalog:rows,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[]};
  if(path==='/api/operators/menu/fresa'){
   edited=JSON.parse(options.body);Object.assign(rows[0],edited,{available:0,revision:1});
   return {catalog:rows};
  }
  throw Error('Solicitud inesperada');
 });
 await page.get('view-menu').fire('click');await new Promise(setImmediate);
 assert.equal(page.get('operator-menu').hidden,false);
 const list=page.get('operator-menu-list'),view=list.children[0];
 assert.equal(list.find(n=>n.tagName==='form'),undefined);
 assert.match(view.text().join(' '),/95\.00.*Disponible/);
 const edit=view.find(n=>n.textContent==='Editar');await edit.fire('click');
 assert.equal(edit['aria-expanded'],'true');
 const form=view.find(n=>n.tagName==='form');
 form.find(n=>n.type==='number').value='112.50';form.find(n=>n.type==='checkbox').checked=true;
 await form.fire('submit');
 assert.equal(list.find(n=>n.tagName==='form'),undefined);
 assert.deepEqual(edited,{cents:11250,paused:true,revision:0});
 assert.match(page.get('operator-menu-message').textContent,/Menú actualizado/);
 assert.equal(page.get('pos-item').children[0].disabled,true);
 assert.match(page.get('pos-item').children[0].textContent,/112.50.*Agotado/);
});

test('Carrito: dibuja iconos con contraste, controla el límite y quita la última pieza',async()=>{
 const css=await readFile(new URL('../public/style.css',import.meta.url),'utf8');
 assert.match(css,/#lines \.cart-qty-button\{[^}]*width:44px;height:44px;[^}]*background:#fff;color:var\(--ink\)/);
 assert.match(css,/\.cart-qty-icon\.plus::after\{transform:[^}]*rotate\(90deg\)/);
 const page=await pilotPage('store','',()=>({catalog:[{...catalog[0],available:2}],stripe:true}));
 const cart=page.get('lines'),add=()=>cart.find(n=>n['aria-label']==='Agregar Fresa y crema'),
  remove=()=>cart.find(n=>n['aria-label']==='Quitar Fresa y crema'),
  reduce=()=>cart.find(n=>n['aria-label']==='Reducir Fresa y crema');
 await page.get('products').find(n=>n.textContent==='Agregar al carrito').fire('click');
 assert.equal(remove().children[0].className,'cart-qty-icon minus');
 assert.equal(add().children[0].className,'cart-qty-icon plus');
 assert.equal(add().children[0]['aria-hidden'],'true');
 await add().fire('click');
 assert.equal(add().disabled,true);assert.equal(reduce().focused,true);assert.match(cart.text().join(' '),/190\.00/);
 await reduce().fire('click');
 assert.equal(add().disabled,false);assert.match(cart.text().join(' '),/95\.00/);
 await remove().fire('click');
 assert.equal(page.get('count').textContent,0);assert.equal(page.get('checkout').disabled,true);
 assert.match(cart.text().join(' '),/Tu carrito está vacío/);assert.equal(cart.focused,true);
});

test('Tienda: si falla actualizar un precio, reintentar actualización nunca abre Checkout',async()=>{
 let catalogs=0;const attempts=[];
 const page=await pilotPage('store','',(path,options)=>{
  if(path==='/api/catalog'){
   catalogs++;
   if(catalogs===2)return {httpError:503,error:'Temporal'};
   return {catalog:[{...catalog[0],cents:catalogs===1?9500:11000}],stripe:true};
  }
  if(path==='/api/checkout'){
   attempts.push(JSON.parse(options.body));
   if(attempts.length===1)return {httpError:409,code:'menu_price_changed',error:'El precio cambió.'};
   return {folio:randomUUID(),url:'https://checkout.stripe.com/c/pay/cs_test_fixture'};
  }
  throw Error('Solicitud inesperada');
 });
 await page.get('products').find(n=>n.textContent==='Agregar al carrito').fire('click');
 page.get('mode').value='pickup';page.get('customer').value='Prueba';
 await page.get('order').fire('submit');
 assert.equal(attempts.length,1);assert.equal(attempts[0].expectedUnits.fresa,9500);
 assert.equal(page.get('checkout').textContent,'Actualizar menú');assert.equal(page.get('checkout').formNoValidate,true);
 assert.equal(page.location.destination,undefined);assert.equal(page.get('count').textContent,1);
 await page.get('order').fire('submit');
 assert.equal(attempts.length,1);assert.equal(page.get('checkout').textContent,'Continuar con Stripe');
 assert.match(page.get('totals').text().join(' '),/110\.00/);
 await page.get('order').fire('submit');
 assert.equal(attempts.length,2);assert.equal(attempts[1].expectedUnits.fresa,11000);
 assert.equal(page.location.destination,'https://checkout.stripe.com/c/pay/cs_test_fixture');
});

test('Carrito estrecho: controles de 44px y entrega de $40 solo con domicilio',async()=>{
 const css=await readFile(new URL('../public/style.css',import.meta.url),'utf8');
 assert.match(css,/@media\(max-width:390px\)\{\s*#lines \.cart-line\{grid-template-columns:minmax\(0,1fr\) auto/);
 assert.match(css,/#lines \.cart-line>span\{grid-column:1\/-1\}/);
 assert.match(css,/#order input,#order select\{font-size:1rem\}/);
 const page=await pilotPage('store','',()=>({catalog,stripe:true,pickupAddress:'Punto de prueba'}));
 const mode=page.get('mode'),order=page.get('order'),address=page.get('address'),line=page.get('lines');
 mode.value='pickup';
 await page.get('products').find(n=>n.textContent==='Agregar al carrito').fire('click');
 await line.find(n=>n['aria-label']==='Agregar Fresa y crema').fire('click');
 const amounts=()=>page.get('totals').children.map(r=>r.children[1].textContent);
 assert.deepEqual(amounts(),['$190.00','$0.00','$190.00']);
 assert.equal(page.get('pickup-checkout').hidden,false);
 assert.equal(page.get('address-label').hidden,true);
 mode.value='delivery';await order.fire('input');
 assert.deepEqual(amounts(),['$190.00','$40.00','$230.00']);
 assert.equal(page.get('cart-link-total').textContent,'$230.00');
 assert.equal(page.get('cart-link-total').hidden,false);
 assert.equal(address.required,true);
 assert.equal(page.get('pickup-checkout').hidden,true);
 mode.value='pickup';await order.fire('input');
 assert.deepEqual(amounts(),['$190.00','$0.00','$190.00']);
 assert.equal(address.required,false);
 assert.equal(page.get('count').textContent,2);
});

test('Tienda: congela los controles mientras crea Checkout y los recupera si falla la red',async()=>{
 let checkoutCall,release,begin;
 const started=new Promise(r=>{begin=r;});
 const page=await pilotPage('store','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/checkout'){
   checkoutCall=JSON.parse(options.body);begin();
   return new Promise(r=>{release=r;});
  }
  throw Error('Solicitud inesperada');
 });
 const add=page.get('products').find(n=>n.textContent==='Agregar al carrito');
 const line=page.get('lines'),plus=()=>line.find(n=>n['aria-label']==='Agregar Fresa y crema');
 const mode=page.get('mode'),form=page.get('order');mode.value='pickup';
 await add.fire('click');
 page.get('customer').value='Prueba';
 const pending=form.fire('submit');
 await started;
 assert.equal(add.disabled,true);
 assert.equal(plus().disabled,true);
 assert.equal(mode.disabled,true);
 assert.equal(page.get('customer').disabled,true);
 assert.equal(page.get('checkout').textContent,'Preparando el pago…');
 await add.fire('click');await plus().fire('click');await form.fire('submit');
 assert.equal(page.get('count').textContent,1);
 assert.deepEqual(checkoutCall.items,[{id:'fresa',quantity:1}]);
 assert.equal(page.requests.filter(p=>p==='/api/checkout').length,1);
 release({httpError:503,error:'No se pudo abrir Stripe.'});await pending;
 assert.equal(mode.disabled,false);assert.equal(add.disabled,false);assert.equal(plus().disabled,false);
 assert.equal(page.get('count').textContent,1);assert.equal(page.location.destination,undefined);
});

test('Cocina refresca las comandas visibles sin imprimir y se detiene al salir',async()=>{
 const timers=new Map();let token=0,checks=0,prints=0,orders=[];
 const f=await pilotPage('pos','',(path,options)=>{
  assert.equal(options.method,'GET');
  if(path==='/api/catalog')return {catalog,stripe:false};
  if(path==='/api/operators/orders'){checks++;return {orders};}
  return {authenticated:true};
 },{window:{setTimeout(fn,ms){if(ms!==15000)return 'other-monitor';assert.equal(ms,15000);timers.set(++token,fn);return token;},clearTimeout(id){timers.delete(id);},print(){prints++;}}});
 assert.equal(checks,1);assert.equal(timers.size,0);
 await f.get('view-kitchen').fire('click');
 await new Promise(setImmediate);
 assert.equal(timers.size,1);assert.equal(checks,2);
 const next=async()=>{const [id,fn]=[...timers][0];timers.delete(id);await fn();};
 orders=[{folio:'23b033dc-d440-4c7b-bf0e-3fdb532f71c9',source:'web',payment:'paid',fulfillmentStatus:'received',fulfillment:'pickup',refundStatus:'none',details:{lines:[{quantity:1,name:'Fresa y crema'}]}}];
 await next();
 assert.equal(checks,3);assert.equal(prints,0);assert.equal(timers.size,1);
 assert.match(f.get('kitchen-sync').textContent,/Última actualización: /);
 assert.match(f.get('kitchen-list').text().join(' '),/Fresa y crema/);
 const grid=f.get('kitchen-list').children[0];
 await next();assert.equal(checks,4);assert.equal(f.get('kitchen-list').children[0],grid);
 await f.get('view-pos').fire('click');
 assert.equal(timers.size,0);
});

test('Cocina reanuda al volver a la pestaña, conserva la cola sin red y limpia al expirar sesión',async()=>{
 const timers=new Map(),listeners=new Map();let token=0,checks=0,response;
 const orders=[{folio:'23b033dc-d440-4c7b-bf0e-3fdb532f71c9',source:'web',payment:'paid',fulfillmentStatus:'received',fulfillment:'pickup',refundStatus:'none',details:{lines:[{quantity:1,name:'Fresa y crema'}]}}];
 const f=await pilotPage('pos','',(path,options)=>{
  assert.equal(options.method,'GET');
  if(path==='/api/catalog')return {catalog,stripe:false};
  if(path==='/api/operators/orders'){checks++;return response??{orders};}
  return {authenticated:true};
 },{document:{hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn)},window:{
  setTimeout(fn,ms){if(ms!==15000)return 'other-monitor';timers.set(++token,fn);return token;},clearTimeout(id){timers.delete(id);}
 }});
 const visibility=async hidden=>{f.document.hidden=hidden;listeners.get('visibilitychange')();await new Promise(setImmediate);};
 await f.get('view-kitchen').fire('click');
 assert.equal(timers.size,1);assert.equal(checks,2);
 await visibility(true);
 assert.equal(timers.size,0);assert.equal(checks,2);
 response={httpError:503,error:'Sin conexión'};
 await visibility(false);
 assert.equal(checks,3);assert.equal(timers.size,1);
 assert.match(f.get('kitchen-message').textContent,/Se conservan los últimos pedidos/);
 assert.match(f.get('kitchen-list').text().join(' '),/Fresa y crema/);
 const tick=async()=>{const [id,fn]=[...timers][0];timers.delete(id);await fn();};
 response=null;await tick();
 assert.equal(checks,4);assert.equal(f.get('kitchen-message').textContent,'Cola actualizada.');
 response={httpError:401,error:'Sesión expirada'};await tick();
 assert.equal(checks,5);assert.equal(timers.size,0);assert.equal(f.get('operator-panel').hidden,true);
 assert.doesNotMatch(f.get('kitchen-list').text().join(' '),/Fresa y crema/);
});

test('Caja: ante una confirmación interrumpida reintenta la misma venta antes de permitir cambios',async()=>{
 const attempts=[],folio=randomUUID();
 const p=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:false};
  if(path==='/api/operators/orders')return {orders:[]};
  if(path==='/api/operators/sales'){
   attempts.push(JSON.parse(options.body));
   if(attempts.length===1)throw Error('Conexión perdida tras guardar');
   return {folio,source:'pos',payment:'cash',fulfillment:'pickup',created:'2026-12-07T08:00:00Z',total:9500,details:{lines:[{name:'Fresa y crema',quantity:1,unit:9500}],cash:10000,change:500}};
  }
  return {authenticated:true};
 });
 p.get('pos-item').value='fresa';p.get('pos-qty').value='1';await p.get('add-pos').fire('click');
 p.get('cash').value='100';await p.get('cash').fire('input');
 await p.get('cashier').fire('submit');
 assert.equal(p.get('save-sale').textContent,'Reintentar la misma venta');
 assert.equal(p.get('save-sale').disabled,false);
 assert.equal(p.get('cash').disabled,true);
 assert.equal(p.get('add-pos').disabled,true);
 p.get('cash').value='200';await p.get('cash').fire('input');await p.get('add-pos').fire('click');
 await p.get('cashier').fire('submit');
 assert.deepEqual(attempts[0],attempts[1]);
 assert.equal(attempts[1].cash,10000);
 assert.equal(p.get('cash').disabled,false);
 assert.match(p.get('ticket').text().join(' '),new RegExp(folio.slice(0,8).toUpperCase()));
});

test('Cocina separa por preparar, listos y retenidos, sin mostrar pedidos pendientes de pago',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/<button[^>]*id="view-cash-register"[^>]*\bhidden\b/);
 const order=(id,overrides)=>({folio:id.padEnd(36,'0'),source:'web',payment:'paid',fulfillment:'pickup',fulfillmentStatus:'received',details:{lines:[{name:'Waffle',quantity:1}]},...overrides});
 const orders=[
  order('paid-web',{details:{lines:[{name:'Waffle de fresa',quantity:2}]}}),
  order('paid-pos',{source:'pos',payment:'cash',fulfillmentStatus:'ready_pickup'}),
  order('paid-hold',{inventoryStatus:'hold'}),
  order('owl',{payment:'unpaid',details:{lines:[{name:'Pendiente no mostrar',quantity:1}]}}),
  order('done',{fulfillmentStatus:'completed',details:{lines:[{name:'Completado no mostrar',quantity:1}]}}),
 ];
 const page=await pilotPage('pos','',path=>path==='/api/catalog'?{catalog}:path==='/api/operators/orders'?{orders}:{authenticated:true});
 const list=page.get('kitchen-list');
 assert.deepEqual(list.children.map(s=>s.children[0].textContent),['Por preparar (1)','Listos o en reparto (1)','Revisar inventario (1)']);
 assert.match(list.children[0].text().join(' '),/Pagado en línea.*2 × Waffle de fresa/);
 assert.match(list.children[1].text().join(' '),/Pagado en efectivo.*Listo para recoger/);
 assert.match(list.children[2].text().join(' '),/Retenido\. Faltan ingredientes/);
 assert.doesNotMatch(list.text().join(' '),/no mostrar/);
});

test('Caja ofrece botones directos, respeta disponibilidad y prepara el cambio sin enviar una venta',async()=>{
 const page=await pilotPage('pos','',(path)=>path==='/api/catalog'?
  {catalog:[{...catalog[0],available:2},{...catalog[1],available:0}]}:path==='/api/operators/orders'?{orders:[]}:{authenticated:true});
 const [first,second]=page.get('pos-quick').children;
 assert.equal(first.disabled,false);assert.equal(second.disabled,true);
 assert.equal(first.getAttribute('aria-label'),'Agregar una pieza de Fresa y crema');
 assert.match(second.text().join(' '),/Agotado/);
 await first.fire('click');await first.fire('click');await first.fire('click');
 assert.equal(first,page.get('pos-quick').children[0]);assert.equal(first.disabled,true);
 assert.match(first.text().join(' '),/2 en esta venta/);
 page.get('cash').value='200';await page.get('cash').fire('input');
 assert.match(page.get('pos-total').text().join(' '),/190\.00.*Cambio estimado.*10\.00/);
 assert.equal(page.get('save-sale').disabled,false);
 assert.ok(!page.requests.includes('/api/operators/sales'));
});

test('Tienda muestra fotos locales disponibles y usa ilustración para waffles sin foto',async()=>{
 const [html,css]=await Promise.all(['index.html','style.css'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 assert.match(html,/<div class="hero-brand"><img[^>]*src="\/brand\/garden-waffles\.png"/);
 assert.match(html,/Fotos ilustrativas/);
 assert.match(css,/\.hero-brand-mark\{[^}]*mix-blend-mode:multiply/);
 const photos=[
  {url:'/brand/fresa-y-crema.webp',alt:'Waffle con fresas y crema'},
  {url:'/brand/chicken-spicy-honey.webp',alt:'Waffle con pollo crujiente y miel picante'}
 ];
 const page=await pilotPage('store','',()=>({catalog:catalog.map((p,i)=>({...p,...menuDisplay(p),...(photos[i]?{photo:photos[i]}:{})})),stripe:false}));
 const cards=page.get('products').children,images=cards.map(card=>card.find(n=>n.tagName==='img')).filter(Boolean);
 assert.equal(cards.length,6);
 assert.equal(cards[2].find(n=>n.tagName==='img'),undefined);
 assert.match(cards[2].text().join(' '),/Pollo BBQ.*105\.00/);
 assert.deepEqual(images.map(i=>i.src),['/brand/fresa-y-crema.webp','/brand/chicken-spicy-honey.webp']);
 assert.match(images[0].alt,/fresas y crema/);
 assert.match(images[1].alt,/pollo crujiente/);
 for(const image of images){
  assert.equal(image.width,800);assert.equal(image.height,600);
  const bytes=await readFile(new URL('../public'+image.src,import.meta.url));assert.equal(bytes.toString('ascii',8,12),'WEBP');
 }
 const original=await readFile(new URL('../public/brand/garden-waffles.png',import.meta.url));
 assert.equal(original.toString('ascii',1,4),'PNG');
});

test('Tienda y Caja usan textos de la operación sin ocultar que no hay cobros reales',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/\b(?:prueba[s]?|piloto)\b/i);
 assert.match(html,/Los cobros reales aún no están habilitados/);
 assert.match(html,/Calibrar POS-58/);
});

test('Caja distingue conector y estado del ticket y no abre el diálogo al guardar una venta',async()=>{
 const [html,js]=await Promise.all(['index.html','app.mjs'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id);
 const document={body:{dataset:{page:'pos'}},getElementById:get,createElement:tag=>new Element(tag)};
 const folio='0ca84395-2222-4000-8888-0123456789ab',orders=[];
 const turn=()=>new Promise(setImmediate);
 let connection='offline',state=null,prints=0,saveHits=0,manualHits=0;
 const fetch=async (path,options)=>{
  let data={authenticated:true};
  if(path==='/api/catalog')data={catalog,stripe:false};
  if(path==='/api/operators/orders')data={orders};
  if(path.startsWith('/api/operators/printing'))data={connection,state};
  if(path==='/api/operators/sales'){
   ++saveHits;state='queued';
   data={folio,source:'pos',payment:'cash',fulfillment:'pickup',created:'2026-12-07T08:00:00Z',total:9500,printStatus:state,printerConnection:connection,details:{lines:[{name:'Fresa y crema',quantity:1,unit:9500}],cash:10000,change:500}};
   orders.push(data);
  }
  if(path==='/api/operators/orders/'+folio+'/print-manual'){
   ++manualHits;data={ok:true,printStatus:'spooled'};
  }
  return {ok:true,json:async()=>data};
 };
 let timers=new Map(), n=0;
 const window={addEventListener(){},print(){prints++;},confirm(){return false;},
  setTimeout(fn,ms){timers.set(++n,{fn,ms});return n;},clearTimeout(id){timers.delete(id);}};
 await runInNewContext('(async()=>{"use strict";\n'+js+'\n})()',{
  document,window,fetch,location:{search:''},URLSearchParams,crypto:{randomUUID}
 });
 await turn();
 assert.match(get('printer-connection').textContent,/sin conexión/);
 get('pos-item').value='fresa';get('pos-qty').value='1';await get('add-pos').fire('click');
 get('cash').value='100';await get('cash').fire('input');await get('cashier').fire('submit');await turn();
 assert.match(get('receipt-queue-status').textContent,/pendiente/);
 assert.equal(saveHits,1);assert.equal(prints,0);
 connection='connected';state='spooled';
 const [id,timer]=[...timers].find(([,x])=>x.ms===5000);
 timers.delete(id);await timer.fn();await turn();
 assert.match(get('printer-connection').textContent,/Windows conectado/);
 assert.match(get('receipt-queue-status').textContent,/Enviado a Windows/);
 await get('ticket').find(n=>n.textContent==='Imprimir ticket').fire('click');
 assert.equal(manualHits,1);assert.equal(prints,0);
});

test('Tienda: efectivo es optativo; un extra no inicia pedido sin waffle y domicilio conserva folio',async()=>{
 const folio=randomUUID(),extras={id:'item_prueba',name:'Chispas',title:'Chispas',cents:1300,kind:'topping'};
 let request;
 const p=await pilotPage('store','',(path,options)=>{
  if(path==='/api/catalog')return {catalog:[{...catalog[0],kind:'waffle'},extras],stripe:false,webCash:true,deliveryFee:4000};
  if(path==='/api/checkout'){request=JSON.parse(options.body);return {folio,total:14800,payment:'cash',checkoutStatus:'cash_due'};}
  if(path==='/api/status/'+folio)return {folio,total:14800,payment:'cash',checkoutStatus:'cash_due',fulfillment:'delivery',fulfillmentStatus:'received'};
  throw Error('Solicitud inesperada');
 });
 assert.equal(p.get('payment-choice').hidden,false);
 const cards=p.get('products').children;
 await cards[1].find(n=>n.textContent==='Agregar al carrito').fire('click');
 assert.equal(p.get('checkout').disabled,true);
 await cards[0].find(n=>n.textContent==='Elegir toppings').fire('click');
 assert.equal(p.get('topping-dialog').open,true);
 assert.equal(p.get('topping-save').disabled,false);
 p.get('topping-save').onclick();
 p.get('mode').value='delivery';p.get('customer').value='QA';p.get('address').value='Dirección ficticia';
 await p.get('order').fire('input');
 assert.match(p.get('totals').text().join(' '),/Total \$148\.00/);
 await p.get('order').fire('submit');
 assert.equal(request.paymentMethod,'cash');assert.equal(request.mode,'delivery');
 assert.equal(request.expectedUnits.item_prueba,1300);
 assert.match(p.get('web-message').textContent,/Efectivo por cobrar.*Folio/);
 assert.equal(p.location.destination,undefined);
});

test('Pedidos: diálogo accesible, escape devuelve el foco y no desplaza el listado',async()=>{
 const order={folio:'0ca84395-2222-4000-8888-0123456789ab',source:'web',payment:'paid',fulfillment:'pickup',fulfillmentStatus:'received',total:9500,details:{lines:[]},created:'2026-12-07T08:00:00Z'};
 const [html,css]=await Promise.all(['index.html','style.css'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 assert.match(html,/<dialog id="order-detail"[^>]+aria-labelledby="order-detail-title"/);
 assert.match(css,/#order-detail\{[^}]+max-height:[^}]+overflow:auto/);
 const page=await pilotPage('pos','',path=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[order]};
  throw Error('Solicitud inesperada');
 });
 await page.get('view-crm').fire('click');
 const opener=page.get('orders').find(n=>n['aria-label']==='Ver pedido 0CA84395'),detail=page.get('order-detail');
 assert.equal(opener['aria-haspopup'],'dialog');
 await opener.fire('click');
 assert.equal(detail.open,true);assert.equal(detail.hidden,false);
 const titled=detail.find(n=>n.id==='order-detail-title'),close=detail.find(n=>n['aria-label']==='Cerrar detalle del pedido');
 assert.equal(titled.textContent,'Pedido 0CA84395');
 assert.equal(close.focusOptions.preventScroll,true);
 await detail.fire('cancel');
 assert.equal(detail.open,false);assert.equal(detail.hidden,true);
 assert.equal(opener.focusOptions.preventScroll,true);
});

test('Menú: agregar producto abre un solo formulario y permite dar de alta un extra',async()=>{
 const rows=catalog.map(p=>({...p,revision:0,available:null}));
 let added;
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog'||path==='/api/operators/menu')return {catalog:rows,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[]};
  if(/^\/api\/operators\/menu\/item_[a-f0-9]{24}$/.test(path)){
   added=JSON.parse(options.body);
   return {catalog:[...rows,{id:path.split('/').at(-1),...added.details,cents:added.cents,available:null}]};
  }
  throw Error('Solicitud inesperada');
 });
 await page.get('view-menu').fire('click');await new Promise(setImmediate);
 const list=page.get('operator-menu-list'),add=page.get('operator-menu-add'),first=list.children[0];
 await first.find(n=>n.textContent==='Editar').fire('click');
 assert.notEqual(first.find(n=>n.tagName==='form'),undefined);
 await add.fire('click');
 assert.equal(first.find(n=>n.tagName==='form'),undefined);
 const draft=page.get('operator-menu-new').find(n=>n.tagName==='form');
 draft.find(n=>n.tagName==='input'&&n.required&&n.type!=='number').value='Extra de prueba';
 draft.find(n=>n.tagName==='input'&&n.type==='number').value='12.50';
 draft.find(n=>n.tagName==='select').value='topping';
 await draft.fire('submit');
 assert.equal(added.create,true);assert.equal(added.details.kind,'topping');assert.equal(added.cents,1250);
 assert.equal(page.get('operator-menu-new').hidden,true);
 assert.match(list.text().join(' '),/Extra de prueba.*Extra · \$12\.50/);
});

test('Instagram: separa efectivo por cobrar de histórico impago y reserva la comanda manual',async()=>{
 const folio='0ca84395-2222-4000-8888-0123456789ab',old='bc123456-2222-4000-8888-0123456789ab';
 const data={folio,source:'instagram',payment:'cash',checkoutStatus:'cash_due',fulfillment:'pickup',fulfillmentStatus:'ready_pickup',total:9500,details:{lines:[{name:'Waffle de prueba',quantity:1,unit:9500}]},created:'2026-12-07T08:00:00Z'};
 const requests=[],printed=[];let page,blocked=true;
 page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog,stripe:true};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders')return {orders:[data,{...data,folio:old,payment:'unpaid',checkoutStatus:undefined,fulfillmentStatus:'awaiting_payment'}]};
  if(path==='/api/operators/orders/'+folio+'/print-manual'){
   requests.push(options.method);return blocked?{httpError:409,error:'Impresión Instagram de prueba desactivada.',code:'instagram_print_qa_disabled'}:{printStatus:'queued'};
  }
  throw Error('Solicitud inesperada');
 },{window:{print(){printed.push(page.get('print-receipt').text().join(' '));}}});
 await page.get('view-crm').fire('click');
 const orders=page.get('orders'),detail=page.get('order-detail');
 await orders.find(n=>n['aria-label']==='Ver pedido BC123456').fire('click');
 assert.equal(detail.find(n=>n.textContent==='Imprimir comanda de cocina'),undefined);
 await detail.fire('cancel');
 const filter=page.get('crm-pay');filter.value='cash_due';await filter.fire('input');
 assert.equal(orders.find(n=>n['aria-label']==='Ver pedido BC123456'),undefined);
 await orders.find(n=>n['aria-label']==='Ver pedido 0CA84395').fire('click');
 assert.match(detail.text().join(' '),/Efectivo por cobrar/);
 await detail.find(n=>n.textContent==='Imprimir comanda de cocina').fire('click');
 assert.deepEqual(requests,['POST']);assert.equal(printed.length,0);
 assert.match(page.get('crm-message').textContent,/desactivada/);
 blocked=false;await detail.find(n=>n.textContent==='Imprimir comanda de cocina').fire('click');
 assert.deepEqual(requests,['POST','POST']);
 assert.match(printed[0],/COMANDA PRUEBA · INSTAGRAM · NO PREPARAR/);
});

test('Transferencia de Instagram: retiene cocina e impresión y solo aprueba abono bancario cotejado',async()=>{
 const folio='59e4c476-1100-4000-8888-0123456789ab',pending={folio,total:9500,source:'instagram',payment:'paid',paymentMethod:'transfer',fulfillment:'pickup',fulfillmentStatus:'received',inventoryStatus:'hold',created:'2026-12-07T08:00:00Z',details:{lines:[{name:'Fresa',quantity:1,unit:9500}]},transferReview:{status:'pendingReview',hasReceipt:true,receiptVersion:'private-version-a'}};
 const decisions=[];let fail=true,order=pending;
 const page=await pilotPage('pos','',(path,args)=>{
  if(path==='/api/catalog')return {catalog};
  if(path==='/api/operators/orders')return {orders:[order]};
  if(path.endsWith('/transfer-review')){
   const body=JSON.parse(args.body);decisions.push(body);
   if(fail){fail=false;return {httpError:502};}
   order={...order,inventoryStatus:'deducted',transferReview:{status:'approved',hasReceipt:true}};
   return {order};
  }
  return {authenticated:true};
 },{window:{confirm:()=>true}});
 const detail=page.get('order-detail'),find=text=>detail.find(n=>n.textContent===text);
 await page.get('orders').find(n=>n.textContent==='Ver pedido').fire('click');
 assert.match(detail.text().join(' '),/confirma el abono real/i);
 assert.equal(find('Marcar en preparación'),undefined);assert.equal(find('Imprimir comanda de cocina'),undefined);
 assert.equal(find('Reintentar descuento de inventario'),undefined);
 assert.equal(detail.find(n=>n.tagName==='img'),undefined);
 await find('Mostrar comprobante').fire('click');
 assert.equal(detail.find(n=>n.tagName==='img').src,'/api/operators/orders/'+folio+'/transfer-receipt?version=private-version-a');
 await find('Confirmar transferencia').fire('click');assert.equal(decisions.length,0);
 detail.find(n=>n.placeholder==='0.00').value='95.00';await find('Confirmar transferencia').fire('click');assert.equal(decisions.length,0);
 detail.find(n=>n.placeholder==='Referencia del abono').value='MOVIMIENTO-SINTETICO-001';
 await find('Confirmar transferencia').fire('click');assert.equal(decisions.length,1);
 await find('Confirmar transferencia').fire('click');assert.equal(decisions.length,2);
 assert.deepEqual(decisions[0],decisions[1]);assert.equal(decisions[0].creditedAmountCents,9500);
 assert.equal(decisions[0].receiptVersion,'private-version-a');
 assert.ok(find('Marcar en preparación'));assert.ok(find('Imprimir comanda de cocina'));
});


test('Transferencia IG: sin imagen, registra no reflejada y luego confirma sin liberar anticipadamente',async()=>{
 const folio='59e4c476-1100-4000-8888-0123456789ab';
 let order={folio,total:9500,source:'instagram',payment:'unpaid',paymentMethod:'transfer',fulfillment:'pickup',fulfillmentStatus:'awaiting_payment',created:'2026-12-07T08:00:00Z',details:{lines:[]},transferReview:{status:'pendingReview',hasReceipt:false}};
 const calls=[];
 const page=await pilotPage('pos','',(path,args)=>{
  if(path==='/api/catalog')return {catalog};
  if(path==='/api/operators/orders')return {orders:[order]};
  if(path.endsWith('/transfer-review')){
   const body=JSON.parse(args.body);calls.push(body);
   if(body.decision==='not_reflected')order={...order,transferReview:{...order.transferReview,notReflectedAt:'2026-12-07T08:10:00Z'}};
   else order={...order,payment:'paid',fulfillmentStatus:'received',transferReview:{...order.transferReview,status:'approved'}};
   return {order};
  }
  return {authenticated:true};
 },{window:{confirm:()=>true}});
 const detail=page.get('order-detail'),find=text=>detail.find(n=>n.textContent===text);
 await page.get('orders').find(n=>n.textContent==='Ver pedido').fire('click');
 assert.equal(find('Mostrar comprobante'),undefined);
 assert.equal(find('Confirmar transferencia').disabled,true);
 await find('No se ha reflejado').fire('click');
 assert.equal(calls[0].decision,'not_reflected');assert.equal(calls[0].receiptVersion,null);
 assert.match(detail.text().join(' '),/Último aviso · no se ha reflejado/);
 assert.equal(find('Marcar en preparación'),undefined);
 assert.equal(find('Imprimir comanda de cocina'),undefined);
 const amount=detail.find(n=>n.placeholder==='0.00'),ref=detail.find(n=>n.placeholder==='Referencia del abono');
 amount.value='95';await amount.fire('input');
 ref.value='MOVIMIENTO-SINTETICO-SIN-FOTO';await ref.fire('input');
 assert.equal(find('Confirmar transferencia').disabled,false);
 await find('Confirmar transferencia').fire('click');
 assert.equal(calls[1].decision,'approve');assert.equal(calls[1].receiptVersion,null);
 assert.ok(find('Marcar en preparación'));
});

test('Caja avisa y suena sin recargar; abre el folio sin aprobar ni imprimir',async()=>{
 const timers=new Map();let timerId=0,beeps=0,printed=0,denied=false;
 const transfer=(folio,transferReview={status:'needsReceipt'})=>({folio,source:'instagram',payment:'unpaid',paymentMethod:'transfer',fulfillment:'pickup',fulfillmentStatus:'awaiting_payment',created:'2026-12-10T01:00:00Z',total:10500,transferReview,details:{lines:[{name:'Chicken Waffle',quantity:1}]}});
 const old=transfer('00000000-2222-4000-8888-0123456789ab');
 const incoming=transfer('aabbccdd-2222-4000-8888-0123456789ab');
 let snapshot=[old];
 class AudioContext{
  constructor(){this.state='suspended';this.currentTime=0;}
  async resume(){if(denied)throw Error('not allowed');this.state='running';}
  async close(){this.state='closed';}
  createOscillator(){return {frequency:{},connect(){},addEventListener(){},start(){beeps++;},stop(){}};}
  createGain(){return {connect(){},gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}}};}
 }
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog};
  if(path==='/api/operators/session')return {authenticated:true};
  if(path==='/api/operators/orders'){assert.equal(options.method,'GET');return {orders:snapshot};}
  if(path==='/api/operators/logout')return {ok:true};
  return {};
 },{window:{AudioContext,print(){printed++;},setTimeout(fn,ms){timers.set(++timerId,{fn,ms});return timerId;},clearTimeout(id){timers.delete(id);}}});
 const {get,requests}=page,tick=async()=>{const [id,{fn}]=[...timers].find(([,x])=>x.ms===10000);timers.delete(id);await fn();};
 assert.match(get('transfer-monitor-status').textContent,/1 transferencia por comprobar/);
 assert.equal(beeps,0);
 denied=true;await get('transfer-monitor-sound').fire('click');assert.equal(beeps,0);
 denied=false;await get('transfer-monitor-sound').fire('click');assert.equal(beeps,2);
 snapshot=[incoming,old];await tick();
 assert.match(get('transfer-monitor-status').textContent,/2 transferencias por comprobar/);
 assert.equal(get('panel-pos').hidden,false);assert.equal(beeps,4);
 await tick();assert.equal(beeps,4);
 const proof={status:'pendingReview',hasReceipt:true,receiptVersion:'receipt-1'};
 snapshot=[{...incoming,transferReview:proof},old];await tick();assert.equal(beeps,6);
 await tick();assert.equal(beeps,6);
 const rejected={...proof,notReflectedAt:123};
 snapshot=[{...incoming,transferReview:rejected},old];await tick();assert.equal(beeps,6);
 snapshot=[{...incoming,transferReview:{...rejected,receiptVersion:'receipt-2'}},old];await tick();assert.equal(beeps,8);
 get('crm-search').value='filtro que no coincide';
 await get('transfer-monitor-open').fire('click');
 assert.equal(get('order-detail').open,true);
 assert.match(get('order-detail').text().join(' '),/AABBCCDD.*Cotejo de transferencia/);
 assert.equal(printed,0);
 assert.ok(!requests.some(path=>/transfer-review|print-manual|fulfillment/.test(path)));
 snapshot=[{...incoming,payment:'paid',transferReview:{status:'approved'}}];await tick();
 assert.equal(get('transfer-monitor-open').hidden,true);assert.equal(beeps,8);
 await get('sign-out').fire('click');
 assert.equal(get('operator-panel').hidden,true);assert.equal([...timers.values()].some(x=>x.ms===10000),false);
});

test('Caja distingue referencia duplicada y comprobante cambiado; conserva el pedido pendiente',async()=>{
 const folio='aabbccdd-2222-4000-8888-0123456789ab';
 const pending={folio,source:'instagram',payment:'unpaid',paymentMethod:'transfer',fulfillment:'pickup',fulfillmentStatus:'awaiting_payment',created:'2026-12-10T01:00:00Z',total:10500,transferReview:{status:'pendingReview',hasReceipt:true,receiptVersion:'first-proof'},details:{lines:[]}};
 let order=pending,fail='transfer_credit_used',writes=0;
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog};
  if(path==='/api/operators/orders')return {orders:[order]};
  if(path.endsWith('/transfer-review')){
   writes++;assert.equal(JSON.parse(options.body).receiptVersion,'first-proof');
   return {httpError:409,code:fail,error:'Este error lo devuelve el servidor'};
  }
  return {};
 },{window:{confirm:()=>true}});
 const {get}=page;await get('view-crm').fire('click');
 await get('orders').find(n=>n['aria-label']==='Ver pedido AABBCCDD').fire('click');
 const detail=get('order-detail');
 const amount=detail.find(n=>n.placeholder==='0.00'),ref=detail.find(n=>n.placeholder==='Referencia del abono');
 amount.value='105';ref.value='QA-USED';await ref.fire('input');
 const approve=detail.find(n=>n.textContent==='Confirmar transferencia');
 await approve.fire('click');
 const feedback=detail.find(n=>n.className==='transfer-feedback');
 const reload=detail.find(n=>n.textContent==='Actualizar comprobante');
 assert.match(feedback.textContent,/referencia ya se usó en otro pedido/);
 assert.equal(feedback.focused,true);assert.equal(reload.hidden,true);assert.equal(ref.value,'QA-USED');
 assert.match(get('orders').text().join(' '),/requiere cotejo/);
 fail='STALE_TRANSFER_RECEIPT';order={...pending,transferReview:{...pending.transferReview,receiptVersion:'new-proof'}};
 await approve.fire('click');
 assert.match(feedback.textContent,/Llegó otro comprobante/);assert.equal(reload.hidden,false);
 await reload.fire('click');assert.equal(writes,2);
 assert.equal(get('order-detail').open,true);assert.equal(detail.find(n=>n.placeholder==='Referencia del abono').value,'');
});

test('Caja aplica toppings compatibles también a varias piezas, conserva variantes y reintenta sin duplicar',async()=>{
 const waffle={...catalog[0],kind:'waffle',allowedToppings:['topping_chocolate'],available:5};
 const chocolate={id:'topping_chocolate',name:'Chocolate',cents:1200,kind:'topping',available:3,pickupOnly:true};
 const extras={id:'chispas',name:'Chispas',kind:'topping',cents:700};
 const bodies=[],folio=randomUUID();
 const page=await pilotPage('pos','',(path,options)=>{
  if(path==='/api/catalog')return {catalog:[waffle,chocolate,extras]};
  if(path==='/api/operators/orders')return {orders:[]};
  if(path==='/api/operators/sales'){
   bodies.push(JSON.parse(options.body));
   if(bodies.length===1)throw new Error('Se perdió la respuesta');
   return {folio,source:'pos',payment:'cash',fulfillment:'pickup',created:'2026-12-10T08:00:00Z',total:30900,
    details:{lines:[{id:'fresa',name:'Fresa y crema',quantity:2,unit:10700,toppings:[{id:'topping_chocolate',name:'Chocolate',unit:1200}]},{id:'fresa',name:'Fresa y crema',quantity:1,unit:9500}],cash:40000,change:9100}};
  }
  return {authenticated:true};
 });
 const {get}=page;
 const [quick,standalone,modifier]=get('pos-quick').children;
 await modifier.fire('click');
 assert.match(get('pos-message').textContent,/Agrega al menos un waffle/);
 get('cash').value='400';await get('cash').fire('input');
 assert.equal(get('save-sale').disabled,true);
 await get('pos-lines').children[0].find(n=>n['aria-label']==='Reducir Chispas').fire('click');

 // Chocolate sigue permitido solo, pero no desplaza la selección de toppings.
 await standalone.fire('click');
 assert.equal(get('save-sale').disabled,false);
 await get('pos-lines').children[0].find(n=>n['aria-label']==='Reducir Chocolate').fire('click');
 assert.equal(quick['aria-haspopup'],'dialog');
 await quick.fire('click');
 assert.deepEqual(get('topping-options').children.map(row=>row.children[0].value),['topping_chocolate']);
 get('topping-save').onclick();

 get('pos-item').value='fresa';get('pos-qty').value='2';
 await get('add-pos').fire('click');
 const chocolateControl=get('topping-options').children[0].children[0];
 chocolateControl.checked=true;await chocolateControl.fire('change');
 assert.equal(get('topping-total').textContent,'2 piezas · $214.00');
 assert.equal(get('topping-save').textContent,'Agregar a la venta');
 get('topping-save').onclick();
 assert.equal(get('pos-qty').value,1);
 let configured=get('pos-lines').children.find(r=>r.text().includes('Chocolate'));
 assert.match(configured.text().join(' '),/Fresa y crema × 2.*Chocolate.*214\.00/);
 assert.match(get('pos-total').text().join(' '),/309\.00.*Cambio estimado.*91\.00/);
 await configured.find(n=>n.textContent==='Editar toppings').fire('click');
 assert.equal(get('topping-options').children[0].children[0].checked,true);
 await get('topping-cancel').fire('click');
 assert.match(get('pos-total').text().join(' '),/309\.00/);
 await get('cashier').fire('submit');
 assert.match(get('save-sale').textContent,/Reintentar la misma venta/);
 configured=get('pos-lines').children.find(r=>r.text().includes('Chocolate'));
 assert.equal(configured.find(n=>n.textContent==='Editar toppings').disabled,true);
 await get('cashier').fire('submit');
 assert.deepEqual(bodies[0],bodies[1]);
 assert.deepEqual(bodies[1].expectedUnits,{fresa:9500,topping_chocolate:1200});
 assert.ok(bodies[1].items.some(({id,quantity,toppings})=>id==='fresa'&&quantity===2&&toppings?.[0]==='topping_chocolate'));
 assert.ok(bodies[1].items.some(({id,quantity,toppings})=>id==='fresa'&&quantity===1&&!toppings));
 assert.match(get('ticket').text().join(' '),/Fresa y crema \+ Chocolate × 2/);
});

test('la alerta de la comandera sigue visible en Cocina, Menú e Inventario; conserva acceso a pedidos',async()=>{
 const timers=new Map(); let n=0;
 let monitor={connection:'offline',pending:2,review:1};
 const page=await pilotPage('pos','',(path)=>{
  if(path==='/api/catalog')return {catalog,stripe:false};
  if(path.startsWith('/api/operators/printing'))return monitor;
  if(path==='/api/operators/orders')return {orders:[]};
  if(path==='/api/operators/menu')return {catalog};
  if(path==='/api/operators/inventory')return {ingredients:[],products:[],movements:[]};
  return {authenticated:true};
 },{window:{setTimeout(fn,ms){timers.set(++n,{fn,ms});return n;},clearTimeout(id){timers.delete(id);}}});
 const turn=()=>new Promise(setImmediate);
 await turn();
 assert.equal(page.get('print-monitor').hidden,false);
 assert.match(page.get('print-monitor-title').textContent,/sin conexión/);
 assert.equal(page.get('print-monitor-help').hidden,false);
 const native=page.get('print-monitor-reconnect');
 assert.equal(native.hidden,false);await native.fire('click');
 assert.match(page.get('print-monitor-check-note').textContent,/Si el navegador pregunta/);
 const check=page.get('print-monitor-check'),checkNote=page.get('print-monitor-check-note');
 assert.equal(checkNote.hidden,false);
 const verifying=check.fire('click');
 assert.match(checkNote.textContent,/Comprobando conexión/);
 await verifying;
 assert.match(checkNote.textContent,/Revisión a las .*Sigue sin conexión/);
 assert.match(page.get('print-monitor-detail').textContent,/2 comandas pendientes.*1 comanda requiere revisión/);
 await page.get('view-kitchen').fire('click');await turn();
 assert.match(page.get('print-monitor-title').textContent,/sin conexión/);
 monitor={connection:'queue_unavailable',pending:2,review:0};
 await page.get('view-menu').fire('click');await turn();
 assert.match(page.get('print-monitor-title').textContent,/Windows no puede/);
 monitor={connection:'connected',pending:0,review:1};
 await page.get('view-inventory').fire('click');await turn();
 assert.match(page.get('print-monitor-title').textContent,/comandas por revisar/);
 assert.equal(page.get('print-monitor-orders').hidden,false);
 page.get('crm-source').value='web';
 await page.get('print-monitor-orders').fire('click');await turn();
 assert.equal(page.get('crm').hidden,false);
 assert.equal(page.get('crm-source').value,'');
 monitor={connection:'connected',pending:0,review:0};
 await page.get('print-monitor-check').fire('click');await turn();
 assert.match(page.get('print-monitor-title').textContent,/activo/);
 assert.match(checkNote.textContent,/Revisión a las .*Conector activo/);
 assert.equal(native.hidden,false);
 assert.equal(page.get('print-monitor-orders').hidden,true);
 assert.equal(page.get('print-monitor-help').hidden,true);
});
