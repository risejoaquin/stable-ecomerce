const $=id=>document.getElementById(id);
const money=v=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(v/100);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e};
async function api(path,{body}={}){
 const headers=body?{'Content-Type':'application/json'}:{};
 const res=await fetch(path,{credentials:'same-origin',method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
 const data=await res.json();
 if(!res.ok)throw Object.assign(new Error(data.error??'No se completó la solicitud.'),{status:res.status,code:data.code,folio:data.folio});
 return data;
}
const cart=new Map(),b=$('checkout'),msg=$('web-message');
const isStore=document.body.dataset.page==='store',cartStorage='gw-cart-v1';
let checkoutFolio=null,checkoutIntent=null,checkoutBusy=false,checkoutHeld=false;
let products=[],stripe=false,pickupAddress='';
let trackingFolio=null,trackingEpoch=0;
const validFolio=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
const fulfillmentLabels={awaiting_payment:'En espera de pago',received:'Recibido',preparing:'En preparación',ready_pickup:'Listo para recoger',out_for_delivery:'En reparto',completed:'Completado'};
const stages={pickup:['received','preparing','ready_pickup','completed'],delivery:['received','preparing','out_for_delivery','completed']};
const checkoutLabels={open:'Pendiente',processing:'Stripe está procesando',failed:'Pago fallido',expired:'Sesión de pago vencida',paid:'Pagado'};
function saveCart(){if(!isStore)return;try{sessionStorage.setItem(cartStorage,JSON.stringify({items:[...cart],mode:$('mode').value,checkoutFolio,checkoutIntent}));}catch{}}
function loadCart(){if(!isStore)return;try{const saved=JSON.parse(sessionStorage.getItem(cartStorage));
 if(validFolio(saved?.checkoutFolio))checkoutFolio=saved.checkoutFolio;
 if(validFolio(saved?.checkoutIntent?.id)&&/^[a-f0-9]{64}$/.test(saved?.checkoutIntent?.fingerprint??''))checkoutIntent=saved.checkoutIntent;
 if(['pickup','delivery'].includes(saved?.mode))$('mode').value=saved.mode;
 if(Array.isArray(saved?.items))for(const line of saved.items){if(!Array.isArray(line)||line.length!==2)continue;const [id,n]=line;if(products.some(p=>p.id===id)&&Number.isInteger(n)&&n>0&&n<=10)cart.set(id,n);}
}catch{}}
async function checkoutId(payload){
 const previous=checkoutIntent?.id,id=previous??crypto.randomUUID();
 // Save only a salted fingerprint and an idempotency key, never names or addresses.
 const encoded=new TextEncoder().encode(id+'\n'+JSON.stringify(payload));
 const digest=await crypto.subtle.digest('SHA-256',encoded);
 const fingerprint=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
 if(previous===id&&checkoutIntent.fingerprint===fingerprint)return id;
 // If details changed, hash again with the new id so another retry can match it.
 if(previous){checkoutIntent=null;checkoutFolio=null;return checkoutId(payload);}
 checkoutIntent={id,fingerprint};saveCart();return id;
}
function releaseReturnedPayment(folio,{clearCart=false}={}){
 if(folio===checkoutFolio){
  checkoutFolio=null;checkoutIntent=null;
  if(clearCart)cart.clear();
  saveCart();
 }
 checkoutHeld=false;render();
}
function setPickupAddress(address,embed){
 pickupAddress=typeof address==='string'?address.trim():'';
 const stamp=$('pickup-address'),directions=$('pickup-directions');
 stamp.textContent=pickupAddress;stamp.hidden=!pickupAddress;directions.hidden=!pickupAddress;
 $('pickup-unavailable').hidden=Boolean(pickupAddress);
 const frame=$('pickup-map');
 try{
  const u=new URL(embed);
  if(!pickupAddress||u.origin!=='https://www.google.com'||u.pathname!=='/maps/embed'||u.username||u.password||u.hash||!u.searchParams.has('pb')||[...u.searchParams.keys()].some(k=>k!=='pb'))throw Error();
  frame.src=u.href;frame.hidden=false;
 }catch{frame.removeAttribute('src');frame.hidden=true;}
 if(pickupAddress){
  const map=new URL('https://www.google.com/maps/dir/');
  map.search=new URLSearchParams({api:'1',destination:pickupAddress}).toString();
  directions.href=map.href;
 }else directions.removeAttribute('href');
}
function showTracking(folio) {
 trackingFolio=folio;$('seguimiento').hidden=false;
 $('tracking-folio').textContent='Folio: '+folio;$('tracking-state').textContent='Consultando estado del pedido…';
 $('tracking-directions').hidden=true;
}
function trackingUpdate(order){
 if(order.folio!==trackingFolio)return;
 const payment=order.checkoutStatus??order.payment;
 const fullyRefunded=order.refundStatus==='full',refundPending=order.refundStatus==='pending';
 const status=order.fulfillmentStatus??(payment==='paid'?'received':'awaiting_payment');
 const sequence=order.fulfillment==='delivery'?stages.delivery:stages.pickup;
 const list=el('ol','','tracking-list'),progress=sequence.indexOf(status);
 for(const [index,key] of sequence.entries()){
  const li=el('li',fulfillmentLabels[key],index<progress?'tracking-past':'');
  if(index===progress)li.setAttribute('aria-current','step');list.append(li);
 }
 $('tracking-steps').replaceChildren(list);
 const text=fullyRefunded?'Pago de prueba reembolsado.'
  :refundPending?'Reembolso pendiente de confirmación.'
  :payment==='failed'?'El pago de prueba falló.'
  :payment==='expired'?'La sesión de pago de prueba venció.'
  :payment==='processing'?'Stripe está procesando el pago de prueba.'
  :(fulfillmentLabels[status]??'Estado de preparación no disponible.');
 $('tracking-state').textContent=text+(order.refundStatus==='partial'?' · Pago parcialmente reembolsado.':'');
 $('tracking-directions').hidden=!pickupAddress||order.fulfillment!=='pickup'||payment!=='paid'||fullyRefunded||refundPending;
}
async function refreshTracking(){
 const folio=trackingFolio;if(!validFolio(folio))return;
 const epoch=++trackingEpoch;const control=$('tracking-refresh');control.disabled=true;
 try{
  const order=await api('/api/status/'+encodeURIComponent(folio));
  if(epoch!==trackingEpoch)return;
  trackingUpdate(order);
  const state=order.checkoutStatus??order.payment;
  if(folio===checkoutFolio&&['paid','failed','expired'].includes(state))releaseReturnedPayment(folio,{clearCart:state==='paid'});
 }catch(error){if(epoch===trackingEpoch)$('tracking-state').textContent=error.message;}
 finally{if(epoch===trackingEpoch)control.disabled=false;}
}
async function checkReturnedPayment(folio){
 if(!validFolio(folio)){msg.textContent='El folio no es válido.';return;}
 showTracking(folio);
 location.hash='seguimiento';
 const epoch=++trackingEpoch;
 if(folio===checkoutFolio){checkoutHeld=true;render();}
 for(let attempt=0;attempt<10;attempt++){
  try{
   const order=await api('/api/status/'+encodeURIComponent(folio)),state=order.checkoutStatus??order.payment;
   if(epoch!==trackingEpoch)return;
   trackingUpdate(order);
   if(state==='paid'){
    releaseReturnedPayment(order.folio,{clearCart:true});
    const note=(order.refundStatus==='full'?'Pago de prueba reembolsado.':order.refundStatus==='partial'?'Pago de prueba parcialmente reembolsado.':'Pago de prueba confirmado.');
    msg.textContent=note+' Folio: '+order.folio;return;
   }
   if(state==='failed'||state==='expired'){
    releaseReturnedPayment(order.folio);
    msg.textContent=checkoutLabels[state]+'. Si quieres, vuelve a iniciar el pago desde el carrito. Folio: '+order.folio;return;
   }
   if(state==='processing'&&folio===checkoutFolio){checkoutHeld=true;render();}
   msg.textContent=state==='processing'?'Stripe está procesando este pago. No inicies otro intento.':'Pedido registrado. Esperando la confirmación de Stripe…';
  }catch(error){if(epoch!==trackingEpoch)return;if(error.status===404){msg.textContent=error.message;$('tracking-state').textContent=error.message;return;}msg.textContent='No se pudo consultar el pago. Reintentando…';}
  if(attempt<9)await new Promise(resolve=>setTimeout(resolve,1500));
 }
 if(epoch!==trackingEpoch)return;
 msg.textContent='La confirmación aún no está disponible. Conserva este folio y actualiza más tarde: '+folio;
}
function button(label,fn){const e=el('button',label,'btn');e.type='button';e.addEventListener('click',fn);return e;}
function illustration(color){
 const art=el('div','','art '+color),plate=el('div','','plate'),waffle=el('div','','waffle');
 art.setAttribute('aria-hidden','true');for(let i=0;i<4;i++)waffle.append(el('i'));plate.append(waffle);art.append(plate);return art;
}
function productTitle(p){return p.title??'Waffle de '+p.name;}
function items(){return [...cart].map(([id,quantity])=>({id,quantity}));}
function detail(p){
 const panel=$('detail'),d=$('product-detail'),h=el('h2',productTitle(p));h.id='detail-title';
 panel.replaceChildren(illustration(p.color),h,el('p',p.description),el('strong',money(p.cents)),el('br'),button('Agregar al carrito',()=>{adjust(p.id,1);d.close();}));
 d.showModal();
}
$('close-detail').addEventListener('click',()=>$('product-detail').close());
function printThermal(rows){
 const receipt=$('print-receipt'),status=$('print-status');
 if(typeof window.print!=='function'){status.textContent='Este navegador no permite imprimir. Usa Chrome o Edge en el equipo conectado.';return;}
 receipt.replaceChildren(...rows.map(x=>x.cloneNode(true)));receipt.hidden=false;
 status.textContent='Selecciona la POS-58 en el diálogo. La caja no confirma si el papel salió.';
 try{window.print();}catch{receipt.replaceChildren();receipt.hidden=true;status.textContent='No se abrió el diálogo de impresión. Puedes reintentar sin registrar otra venta.';}
}
function showTicket(order,{reprint=false}={}){
 const t=$('ticket');
 const rows=[el('h3','Garden Waffle'),el('p',reprint?'TICKET DE PRUEBA · COPIA':'TICKET DE PRUEBA'),el('p','Folio: '+order.folio.slice(0,8).toUpperCase()),el('p',new Date(order.created).toLocaleString('es-MX',{timeZone:'America/Hermosillo'})),...order.details.lines.map(l=>row(l.name+' × '+l.quantity,money(l.unit*l.quantity))),row('Total',money(order.total)),row('Efectivo',money(order.details.cash)),row('Cambio',money(order.details.change))];
 t.hidden=false;t.replaceChildren(...rows,button(reprint?'Reimprimir copia':'Imprimir ticket',()=>printThermal(rows)));
}
window.addEventListener('afterprint',()=>{const r=$('print-receipt');r.hidden=true;r.replaceChildren();});
function adjust(id,offset){const n=Math.min(10,(cart.get(id)??0)+offset);if(n<=0)cart.delete(id);else cart.set(id,n);saveCart();render();}
function row(left,right){const d=el('div','','row');d.append(el('span',left),el('strong',right));return d;}
function render(){
 const out=$('lines');out.replaceChildren();
 let subtotal=0,count=0;
 for(const [id,n] of cart){const p=products.find(x=>x.id===id);if(!p)continue;subtotal+=p.cents*n;count+=n;const r=row(p.name+' × '+n,money(p.cents*n));for(const [symbol,offset] of [['−',-1],['+',1]]){const bt=button(symbol,()=>adjust(id,offset));bt.setAttribute('aria-label',(offset<0?'Reducir ':'Agregar ')+p.name);r.append(bt);}out.append(r);}
 if(!count)out.append(el('p','Tu carrito está vacío.'));
 const delivery=$('mode').value==='delivery';
 $('address-label').hidden=!delivery;$('address').required=delivery;
 $('pickup-checkout').hidden=delivery||!pickupAddress;
 $('count').textContent=count;
 $('totals').replaceChildren(row('Subtotal',money(subtotal)),row('Envío',money(delivery?4000:0)),row('Total',money(subtotal+(delivery?4000:0))));
 b.disabled=!stripe||!count||checkoutHeld||checkoutBusy;
}
try{
 const data=await api('/api/catalog');products=data.catalog;stripe=data.stripe;
 if(isStore)setPickupAddress(data.pickupAddress,data.pickupMapEmbed);
 for(const p of products){
  const c=el('article','','card');
  c.append(illustration(p.color),el('p',p.tag,'meta'),el('h3',productTitle(p)),el('p',p.description),el('strong',money(p.cents)),el('br'),button('Agregar al carrito',()=>adjust(p.id,1)),button('Ver detalle',()=>detail(p)));
  $('products').append(c);const op=el('option',p.name+' · '+money(p.cents));op.value=p.id;$('pos-item').append(op);
 }
 loadCart();
 if(!stripe)msg.textContent='Stripe de prueba aún no está conectado. Puedes probar el menú y el carrito.';
 const q=new URLSearchParams(location.search);
 if(isStore&&q.has('pedido'))void checkReturnedPayment(q.get('pedido'));
 else if(isStore&&q.has('cancelado')){msg.textContent='Saliste del pago. Tu carrito se conserva.';location.hash='carrito';}
}catch(e){msg.textContent=e.message;}
render();
$('tracking-refresh').addEventListener('click',refreshTracking);
$('order').addEventListener('input',()=>{saveCart();render();});
$('order').addEventListener('submit',async e=>{
 e.preventDefault();if(checkoutBusy||checkoutHeld)return;checkoutBusy=true;render();
 try{
  const payload={items:items().sort((a,b)=>a.id.localeCompare(b.id)),mode:$('mode').value,name:$('customer').value.trim(),address:$('mode').value==='delivery'?$('address').value.trim():''};
  const requestId=await checkoutId(payload);
  const data=await api('/api/checkout',{body:{requestId,...payload}});
  checkoutFolio=data.folio;saveCart();location.assign(data.url);
 }catch(error){
  msg.textContent=error.message;
  if(['checkout_expired','checkout_failed'].includes(error.code)){
   checkoutIntent=null;checkoutFolio=null;saveCart();
  }else if(['checkout_processing','checkout_paid','checkout_retry_window_closed'].includes(error.code)&&validFolio(error.folio)){
   checkoutFolio=error.folio;saveCart();void checkReturnedPayment(error.folio);
  }
 }finally{checkoutBusy=false;render();}
});

if(!isStore){document.title='Garden Waffle · Caja y pedidos';void startOperators();}

async function startOperators() {
 const login=$('operator-login'),panel=$('operator-panel'),authMessage=$('auth-message'),cashier=$('cashier');
 const posMessage=$('pos-message'),crmMessage=$('crm-message'),cash=$('cash'),save=$('save-sale'),reload=$('recent');
 const labels={web:'Web',pos:'Caja',instagram:'Instagram'},payments={paid:'Pagado',unpaid:'Pendiente',cash:'Efectivo',refunded:'Reembolsado'};
 const refundLabels={none:'Sin reembolso',partial:'Reembolso parcial',full:'Reembolso total',pending:'Reembolso en proceso',failed:'Reembolso fallido',submitting:'Enviando',requires_action:'Requiere acción',succeeded:'Completado',canceled:'Cancelado'};
 const posCart=new Map(),refundAttempts=new Map(),refundLocks=new Set(),fulfillmentLocks=new Set();
 let posKey=null,orders=[],selected=null,loading=false,active=false,savePending=false,version=0,orderRevision=0;
 const ol=$('order-detail');
 const paymentLabel=o=>o.source==='web'&&checkoutLabels[o.checkoutStatus]?checkoutLabels[o.checkoutStatus]:(payments[o.payment]??o.payment);
 const date=v=>new Date(v).toLocaleString('es-MX',{timeZone:'America/Hermosillo',dateStyle:'medium',timeStyle:'short'});
 const short=v=>v.slice(0,8).toUpperCase();
 function cents(raw) {
  const m=/^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(String(raw).trim());
  return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):null;
 }
 function setSession(next,message=''){
  active=next;version++;
  login.hidden=next;panel.hidden=!next;authMessage.textContent=message;authMessage.hidden=!message;
  if(!next){
   $('key').value='';orders=[];selected=null;posCart.clear();posKey=null;refundAttempts.clear();renderOrders();renderSale();
   $('ticket').hidden=true;$('ticket').replaceChildren();$('print-receipt').replaceChildren();$('print-receipt').hidden=true;$('print-status').textContent='';cash.value='';
   posMessage.textContent='';crmMessage.textContent='';
  }
 }
 function handle(error,target,epoch=version){
  if(epoch!==version)return;
  if(error.status===401){setSession(false,'La sesión expiró. Vuelve a entrar.');$('key').focus();}
  else target.textContent=error.message;
 }
 function saleTotal() {
  return [...posCart].reduce((sum,[id,n])=>sum+(products.find(x=>x.id===id)?.cents??0)*n,0);
 }
 function renderSale() {
  const lines=$('pos-lines'),total=saleTotal(),received=cents(cash.value);lines.replaceChildren();
  if(!posCart.size)lines.append(el('p','Agrega productos a la venta.'));
  for(const [id,qty] of posCart){
   const p=products.find(x=>x.id===id);if(!p)continue;
   const r=row(p.name+' × '+qty,money(p.cents*qty));
   const rem=button('Quitar',()=>{posCart.delete(id);posKey=null;renderSale();});
   rem.setAttribute('aria-label','Quitar '+p.name);rem.disabled=savePending;r.append(rem);lines.append(r);
  }
  $('pos-total').replaceChildren(row('Total',money(total)),...(received!==null&&received>=total&&total>0?[row('Cambio estimado',money(received-total))]:[]));
  save.disabled=savePending||!posCart.size||received===null||received<total||received>10000000;
  for(const id of ['pos-item','pos-qty','cash','add-pos'])$(id).disabled=savePending;
 }
 function shownOrders(){
  const search=$('crm-search').value.trim().toLocaleLowerCase('es-MX'),source=$('crm-source').value,payment=$('crm-pay').value,stage=$('crm-stage').value;
  return orders.filter(o=>(!source||o.source===source)&&(!payment||(labels[o.source]&&o.source==='web'&&checkoutLabels[payment]?o.checkoutStatus===payment||(payment==='paid'&&o.payment==='paid'):o.payment===payment||(payment==='refunded'&&o.refundStatus==='full')))
   &&(!stage||o.fulfillmentStatus===stage)&&(!search||[o.folio,o.details?.name].some(v=>String(v??'').toLocaleLowerCase('es-MX').includes(search))));
 }
 function renderOrders(){
  const results=shownOrders(),list=$('orders');list.replaceChildren();
  if(!results.length)list.append(el('p',orders.length?'No hay pedidos que coincidan.':'No hay pedidos cargados.'));
  for(const o of results){
   const div=el('div','','order-summary');
   const left=el('div');left.append(el('strong',(labels[o.source]??'Otro canal')+' · '+short(o.folio)),el('span',paymentLabel(o)+(fulfillmentLabels[o.fulfillmentStatus]?' · '+fulfillmentLabels[o.fulfillmentStatus]:'')+(o.refundStatus&&o.refundStatus!=='none'?' · '+(refundLabels[o.refundStatus]??o.refundStatus):'')+' · '+date(o.created),'order-meta'));
   const btn=button('Ver',()=>{selected=o.folio;renderDetail();ol.focus();});btn.className='outline';btn.setAttribute('aria-label','Ver pedido '+short(o.folio));
   div.append(left,el('strong',money(o.total)),btn);list.append(div);
  }
  if(selected&&!results.some(o=>o.folio===selected))selected=null;
  renderDetail();
 }
 function renderDetail(){
  const order=orders.find(o=>o.folio===selected);ol.hidden=!order;ol.replaceChildren();ol.tabIndex=-1;
  if(!order)return;
  const details=order.details??{};
  const title=el('h3','Pedido '+short(order.folio)),close=button('Cerrar detalle',()=>{selected=null;renderDetail();});
  close.className='outline';
  ol.append(title,el('p',(labels[order.source]??'Otro canal')+' · '+date(order.created)),row('Folio completo',order.folio),row('Pago',paymentLabel(order)),row('Modalidad',order.fulfillment==='delivery'?'Entrega':'Recoger'));
  if(fulfillmentLabels[order.fulfillmentStatus])ol.append(row('Preparación',fulfillmentLabels[order.fulfillmentStatus]));
  const sequence=stages[order.fulfillment]??[],step=sequence.indexOf(order.fulfillmentStatus),next=step<0?null:sequence[step+1];
  if(next&&['paid','cash'].includes(order.payment)&&!['full','pending'].includes(order.refundStatus)){
   const nextLabels={preparing:'Marcar en preparación',ready_pickup:'Marcar listo para recoger',out_for_delivery:'Marcar en reparto',completed:'Completar entrega'};
   const advance=button(nextLabels[next],()=>updateFulfillment(order,next,advance));
   advance.disabled=fulfillmentLocks.has(order.folio);ol.append(advance);
  }
  if(details.name)ol.append(row('Cliente',details.name));
  if(details.address)ol.append(row('Dirección',details.address));
  for(const l of (details.lines??[]))ol.append(row(l.name+' × '+l.quantity,money(l.unit*l.quantity)));
  if(details.delivery)ol.append(row('Envío',money(details.delivery)));
  ol.append(row('Total',money(order.total)));
  if(order.source==='pos')ol.append(button('Ver ticket de esta venta',()=>{showTicket(order,{reprint:true});$('ticket').tabIndex=-1;$('ticket').focus();}));
  else if(order.payment==='paid'&&!['full','pending'].includes(order.refundStatus)&&details.lines?.length)ol.append(button('Imprimir comanda de cocina',()=>{
   const rows=[el('h3','Garden Waffle'),el('p','COMANDA DE PRUEBA · NO PREPARAR'),el('p','Folio: '+short(order.folio)),el('p',order.fulfillment==='delivery'?'ENTREGA A DOMICILIO':'RECOGER'),...details.lines.map(l=>row(l.name,'× '+l.quantity))];
   printThermal(rows);
  }));
  if(order.source==='web'&&Number.isSafeInteger(order.refundedCents)) {
   ol.append(row('Monto reembolsado',money(order.refundedCents)));
   if(Number.isSafeInteger(order.refundableCents))ol.append(row('Disponible para reembolso',money(order.refundableCents)));
   const history=order.refunds??[];
   for(const r of history)ol.append(row('Reembolso · '+(refundLabels[r.status]??r.status),money(r.amountCents)));
   if(order.payment==='paid'){
    const sync=button('Cotejar con Stripe',()=>void syncRefunds(order,sync));sync.className='outline';ol.append(sync);
    let attempt=refundAttempts.get(order.folio);
    if(attempt&&history.some(r=>r.id===attempt.requestId&&r.status!=='submitting')) {refundAttempts.delete(order.folio);attempt=null;}
    const held=history.find(r=>r.status==='submitting'&&(r.requestedAmountCents===null||Number.isSafeInteger(r.requestedAmountCents)));
    if(!attempt&&held)attempt={requestId:held.id,value:held.requestedAmountCents,effective:held.amountCents};
    if(attempt||order.refundableCents>0&&order.refundStatus!=='pending')addRefundForm(order,attempt);
   }
  }
  ol.append(close);
 }
 function showOrderUpdate(order) {
  const index=orders.findIndex(x=>x.folio===order?.folio);
  if(index>=0){
   const prior=orders[index];
   const oldUpdate=prior.fulfillmentUpdatedAt;
   if(oldUpdate&&oldUpdate>(order.fulfillmentUpdatedAt??''))order={...order,fulfillmentStatus:prior.fulfillmentStatus,fulfillmentUpdatedAt:oldUpdate};
   orders[index]=order;orderRevision++;
  }
 }
 async function updateFulfillment(order,status,control){
  const epoch=version;if(fulfillmentLocks.has(order.folio))return;
  fulfillmentLocks.add(order.folio);control.disabled=true;
  try{
   const result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/fulfillment',{body:{status}});
   if(epoch!==version)return;
   const index=orders.findIndex(o=>o.folio===order.folio);
   if(index>=0){orders[index]={...orders[index],fulfillmentStatus:result.order.fulfillmentStatus,fulfillmentUpdatedAt:result.order.fulfillmentUpdatedAt};orderRevision++;}
   crmMessage.textContent='Estado guardado: '+(fulfillmentLabels[result.order.fulfillmentStatus]??'Actualizado')+'.';
  }catch(error){
   handle(error,crmMessage,epoch);
   if(epoch===version&&error.status===409)void refresh();
  }finally{
   fulfillmentLocks.delete(order.folio);
   if(epoch===version)renderOrders();
  }
 }
 async function syncRefunds(order,control) {
  const epoch=version;control.disabled=true;
  try {
   const result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/refunds/sync',{body:{}});
   if(epoch!==version)return;
   showOrderUpdate(result.order);renderOrders();crmMessage.textContent='Estado cotejado con Stripe.';
  }catch(error){handle(error,crmMessage,epoch);}
  finally{control.disabled=false;}
 }
 function addRefundForm(order,attempt) {
  const form=el('form','','refund-form'),heading=el('h4','Reembolso Stripe · solo pruebas');
  const label=el('label','Monto a reembolsar (MXN)'),amount=el('input');
  amount.type='number';amount.min='.01';amount.max=((attempt?.effective??order.refundableCents)/100).toFixed(2);amount.step='.01';
  amount.placeholder='Vacío = saldo total';amount.autocomplete='off';label.append(amount);
  if(attempt){amount.value=(attempt.effective/100).toFixed(2);amount.disabled=true;}
  const submit=el('button',attempt?'Reintentar el mismo reembolso':'Solicitar reembolso de prueba','btn'),status=el('p','','message');
  submit.type='submit';submit.disabled=refundLocks.has(order.folio);status.setAttribute('role','status');form.append(heading,label,submit,status);ol.append(form);
  form.addEventListener('submit',async e=>{
   e.preventDefault();
   if(refundLocks.has(order.folio))return;
   const epoch=version;
   let intent=attempt??refundAttempts.get(order.folio);
   if(!intent){
    const value=amount.value===''?null:cents(amount.value),effective=value??order.refundableCents;
    if(effective<=0||effective>order.refundableCents||(amount.value!==''&&value===null)){status.textContent='El monto no es válido.';return;}
    if(!window.confirm('Solicitar un reembolso de prueba por '+money(effective)+' para este pedido. ¿Continuar?'))return;
    intent={requestId:crypto.randomUUID(),value,effective};refundAttempts.set(order.folio,intent);
   }
   refundLocks.add(order.folio);submit.disabled=true;amount.disabled=true;
   try {
    const result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/refunds',{body:{requestId:intent.requestId,...(intent.value===null?{}:{amountCents:intent.value})}});
    if(epoch!==version)return;
    refundAttempts.delete(order.folio);
    showOrderUpdate(result.order);
    crmMessage.textContent='Reembolso de prueba: '+(refundLabels[result.refund?.status]??'registrado')+'.';
   }catch(error){
    if(epoch!==version)return;
    if(error.status&&error.status<500&&error.status!==429)refundAttempts.delete(order.folio);
    handle(error,crmMessage,epoch);
   }finally{
    refundLocks.delete(order.folio);
    if(epoch===version)renderOrders();
   }
  });
 }
 async function refresh() {
  if(!active||loading)return;
  const epoch=version,revision=orderRevision;loading=true;reload.disabled=true;
  try {
   const data=await api('/api/operators/orders');
   if(epoch!==version||revision!==orderRevision)return;
   orders=data.orders;renderOrders();
   crmMessage.textContent=orders.length?'Pedidos cargados: '+orders.length+'.':'Aún no hay pedidos.';
  }catch(error){handle(error,crmMessage,epoch);}
  finally{loading=false;reload.disabled=false;if(epoch!==version&&active)void refresh();}
 }
 $('sign-in').disabled=false;authMessage.textContent='';
 login.addEventListener('submit',async e=>{
  e.preventDefault();const submit=$('sign-in');submit.disabled=true;
  try{await api('/api/operators/login',{body:{key:$('key').value}});$('key').value='';setSession(true);$('pos-item').focus();await refresh();}
  catch(error){authMessage.hidden=false;authMessage.textContent=error.message;}
  finally{submit.disabled=false;}
 });
 $('sign-out').addEventListener('click',async e=>{
  const submit=e.currentTarget;submit.disabled=true;
  try{await api('/api/operators/logout',{body:{}});setSession(false,'Sesión cerrada.');$('key').focus();}
  catch(error){handle(error,crmMessage);}
  finally{submit.disabled=false;}
 });
 $('print-calibration').addEventListener('click',()=>{
  if(!active)return;
  printThermal([el('h3','Garden Waffle'),el('p','PRUEBA POS-58 · SIN VENTA'),el('p','Límite de 32 caracteres:'),el('p','|123456789012345678901234567890|','thermal-ruler'),row('Acentos','Canción · Café'),el('p','FIN DE PRUEBA')]);
 });
 $('add-pos').addEventListener('click',()=>{
  const id=$('pos-item').value,n=Number($('pos-qty').value),current=posCart.get(id)??0;
  if(!products.some(x=>x.id===id)||!Number.isInteger(n)||n<1||n+current>10){posMessage.textContent='Usa de 1 a 10 piezas por producto.';return;}
  posMessage.textContent='';posCart.set(id,n+current);$('pos-qty').value=1;posKey=null;renderSale();
 });
 cash.addEventListener('input',()=>{posKey=null;renderSale();});
 cashier.addEventListener('submit',async e=>{
  e.preventDefault();if(!active||save.disabled)return;const epoch=version,received=cents(cash.value);
  const items=[...posCart].map(([id,quantity])=>({id,quantity}));
  posKey??=crypto.randomUUID();savePending=true;renderSale();
  try {
   const order=await api('/api/operators/sales',{body:{requestId:posKey,items,cash:received}});
   if(epoch!==version)return;
   posKey=null;posCart.clear();cash.value='';posMessage.textContent='Venta guardada · '+short(order.folio)+'.';showTicket(order);void refresh();
  }catch(error){handle(error,posMessage,epoch);}
  finally{savePending=false;renderSale();}
 });
 reload.addEventListener('click',refresh);
 for(const id of ['crm-search','crm-source','crm-pay','crm-stage'])$(id).addEventListener('input',renderOrders);
 renderSale();
 const epoch=version;
 try{await api('/api/operators/session');if(epoch===version){setSession(true);await refresh();}}
 catch(error){if(epoch===version){if(error.status!==401){authMessage.hidden=false;authMessage.textContent=error.message;}}}
}
