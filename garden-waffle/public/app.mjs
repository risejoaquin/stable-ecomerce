const $=id=>document.getElementById(id);
const money=v=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(v/100);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e};
async function api(path,{body,signal}={}){
 const headers=body?{'Content-Type':'application/json'}:{};
 const res=await fetch(path,{credentials:'same-origin',method:body?'POST':'GET',headers,...(signal?{signal}:{}),...(body?{body:JSON.stringify(body)}:{})}).catch(cause=>{throw Object.assign(new Error('No se pudo conectar.'),{cause,network:true});});
 const data=await res.json();
 if(!res.ok)throw Object.assign(new Error(data.error??'No se completó la solicitud.'),{status:res.status,code:data.code,folio:data.folio});
 return data;
}
const cart=new Map(),catalogAdd=new Map(),b=$('checkout'),msg=$('web-message');
const isStore=document.body.dataset.page==='store',cartStorage='gw-cart-v1';
let checkoutFolio=null,checkoutIntent=null,checkoutBusy=false,checkoutHeld=false;
let products=[],stripe=false,stripeMode='test',privateStripeTrial=false,webCash=false,deliveryFee=4000,ordersOpen=true,pickupAddress='',cartNeedsRefresh=false;
let trackingFolio=null,trackingEpoch=0;
const promoStorage='gw-promo-attempt-v1';
let publicPromo=null,promoInFlight=false,promoIntent=null;
if(isStore)try{const key=sessionStorage.getItem(promoStorage);if(/^[a-f0-9-]{36}$/.test(key??''))promoIntent=key;}catch{}
function clearPromoIntent(){promoIntent=null;try{sessionStorage.removeItem(promoStorage);}catch{}}
function showPromo(promo){
 const card=$('promocion');if(!isStore||!card)return;
 publicPromo=promo;
 card.hidden=!promo;
 if(!promo)return;
 $('promo-price').textContent=money(promo.cents)+' MXN en total';
 const eligible=promo.state==='available'||promo.state==='reserved'&&promoIntent;
 $('promo-form').hidden=!eligible;
 $('promo-checkout').disabled=promoInFlight||!eligible;
 const message=$('promo-message');
 message.textContent=promo.state==='paused'?'Por ahora no se aceptan nuevos pedidos.':promo.state==='reserved'?(promoIntent?'Si saliste del pago, escribe el mismo nombre para continuar.':'Hay un pago pendiente. Si vence, la promoción estará disponible otra vez.'):'';
 message.hidden=!message.textContent;
}
const validFolio=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
const fulfillmentLabels={awaiting_payment:'En espera de pago',received:'Recibido',preparing:'En preparación',ready_pickup:'Listo para recoger',out_for_delivery:'En reparto',completed:'Completado'};
const stages={pickup:['received','preparing','ready_pickup','completed'],delivery:['received','preparing','out_for_delivery','completed']};
const checkoutLabels={cash_due:'Efectivo por cobrar',cash_received:'Efectivo recibido',open:'Pendiente',processing:'Stripe está procesando',failed:'Pago fallido',expired:'Sesión de pago vencida',paid:'Pagado'};
function saveCart(){if(!isStore)return;try{sessionStorage.setItem(cartStorage,JSON.stringify({items:[...cart],mode:$('mode').value,checkoutFolio,checkoutIntent}));}catch{}}
const maxToppings=5;
const product=id=>products.find(p=>p.id===id);
const toppingIds=ids=>[...new Set(ids)].sort();
const lineKey=(id,toppings)=>toppings.length?JSON.stringify([id,...toppings]):id;
function unpackLine(key){
 if(!key.startsWith('['))return {id:key,toppings:[]};
 const [id,...toppings]=JSON.parse(key);
 return {id,toppings};
}
function validModifiers(id,toppings){
 return toppings.length<=maxToppings&&(!toppings.length||product(id)?.kind!=='topping'&&toppings.every(sku=>availableToppings(id).some(option=>option.id===sku)));
}
function loadCart(){if(!isStore)return;try{const saved=JSON.parse(sessionStorage.getItem(cartStorage));
 if(validFolio(saved?.checkoutFolio))checkoutFolio=saved.checkoutFolio;
 if(validFolio(saved?.checkoutIntent?.id)&&/^[a-f0-9]{64}$/.test(saved?.checkoutIntent?.fingerprint??''))checkoutIntent=saved.checkoutIntent;
 if(['pickup','delivery'].includes(saved?.mode))$('mode').value=saved.mode;
 if(Array.isArray(saved?.items))for(const line of saved.items){if(!Array.isArray(line)||line.length!==2)continue;const [key,n]=line;
 if(typeof key!=='string'||!Number.isInteger(n)||n<1||n>10)continue;
 try{const {id,toppings:raw}=unpackLine(key),toppings=toppingIds(raw);
 if(product(id)&&toppings.length<=maxToppings&&toppings.every(sku=>typeof sku==='string'&&/^[a-z0-9_-]{1,80}$/i.test(sku)))cart.set(lineKey(id,toppings),n);
 }catch{}}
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
 const stamp=$('pickup-address'),directions=$('pickup-directions'),footerAddress=$('footer-address'),footerDirections=$('footer-directions');
 if(footerAddress){footerAddress.textContent=pickupAddress;footerAddress.hidden=!pickupAddress;}
 if(footerDirections)footerDirections.hidden=!pickupAddress;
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
  if(footerDirections)footerDirections.href=map.href;
 }else{directions.removeAttribute('href');footerDirections?.removeAttribute('href');}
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
 $('tracking-steps').hidden=order.privateStripeTrial===true;
 const subject=order.privateStripeTrial?'Pago de la prueba privada':order.stripeMode==='live'?'Pago':'Pago simulado';
 const text=fullyRefunded?subject+' reembolsado.'
  :refundPending?'Reembolso pendiente de confirmación.'
  :payment==='failed'?'No se completó el pago.'
  :payment==='expired'?'La sesión de pago venció.'
  :payment==='processing'?'Stripe está procesando el pago.'
  :order.privateStripeTrial&&payment==='paid'?'Pago confirmado. Es una prueba privada, no se preparará ni entregará un pedido.'
  :(fulfillmentLabels[status]??'Estado de preparación no disponible.');
 $('tracking-state').textContent=text+(order.refundStatus==='partial'?' · Pago parcialmente reembolsado.':'');
 $('tracking-directions').hidden=order.privateStripeTrial||!pickupAddress||order.fulfillment!=='pickup'||payment!=='paid'||fullyRefunded||refundPending;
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
   if(['cash_due','cash_received'].includes(state)){
    releaseReturnedPayment(order.folio,{clearCart:true});
    msg.textContent=checkoutLabels[state]+'. Folio: '+order.folio;return;
   }
   if(state==='paid'){
    releaseReturnedPayment(order.folio,{clearCart:true});
    const prefix=order.privateStripeTrial?'Pago de la prueba privada':order.stripeMode==='live'?'Pago':'Pago simulado';
    const note=prefix+(order.refundStatus==='full'?' reembolsado.':order.refundStatus==='partial'?' parcialmente reembolsado.':order.privateStripeTrial?' confirmado. No se preparará ni entregará un pedido.':' confirmado.');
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
function productArt(product){
 const {url,alt}=product.photo??{};
 if(typeof url!=='string'||!/^\/brand\/[a-z0-9-]+\.webp$/.test(url))return illustration(product.color);
 const frame=el('div','','menu-photo'),img=el('img');
 img.src=url;img.alt=alt??productTitle(product);img.width=800;img.height=600;img.loading='lazy';img.decoding='async';
 img.addEventListener('error',()=>frame.replaceChildren(illustration(product.color)),{once:true});
 frame.append(img);return frame;
}
function productTitle(p){return p.displayTitle??p.title??p.name;}
function productLimit(p){
 if(!p||p.hidden||p.active===false||p.paused===true)return 0;
 return Number.isSafeInteger(p.available)?Math.max(0,Math.min(10,p.available)):10;
}
function availabilityText(p,operator=false){
 if(p?.active===false||p?.paused===true)return 'Agotado manualmente';
 if(p?.available===0)return 'Agotado';
 if(operator&&p?.available===null)return 'Sin receta registrada';
 if(operator&&Number.isSafeInteger(p?.available))return p.available+' disponibles';
 return '';
}
function paintCatalog(){
 catalogAdd.clear();$('products').replaceChildren();const picker=$('pos-item'),old=picker.value;picker.replaceChildren();
 for(const p of products){
  if(p.hidden)continue;
  if(p.modifierOnly)continue;
  const c=el('article','','card'),customize=p.kind!=='topping'&&availableToppings(p.id).length>0;
  const add=button(customize?'Elegir toppings':'Agregar al carrito',()=>customize?openToppings(p.id,add):adjust(p.id,1)),stock=availabilityText(p);
  if(customize){add.setAttribute('aria-haspopup','dialog');add.setAttribute('aria-label','Elegir toppings para '+productTitle(p));}
  catalogAdd.set(p.id,add);add.disabled=productLimit(p)===0||checkoutBusy||checkoutHeld;
  c.append(p.kind==='topping'&&!p.photo?el('p','EXTRA','meta'):productArt(p),el('p',p.tag,'meta'),el('h3',productTitle(p)),el('p',p.description),el('strong',p.displayPrice??money(p.cents)));
  if(stock)c.append(el('p',stock,'stock-state catalog-stock'));
  c.append(el('br'),add);$('products').append(c);
  const op=el('option',productTitle(p)+' · '+(p.displayPrice??money(p.cents))+(stock?' · '+stock:''));op.value=p.id;op.disabled=productLimit(p)===0;picker.append(op);
 }
 if(products.some(p=>p.id===old&&!p.modifierOnly&&productLimit(p)>0))picker.value=old;
 else if(!picker.value||productLimit(products.find(p=>p.id===picker.value))===0)picker.value=products.find(p=>!p.modifierOnly&&productLimit(p)>0)?.id??'';
}
function expectedUnits(lines){
 const ids=[...new Set(lines.flatMap(({id,toppings=[]})=>[id,...toppings]))];
 return Object.fromEntries(ids.map(id=>[id,product(id)?.cents]));
}
function items(basket=cart){return [...basket].sort(([a],[b])=>unpackLine(a).id.localeCompare(unpackLine(b).id)||a.localeCompare(b)).map(([key,quantity])=>{
 const {id,toppings}=unpackLine(key);
 return {id,quantity,...(toppings.length?{toppings}:{})};
});}
function availableToppings(id){
 const allowed=product(id)?.allowedToppings;
 return products.filter(p=>p.kind==='topping'&&!p.hidden&&(!Array.isArray(allowed)||allowed.includes(p.id)));
}
function toppingPrice(toppings){return toppings.reduce((sum,id)=>sum+(product(id)?.cents??0),0);}
function fulfillmentConflict(basket=cart){return $('mode').value==='delivery'&&[...basket.keys()].some(key=>{
 const {id,toppings}=unpackLine(key);return [id,...toppings].some(sku=>product(sku)?.pickupOnly===true);
});}
function adjustCandidate(key,quantity,previousKey=null,basket=cart){
 const candidate=new Map(basket);if(previousKey)candidate.delete(previousKey);
 const n=(candidate.get(key)??0)+quantity;
 if(n<=0)candidate.delete(key);else candidate.set(key,n);
 return candidate;
}
function swapCart(candidate){
 cart.clear();for(const [key,n] of candidate)cart.set(key,n);saveCart();
}
let toppingDialogState=null;
function openToppings(id,trigger,previousKey=null,optionsForPos=null){
 const locked=optionsForPos?.locked??(()=>checkoutHeld||checkoutBusy);
 const forDelivery=optionsForPos?false:$('mode').value==='delivery';
 const basket=optionsForPos?.basket??cart;
 if(locked())return;
 const dialog=$('topping-dialog'),p=product(id);if(!dialog||!p)return;
 const chosen=new Set(previousKey?unpackLine(previousKey).toppings:[]);
 const compatible=availableToppings(id);
 const options=[...compatible,...[...chosen].filter(sku=>!compatible.some(p=>p.id===sku)).map(sku=>({id:sku,name:(product(sku)?.name??'Topping')+' (ya no disponible para este waffle)',cents:product(sku)?.cents??0,hidden:true}))];
 const quantity=previousKey?(basket.get(previousKey)??1):(optionsForPos?.quantity??1);
 const label=$('topping-product'),list=$('topping-options'),total=$('topping-total'),notice=$('topping-notice'),save=$('topping-save');
 label.textContent=productTitle(p);
 list.replaceChildren();notice.textContent='';
 toppingDialogState={trigger,previousKey};
 const controls=[];
 const draw=()=>{
  const ids=toppingIds([...chosen]),key=lineKey(id,ids);
  const afterEdit=adjustCandidate(key,quantity,previousKey,basket);
  const invalidSelection=!validModifiers(id,ids),stockConflict=basketAboveAvailability(afterEdit);
  const deliveryBad=forDelivery&&[id,...ids].some(sku=>product(sku)?.pickupOnly===true);
  for(const [control,item] of controls)control.disabled=!control.checked&&(
   chosen.size>=maxToppings||productLimit(item)===0||forDelivery&&item.pickupOnly===true
  );
  total.textContent=(quantity>1?quantity+' piezas · ':'')+money((p.cents+toppingPrice(ids))*quantity);
  save.disabled=stockConflict||deliveryBad||invalidSelection;
  save.textContent=previousKey?'Guardar cambios':optionsForPos?'Agregar a la venta':'Agregar al carrito';
  notice.textContent=afterEdit.size>10?'Tu carrito puede tener hasta 10 combinaciones de productos.':deliveryBad?'Retira los toppings que son solo para recoger.':invalidSelection?'Quita los toppings que ya no están disponibles para este waffle.':stockConflict?'No hay suficientes piezas de esta combinación. Ajusta los toppings o la cantidad en el carrito.':chosen.size===maxToppings?'Puedes elegir hasta '+maxToppings+' toppings por waffle.':'';
 };
 for(const item of options){
  const choice=el('label','','topping-choice'),control=el('input'),text=el('span',productTitle(item));
  control.type='checkbox';control.value=item.id;control.checked=chosen.has(item.id);
  if(!optionsForPos&&item.pickupOnly===true)text.append(el('small','Solo para recoger'));
  if(!item.hidden&&productLimit(item)===0)text.append(el('small','Agotado'));
  controls.push([control,item]);control.addEventListener('change',()=>{if(control.checked)chosen.add(item.id);else chosen.delete(item.id);draw();});
  choice.append(control,text,el('strong','+ '+money(item.cents)));
  list.append(choice);
 }
 draw();
 save.onclick=()=>{
  if(save.disabled||locked())return;
  const key=lineKey(id,toppingIds([...chosen])),next=adjustCandidate(key,quantity,previousKey,basket);
  if(basketAboveAvailability(next)){draw();return;}
  dialog.close();
  if(optionsForPos){optionsForPos.apply(next,key);return;}
  swapCart(next);render(previousKey?{id:key,action:'edit'}:undefined);
  $('cart-announcement').textContent=(previousKey?'Actualizaste ':'Agregaste ')+productTitle(p)+' en tu carrito.';
 };
 dialog.showModal();$('topping-cancel').focus();
}
{
 const dialog=$('topping-dialog');
 if(dialog){
  $('topping-cancel').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
   const state=toppingDialogState;toppingDialogState=null;
   if(state?.trigger?.isConnected!==false&&!state?.trigger?.disabled)state?.trigger?.focus({preventScroll:true});
  });
 }
}
async function refreshCartMenu(){
 const snapshot=await api('/api/catalog');
 products=snapshot.catalog;stripe=snapshot.stripe;stripeMode=snapshot.stripeMode==='live'?'live':'test';privateStripeTrial=snapshot.privateStripeTrial===true;webCash=snapshot.webCash===true;deliveryFee=snapshot.deliveryFee??4000;ordersOpen=snapshot.ordersOpen!==false;cartNeedsRefresh=false;
 // Preserve unavailable attachment choices visibly unless the base product itself disappeared.
 for(const key of cart.keys())if(!product(unpackLine(key).id))cart.delete(key);
 saveCart();paintCatalog();
}
function ticketLineLabel(line){
 const names=(Array.isArray(line.toppings)?line.toppings:[]).map(t=>t.name).filter(Boolean);
 return names.length?line.name+' + '+names.join(', '):line.name;
}
function printThermal(rows,status=$('print-status')){
 const receipt=$('print-receipt');
 if(typeof window.print!=='function'){status.textContent='Este navegador no permite imprimir. Usa Chrome o Edge en el equipo conectado.';return;}
 receipt.replaceChildren(...rows.map(x=>x.cloneNode(true)));receipt.hidden=false;
 status.textContent='Selecciona la POS-58 en el diálogo. La caja no confirma si el papel salió.';
 try{window.print();}catch{receipt.replaceChildren();receipt.hidden=true;status.textContent='No se abrió el diálogo de impresión. Puedes reintentar sin registrar otra venta.';}
}
function showTicket(order,{reprint=false,onPrint=null}={}){
 const t=$('ticket');
 const rows=[el('h3','Garden Waffle'),el('p',reprint?'TICKET · COPIA':'TICKET · SIN VALIDEZ FISCAL'),el('p','Folio: '+order.folio.slice(0,8).toUpperCase()),el('p',new Date(order.created).toLocaleString('es-MX',{timeZone:'America/Hermosillo'})),...order.details.lines.map(l=>row(ticketLineLabel(l)+' × '+l.quantity,money(l.unit*l.quantity))),row('Total',money(order.total)),row('Efectivo',money(order.details.cash)),row('Cambio',money(order.details.change))];
 const actions=el('div','','ticket-actions');
 actions.append(button(reprint?'Reimprimir copia':'Imprimir ticket',()=>onPrint?onPrint(rows):printThermal(rows)),button('Copiar ticket',async()=>{
  const status=$('print-status'),text=['Garden Waffle','TICKET · SIN VALIDEZ FISCAL','Folio completo: '+order.folio,new Date(order.created).toLocaleString('es-MX',{timeZone:'America/Hermosillo'}),
    ...order.details.lines.map(l=>ticketLineLabel(l)+' × '+l.quantity+' · '+money(l.unit*l.quantity)),
    'Total: '+money(order.total),'Efectivo: '+money(order.details.cash),'Cambio: '+money(order.details.change)].join('\n');
  try{await navigator.clipboard.writeText(text);status.textContent='Ticket copiado. No se registró otra venta.';}
  catch{status.textContent='No se pudo copiar al portapapeles. El ticket sigue disponible en caja.';}
 }));
 t.hidden=false;t.replaceChildren(...rows,actions);
}
window.addEventListener('afterprint',()=>{const r=$('print-receipt');r.hidden=true;r.replaceChildren();});
function adjust(key,offset,focusCartControl){
 if(checkoutBusy||checkoutHeld)return;
 const next=adjustCandidate(key,offset);
 if(offset>0&&basketAboveAvailability(next)){msg.textContent=next.size>10?'Tu carrito puede tener hasta 10 combinaciones de productos.':'No puedes agregar más piezas con esos productos o toppings.';return;}
 swapCart(next);render(focusCartControl);
}
function basketAboveAvailability(basket){
 if(basket.size>10)return true;
 const counts=new Map();
 for(const [key,n] of basket){
  const {id,toppings}=unpackLine(key);
  if(product(id)?.modifierOnly||!validModifiers(id,toppings))return true;
  for(const sku of [id,...toppings])counts.set(sku,(counts.get(sku)??0)+n);
 }
 return [...counts].some(([sku,n])=>n>productLimit(product(sku)));
}
function row(left,right){const d=el('div','','row');d.append(el('span',left),el('strong',right));return d;}
function render(focusCartControl){
 const out=$('lines'),locked=checkoutBusy||checkoutHeld;out.replaceChildren();
 for(const p of products){const add=catalogAdd.get(p.id);if(add)add.disabled=locked||productLimit(p)===0;}
 for(const field of ['mode','customer','address','payment-method'])$(field).disabled=locked;
 const paymentChoice=$('payment-choice'),paymentSelect=$('payment-method');
 paymentChoice.hidden=!webCash;
 if(!webCash)paymentSelect.value='stripe';
 if(webCash&&!stripe)paymentSelect.value='cash';
 const payCash=webCash&&paymentSelect.value==='cash';
 let subtotal=0,count=0,restoreControl;
 for(const [key,n] of cart){
  const {id,toppings}=unpackLine(key),p=product(id);if(!p)continue;
  const amount=(p.cents+toppingPrice(toppings))*n;
  subtotal+=amount;count+=n;const title=productTitle(p),r=row(title+' × '+n,money(amount)), controls=el('div','','cart-qty');
  if(toppings.length)r.children[0].append(el('small',toppings.map(sku=>productLimit(product(sku))>0?productTitle(product(sku)):(product(sku)?productTitle(product(sku))+' (no disponible)':'Topping no disponible')).join(' · '),'cart-modifiers'));
  if(p.kind!=='topping'&&(availableToppings(id).length||toppings.length)){
   const edit=button('Editar toppings',()=>openToppings(id,edit,key));edit.className='text-action cart-edit';edit.disabled=locked;
   edit.setAttribute('aria-label','Editar toppings de '+title);edit.setAttribute('aria-haspopup','dialog');r.children[0].append(edit);
   if(focusCartControl?.id===key&&focusCartControl.action==='edit')restoreControl=edit;
  }
  for(const [action,offset] of [['minus',-1],['plus',1]]){
   const bt=button('',()=>adjust(key,offset,{id:key,action})),icon=el('span','','cart-qty-icon '+action);icon.setAttribute('aria-hidden','true');
   bt.className='cart-qty-button';bt.append(icon);bt.disabled=locked||(offset>0&&basketAboveAvailability(adjustCandidate(key,1)));
   bt.setAttribute('aria-label',(offset<0?(n===1?'Quitar ':'Reducir '):'Agregar ')+p.name+(toppings.length?' con '+toppings.map(sku=>product(sku)?.name??'topping no disponible').join(', '):''));controls.append(bt);
   if(focusCartControl?.id===key&&!bt.disabled&&(!restoreControl||action===focusCartControl.action))restoreControl=bt;
  }
  r.className+=' cart-line';r.append(controls);out.append(r);
 }
 if(!count)out.append(el('p','Tu carrito está vacío.'));
 const delivery=$('mode').value==='delivery',shipping=delivery&&count>0?deliveryFee:0;
 const selected=[...cart.keys()].map(key=>product(unpackLine(key).id)).filter(Boolean);
 const onlyExtras=count>0&&selected.every(p=>p.kind==='topping'&&p.pickupOnly!==true);
 const pickupConflict=fulfillmentConflict();
 const pickupHint='El chocolate y otros toppings marcados solo para recoger no se pueden pedir a domicilio. Cambia la modalidad o edita el carrito.';
 $('address-label').hidden=!delivery;$('address').required=delivery;
 $('pickup-checkout').hidden=delivery||!pickupAddress;
 $('count').textContent=count;
 const cartAmount=$('cart-link-total');cartAmount.hidden=!count;cartAmount.textContent=count?money(subtotal+shipping):'';
 $('totals').replaceChildren(row('Subtotal',money(subtotal)),row('Envío',money(shipping)),row('Total',money(subtotal+shipping)));
 $('shop-paused').hidden=ordersOpen;
 b.disabled=!ordersOpen||(!stripe&&!payCash)||!count||onlyExtras||pickupConflict||checkoutHeld||checkoutBusy||(!cartNeedsRefresh&&basketAboveAvailability(cart));
 b.textContent=checkoutBusy?(cartNeedsRefresh?'Actualizando menú…':'Preparando el pago…'):checkoutHeld?'Esperando confirmación…':cartNeedsRefresh?'Actualizar menú':payCash?'Pedir para pagar en efectivo':'Continuar con Stripe';
 b.formNoValidate=cartNeedsRefresh;
 if(pickupConflict&&!locked)msg.textContent=pickupHint;
 else if(onlyExtras&&!locked)msg.textContent='Agrega al menos un waffle para pedir extras.';
 else if([pickupHint,'Agrega al menos un waffle para pedir extras.'].includes(msg.textContent))msg.textContent='';
 if(focusCartControl){out.tabIndex=-1;(restoreControl??out).focus();}

}
let catalogReady=false,catalogLoading=false;
const menuRetry=$('menu-retry'),menuStatus=$('menu-status');
async function loadCatalog(){
 if(catalogLoading)return;
 catalogLoading=true;
 if(isStore){menuRetry.hidden=true;menuStatus.hidden=false;menuStatus.textContent='Cargando menú…';}
 try{
 const data=await api('/api/catalog');products=data.catalog;stripe=data.stripe;stripeMode=data.stripeMode==='live'?'live':'test';privateStripeTrial=data.privateStripeTrial===true;webCash=data.webCash===true;deliveryFee=data.deliveryFee??4000;ordersOpen=data.ordersOpen!==false;
 if(isStore){setPickupAddress(data.pickupAddress,data.pickupMapEmbed);showPromo(data.publicPromo);}
 paintCatalog();
 loadCart();catalogReady=true;
 if(isStore){menuStatus.hidden=true;menuStatus.textContent='';}
 if(basketAboveAvailability(cart))msg.textContent='El carrito contiene más piezas de las disponibles. Ajusta la cantidad para continuar.';
 if(privateStripeTrial)$('stripe-mode-banner').textContent=stripe?'Prueba privada de Stripe. Se aplicará un cobro real a la tarjeta. No se preparará ni entregará ningún pedido.':'Prueba privada de Stripe. Solo participantes autorizados pueden pagar.';
 else if(stripeMode==='live')$('stripe-mode-banner').textContent=stripe?'Pago seguro con tarjeta en Stripe. El total se cobra en pesos mexicanos.':'El pago en línea no está disponible.';
 if(!stripe&&!webCash)msg.textContent=privateStripeTrial?'Para continuar, inicia la sesión privada autorizada en Caja.':'El pago en línea no está disponible. Puedes consultar el menú y tu carrito.';
 const q=new URLSearchParams(location.search);
 if(isStore&&q.has('pedido'))void checkReturnedPayment(q.get('pedido'));
 else if(isStore&&q.has('promo_cancelada')&&publicPromo){location.hash='promocion';}
 else if(isStore&&q.has('cancelado')){msg.textContent='Saliste del pago. Tu carrito se conserva.';location.hash='carrito';}
 }catch(e){
  if(isStore){menuStatus.textContent='No se pudo cargar el menú. Puedes reintentar sin perder tu carrito.';menuRetry.hidden=false;}
  else msg.textContent=e.message;
 }finally{catalogLoading=false;render();}
}
if(isStore){
 menuRetry.addEventListener('click',loadCatalog);
 $('promo-form')?.addEventListener('submit',async e=>{
  e.preventDefault();
  if(promoInFlight||!publicPromo||!['available','reserved'].includes(publicPromo.state))return;
  const name=$('promo-name').value.trim(),button=$('promo-checkout'),message=$('promo-message');
  if(!name)return;
  promoIntent??=crypto.randomUUID();
  try{sessionStorage.setItem(promoStorage,promoIntent);}catch{}
  promoInFlight=true;button.disabled=true;message.hidden=false;message.textContent='Abriendo el pago de la promoción…';
  try{
   const data=await api('/api/checkout/promo',{body:{name,requestId:promoIntent,code:publicPromo.code,expectedCents:publicPromo.cents,expectedStripeMode:'live'}});
   location.assign(data.url);
  }catch(error){
   if(['checkout_expired','checkout_failed','checkout_paid','promo_reserved','promo_used','promo_unavailable','promo_price_changed'].includes(error.code)){
    clearPromoIntent();
    try{const menu=await api('/api/catalog');showPromo(menu.publicPromo);}catch{}
   }
   message.hidden=false;message.textContent=error.message;
  }finally{promoInFlight=false;button.disabled=!publicPromo||!['available','reserved'].includes(publicPromo.state);}
 });
}

await loadCatalog();
$('tracking-refresh').addEventListener('click',refreshTracking);
$('order').addEventListener('input',()=>{if(catalogReady)saveCart();render();});
$('order').addEventListener('submit',async e=>{
 e.preventDefault();if(fulfillmentConflict()||items().length&&items().every(({id})=>product(id)?.kind==='topping'&&product(id)?.pickupOnly!==true)){render();return;}if(!catalogReady||!cart.size||!ordersOpen||privateStripeTrial&&!stripe||checkoutBusy||checkoutHeld||(!cartNeedsRefresh&&basketAboveAvailability(cart)))return;checkoutBusy=true;render();
 try{
  if(cartNeedsRefresh){
   try{await refreshCartMenu();msg.textContent='Menú actualizado. Revisa tu carrito antes de continuar.';}
   catch{msg.textContent='No se pudo actualizar el menú. Tu carrito se conserva y no se inició ningún pago.';}
   return;
  }
  const payload={items:items(),mode:$('mode').value,name:$('customer').value.trim(),address:$('mode').value==='delivery'?$('address').value.trim():'',...(webCash&&$('payment-method').value==='cash'?{paymentMethod:'cash'}:{})};
  if(privateStripeTrial){
   if(!window.confirm('Prueba privada: se realizará un cobro real con tarjeta. No se preparará ni entregará nada. ¿Continuar?'))return;
  }
  if(stripeMode==='live'&&payload.paymentMethod!=='cash')payload.expectedStripeMode='live';
  const requestId=await checkoutId(payload);
  const data=await api('/api/checkout',{body:{requestId,...payload,expectedUnits:expectedUnits(payload.items)}});
  checkoutFolio=data.folio;saveCart();
  if(payload.paymentMethod==='cash'){window.history?.replaceState(null,'','/?pedido='+encodeURIComponent(data.folio));await checkReturnedPayment(data.folio);return;}
  location.assign(data.url);
 }catch(error){
  msg.textContent=error.network?'Se perdió la conexión antes de confirmar el estado del pedido. Tu carrito se conserva. Cuando vuelva la conexión, reintenta con los mismos datos.':error.message;
  if(error.code==='store_closed')ordersOpen=false;
  if(error.code==='checkout_mode_changed'){checkoutIntent=null;checkoutFolio=null;cartNeedsRefresh=true;saveCart();}
  if(['inventory_unavailable','menu_price_changed','topping_incompatible'].includes(error.code)){
   cartNeedsRefresh=true;
   try{await refreshCartMenu();}
   catch{msg.textContent='Cambió el menú y no se pudo actualizar. Tu carrito se conserva y no se inició ningún pago.';}
  }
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
 const labels={web:'Web',pos:'Caja',instagram:'Instagram',whatsapp:'WhatsApp'},payments={paid:'Pagado',unpaid:'Pendiente',cash:'Efectivo',refunded:'Reembolsado'};
 const refundLabels={none:'Sin reembolso',partial:'Reembolso parcial',full:'Reembolso total',pending:'Reembolso en proceso',failed:'Reembolso fallido',submitting:'Enviando',requires_action:'Requiere acción',succeeded:'Completado',canceled:'Cancelado'};
 const posCart=new Map(),quickButtons=new Map(),refundAttempts=new Map(),refundLocks=new Set(),fulfillmentLocks=new Set();
 const kitchenMessage=$('kitchen-message'),inventoryMessage=$('inventory-message');
 const views={pos:'panel-pos',crm:'crm',kitchen:'kitchen',menu:'operator-menu',inventory:'inventory','cash-register':'cash-register'};
 const actions={preparing:'Marcar en preparación',ready_pickup:'Marcar listo para recoger',out_for_delivery:'Marcar en reparto',completed:'Completar entrega'};
 const stockLabels={untracked:'Sin receta',deducted:'Descontado',hold:'Retenido por stock'};
 const printerConnection=$('printer-connection'),receiptQueue=$('receipt-queue-status');
 const printMonitorReconnect=$('print-monitor-reconnect');
 const printMonitorHelp=$('print-monitor-help'),printMonitorCheck=$('print-monitor-check'),printMonitorCheckNote=$('print-monitor-check-note');
 const printMonitor=$('print-monitor'),printMonitorTitle=$('print-monitor-title'),printMonitorDetail=$('print-monitor-detail'),printMonitorOrders=$('print-monitor-orders');
 let receiptOrder=null,printPoll=null,connectionLoaded=false,printReading=false,printRerun=false;
 let kitchenTick=null,currentView='pos',inventory=null,inventoryBusy=false,inventoryTicket=0,recipeDraft=new Map(),recipeProduct='',movementIntent=null;
 let posRetry=null,orders=[],selected=null,loading=false,active=false,savePending=false,version=0,orderRevision=0;
 const ol=$('order-detail'),orderButtons=new Map();
 function dismissOrderDetail(restore=true){
  const previous=selected;selected=null;
  if(ol.open)ol.close();
  ol.hidden=true;ol.replaceChildren();
  if(restore&&previous)(orderButtons.get(previous)??$('recent')).focus({preventScroll:true});
 }
 ol.addEventListener('cancel',e=>{e.preventDefault();dismissOrderDetail();});
 const shopToggle=$('shop-toggle'),shopStatus=$('shop-status'),cashToday=$('cash-today');
 let shopState=null,shopChannels='web',shopBusy=false,menuBusy=false;
 let registerState=null,registerBusy=false,registerReading=false,registerTicket=0,registerIntent=null;
 const registerMsg=$('cash-register-message'),registerRefresh=$('cash-register-refresh');
 const registerContent=$('cash-register-content'),registerActive=$('cash-active'),registerOpen=$('cash-open-form'),registerClose=$('cash-close-form');
 const registerOpening=$('cash-opening'),registerCounted=$('cash-counted'),registerNote=$('cash-close-note'),registerHistory=$('cash-register-history');
 const registerOpenButton=$('cash-open-submit'),registerCloseButton=$('cash-close-submit');
 const registerLimit=1_000_000_000;
 const registerAmount=field=>{
  const m=/^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(String(field.value).trim());
  if(!m)return null;
  const v=Number(m[1])*100+Number((m[2]??'').padEnd(2,'0'));return v<=registerLimit?v:null;
 };
 const signedMoney=v=>v===0?money(v):((v<0?'−':'+')+money(Math.abs(v)));
 const differenceText=v=>v===0?'Sin diferencia · '+money(0):(v<0?'Faltante · ':'Sobrante · ')+signedMoney(v);
 function cashMetric(label,value){const d=el('div','','register-metric');d.append(el('dt',label),el('dd',value));return d;}
 function safeRegister(raw){
  const validShift=s=>s&&typeof s.id==='string'&&typeof s.openedAt==='string'&&[s.openingCents,s.salesCents,s.expectedCents].every(Number.isSafeInteger);
  if(!raw||!(raw.active===null||validShift(raw.active))||!Array.isArray(raw.history))throw Error('No se pudo leer el corte de caja.');
  return {...raw,history:raw.history.filter(s=>validShift(s)&&typeof s.closedAt==='string'&&Number.isSafeInteger(s.countedCents)&&Number.isSafeInteger(s.differenceCents))};
 }
 function drawRegisterControls(){
  const shift=registerState?.active,openAmount=registerAmount(registerOpening),counted=registerAmount(registerCounted);
  const locked=registerBusy||registerReading||!!registerIntent;
  registerOpening.disabled=locked;registerCounted.disabled=locked;registerNote.disabled=locked;
  registerRefresh.disabled=registerBusy||registerReading;
  registerOpenButton.disabled=registerBusy||registerReading||!registerState||!!shift||openAmount===null;
  registerCloseButton.disabled=registerBusy||registerReading||!shift||counted===null;
  registerOpenButton.textContent=registerIntent?.action==='open'?'Reintentar apertura':'Abrir turno';
  registerCloseButton.textContent=registerIntent?.action==='close'?'Reintentar el mismo corte':'Guardar corte y cerrar turno';
  const d=counted!==null&&shift?counted-shift.expectedCents:null,preview=$('cash-difference');
  preview.textContent=d===null?'Sin conteo':differenceText(d);
  preview.setAttribute('data-result',d===null?'neutral':d===0?'match':d<0?'short':'over');
 }
 function renderRegister(snapshot){
  const priorId=registerState?.active?.id,safe=safeRegister(snapshot),newId=safe.active?.id;
  registerState=safe;
  if(priorId!==newId){registerCounted.value='';registerNote.value='';}
  if(registerIntent?.action==='close'&&(safe.history.some(x=>x.id===registerIntent.body.shiftId)||newId!==registerIntent.body.shiftId))registerIntent=null;
  if(registerIntent?.action==='open'&&safe.active)registerIntent=null;
  registerContent.hidden=false;registerOpen.hidden=!!safe.active;registerActive.hidden=!safe.active;
  if(safe.active){
   const s=safe.active;registerOpening.value='';
   $('cash-opened-at').textContent='Apertura: '+date(s.openedAt);
   $('cash-active-metrics').replaceChildren(cashMetric('Fondo inicial',money(s.openingCents)),cashMetric('Ventas en efectivo',money(s.salesCents)),cashMetric('Efectivo esperado',money(s.expectedCents)));
  }else{
   $('cash-active-metrics').replaceChildren();$('cash-opened-at').textContent='';
  }
  const history=safe.history.slice().sort((a,b)=>b.closedAt.localeCompare(a.closedAt));
  registerHistory.replaceChildren();
  if(!history.length)registerHistory.append(el('li','Todavía no hay cierres registrados.','ops-hint'));
  for(const s of history){
   const entry=el('li','','register-history-item'),heading=el('strong','Cierre: '+date(s.closedAt)),metrics=el('dl','','register-metrics');
   metrics.append(cashMetric('Fondo inicial',money(s.openingCents)),cashMetric('Ventas en efectivo',money(s.salesCents)),cashMetric('Esperado',money(s.expectedCents)),cashMetric('Contado',money(s.countedCents)));
   entry.append(heading,el('p','Apertura: '+date(s.openedAt),'ops-hint'),el('p',differenceText(s.differenceCents),'register-result'),metrics);
   if(typeof s.note==='string'&&s.note)entry.append(el('p','Nota: '+s.note,'ops-hint'));
   registerHistory.append(entry);
  }
  drawRegisterControls();
 }
 function resetRegister(){
  registerState=null;registerReading=false;registerBusy=false;registerTicket++;registerIntent=null;
  registerContent.hidden=true;registerOpen.hidden=true;registerActive.hidden=true;registerHistory.replaceChildren();
  $('cash-active-metrics').replaceChildren();$('cash-opened-at').textContent='';
  registerOpening.value='';registerCounted.value='';registerNote.value='';registerMsg.textContent='';
  drawRegisterControls();
 }
 async function loadRegister(){
  if(!active||registerBusy||registerReading)return;
  const epoch=version,ticket=++registerTicket;registerReading=true;drawRegisterControls();
  registerMsg.textContent='Consultando el corte…';
  try{
   const snapshot=await api('/api/operators/cash-register');
   if(active&&epoch===version&&ticket===registerTicket){
    const awaiting=registerIntent;
    renderRegister(snapshot);
    registerMsg.textContent=awaiting&&!registerIntent?'El turno ya aparece actualizado.':
     registerIntent?'Verifica el estado o reintenta el mismo movimiento.':'';
   }
  }catch(error){if(ticket===registerTicket)handle(error,registerMsg,epoch);}
  finally{if(ticket===registerTicket){registerReading=false;drawRegisterControls();}}
 }
 async function submitRegister(e,action){
  e.preventDefault();
  if(!active||!registerState||registerReading||registerBusy)return;
  if(registerIntent&&registerIntent.action!==action)return;
  const shift=registerState.active,value=registerAmount(action==='close'?registerCounted:registerOpening);
  if(value===null||action==='close'&&!shift||action==='open'&&shift){registerMsg.textContent='Indica un monto válido en pesos y centavos.';return;}
  if(!registerIntent){
   const requestId=crypto.randomUUID();
   registerIntent={action,body:action==='open'?{requestId,openingCents:value}:
    {requestId,shiftId:shift.id,countedCents:value,expectedCents:shift.expectedCents,note:registerNote.value.trim()}};
  }
  const epoch=version,ticket=++registerTicket;registerBusy=true;drawRegisterControls();
  registerMsg.textContent=action==='open'?'Abriendo el turno…':'Guardando el corte…';
  let reloadRegister=false,focusAfter=null;
  try{
   const snapshot=await api('/api/operators/cash-register/'+action,{body:registerIntent.body});
   if(!active||epoch!==version||ticket!==registerTicket)return;
   renderRegister(snapshot);registerIntent=null;
   registerMsg.textContent=action==='open'?'Turno abierto.':'Corte guardado y turno cerrado.';
   focusAfter=action==='open'?registerCounted:registerRefresh;
  }catch(error){
   if(epoch!==version||ticket!==registerTicket)return;
   if(error.status&&error.status<500&&error.status!==429){registerIntent=null;reloadRegister=error.status===409;}
   handle(error,registerMsg,epoch);
   if(registerIntent)registerMsg.textContent='No se confirmó el movimiento. Actualiza el corte o reintenta el mismo registro.';
  }finally{
   if(ticket===registerTicket){
    registerBusy=false;drawRegisterControls();focusAfter?.focus();
    if(reloadRegister){const conflict=registerMsg.textContent;void loadRegister().then(()=>{if(active&&epoch===version&&!registerMsg.textContent)registerMsg.textContent=conflict;});}
   }
  }
 }
 registerRefresh.addEventListener('click',loadRegister);
 registerOpen.addEventListener('submit',e=>submitRegister(e,'open'));
 registerClose.addEventListener('submit',e=>submitRegister(e,'close'));
 registerOpening.addEventListener('input',drawRegisterControls);registerCounted.addEventListener('input',drawRegisterControls);
 const menuList=$('operator-menu-list'),menuMessage=$('operator-menu-message'),menuReload=$('operator-menu-refresh'),menuNew=$('operator-menu-new'),menuAdd=$('operator-menu-add');
 const menuRows=new Map();
 let menuCurrent=null;
 function closeMenuEditor({restore=true}={}){
  const previous=menuCurrent;if(!previous)return;
  previous.slot.hidden=true;previous.slot.replaceChildren();
  previous.toggle.setAttribute('aria-expanded','false');menuCurrent=null;
  if(restore)previous.toggle.focus({preventScroll:true});
 }
 function showMenu(rows){
  if(!Array.isArray(rows))throw Error('No se pudo leer el menú.');
  closeMenuEditor({restore:false});products=rows;paintCatalog();renderSale();menuList.replaceChildren();menuRows.clear();
  if(!rows.length){menuList.append(el('p','El menú todavía no tiene productos.'));return;}
  for(const p of rows){
   const card=el('article','','ops-menu-row'),summary=el('div','','ops-menu-summary'),info=el('div'),title=el('strong',productTitle(p));
   const stock=p.hidden?'Oculto':p.paused||p.available===0?'Agotado':'Disponible';
   info.append(title,el('small',(p.kind==='topping'?'Extra':'Producto')+' · '+money(p.cents)+' · '+stock));
   const slot=el('div','','ops-menu-slot');slot.id='menu-editor-'+p.id;slot.hidden=true;
   const control=button('Editar',()=>{if(!active||menuBusy)return;if(menuCurrent?.id===p.id)closeMenuEditor();else openMenuEditor(p,slot,control);});
   control.className='outline';control.setAttribute('aria-label','Editar '+productTitle(p));control.setAttribute('aria-expanded','false');control.setAttribute('aria-controls',slot.id);
   summary.append(info,control);card.append(summary,slot);menuList.append(card);menuRows.set(p.id,control);
  }
 }
 function openMenuEditor(p,slot,toggle){
  closeMenuEditor({restore:false});const editor=menuEditor(p);
  menuCurrent={id:p.id??'new',slot,toggle};slot.hidden=false;slot.replaceChildren(editor);
  toggle.setAttribute('aria-expanded','true');editor.querySelector?.('input')?.focus({preventScroll:true});
 }
 function menuEditor(p){
   const fresh=!p.id;
   const form=el('form','','menu-editor'),priceLabel=el('label','Precio (MXN)'),price=el('input');
   price.type='number';price.inputMode='decimal';price.min='0.01';price.max='10000';price.step='0.01';price.required=true;price.value=fresh?'':(p.cents/100).toFixed(2);priceLabel.append(price);
   const state=el('label','Marcar como agotado','menu-check'),paused=el('input');paused.type='checkbox';paused.checked=p.paused===true;state.append(paused);
   const submit=el('button',fresh?'Crear producto':'Guardar cambios','btn');submit.type='submit';
   const field=(label,value,max,required=false)=>{const wrap=el('label',label),input=el('input');input.value=value??'';input.maxLength=max;input.required=required;wrap.append(input);return [wrap,input];};
   const [nameWrap,name]=field('Nombre',p.title??p.name,70,true);
   const [descWrap,description]=field('Descripción',p.description,240);
   const [tagWrap,tag]=field('Categoría',p.tag,30);
   const typeWrap=el('label','Tipo'),kind=el('select');
   for(const [value,label] of [['waffle','Producto'],['topping','Extra del pedido']]){const op=el('option',label);op.value=value;kind.append(op);}
   kind.value=p.kind??'waffle';typeWrap.append(kind);
   const hiddenWrap=el('label','Ocultar de la tienda y de Caja','menu-check'),hidden=el('input');hidden.type='checkbox';hidden.checked=p.hidden===true;hiddenWrap.append(hidden);
   const extraFields=el('details','','menu-extra-fields');extraFields.append(el('summary','Descripción, categoría y visibilidad'),descWrap,tagWrap,hiddenWrap);
   if(fresh)form.append(el('h3','Nuevo producto'),el('p','Elige «Extra del pedido» si se agregará a un pedido como complemento.','ops-hint'));
   form.append(nameWrap,priceLabel);
   if(fresh)form.append(typeWrap);
   form.append(state,extraFields);
   const cancel=button('Cancelar',()=>{if(!menuBusy)closeMenuEditor();});cancel.className='outline';
   const actions=el('div','','menu-actions');actions.append(submit,cancel);form.append(actions);
   const status=el('p','','message');status.setAttribute('role','status');form.append(status);
   form.addEventListener('submit',async e=>{
    e.preventDefault();if(menuBusy||!active)return;
    const amount=cents(price.value),title=name.value.trim();
    if(!title||!amount||amount>1000000){status.textContent='Escribe el nombre y un precio entre $0.01 y $10,000 MXN.';return;}
    const epoch=version;menuBusy=true;submit.disabled=true;menuReload.disabled=true;menuAdd.disabled=true;cancel.disabled=true;
    try{
     const id=fresh?(form.dataset.menuId??='item_'+crypto.randomUUID().replaceAll('-','').slice(0,24)):p.id;
     const details={title,description:description.value.trim(),tag:tag.value.trim(),kind:kind.value,hidden:hidden.checked};
     const extra=fresh?{create:true,details}:details.title!==(p.title??p.name)||details.description!==(p.description??'')||details.tag!==(p.tag??'')||details.hidden!==!!p.hidden?{details}:{};
     const result=await api('/api/operators/menu/'+encodeURIComponent(id),{body:{cents:amount,paused:paused.checked,revision:p.revision,...extra}});
     if(active&&epoch===version){showMenu(result.catalog);menuMessage.textContent=fresh?'Producto agregado.':'Menú actualizado.';(menuRows.get(id)??menuAdd).focus({preventScroll:true});}
    }catch(error){handle(error,status,epoch);}
    finally{menuBusy=false;submit.disabled=false;menuReload.disabled=false;menuAdd.disabled=false;cancel.disabled=false;}
   });
   return form;
 }
 menuAdd.addEventListener('click',()=>{
  if(!active||menuBusy)return;
  if(menuCurrent?.id==='new'){closeMenuEditor();return;}
  openMenuEditor({revision:0},menuNew,menuAdd);
 });
 async function loadOperatorMenu(){
  if(!active||menuBusy)return;const epoch=version;menuBusy=true;menuReload.disabled=true;
  try{const result=await api('/api/operators/menu');if(active&&epoch===version){showMenu(result.catalog);menuMessage.textContent='Menú actualizado.';}}
  catch(error){handle(error,menuMessage,epoch);}
  finally{menuBusy=false;menuReload.disabled=false;}
 }
 menuReload.addEventListener('click',loadOperatorMenu);
 function showShop(state,channels){
  if(typeof state!=='boolean')return;
  if(Array.isArray(channels)){
   const parts=['web',...(channels.includes('instagram')?['Instagram']:[]),...(channels.includes('whatsapp')?['WhatsApp']:[])];
   shopChannels=parts.length===1?parts[0]:parts.slice(0,-1).join(', ')+(parts.at(-1)==='Instagram'?' e ':' y ')+parts.at(-1);
  }
  shopState=state;shopToggle.hidden=false;
  shopToggle.textContent=(state?'Pausar pedidos en ':'Reanudar pedidos en ')+shopChannels;
  shopStatus.setAttribute('data-state',state?'open':'paused');
  shopStatus.textContent=state?'Recibiendo pedidos en '+shopChannels+'.':'Nuevos pedidos en pausa en '+shopChannels+'. Los anteriores se siguen atendiendo.';
 }
 async function refreshOperatorSummary(epoch){
  void refreshLowStock(epoch);
  const [shop,totals]=await Promise.allSettled([api('/api/operators/shop'),api('/api/operators/cash-summary')]);
  if(!active||epoch!==version)return;
  if(!shopBusy&&shop.status==='fulfilled')showShop(shop.value.ordersOpen,shop.value.channels);
  if(cashToday&&totals.status==='fulfilled'&&Number.isSafeInteger(totals.value?.totalCents)&&Number.isSafeInteger(totals.value?.sales)){
   const v=totals.value;cashToday.textContent='Efectivo de mostrador hoy (Sonora): '+money(v.totalCents)+' · '+v.sales+' '+(v.sales===1?'venta':'ventas')+'.';cashToday.hidden=false;
  }
 }
 shopToggle.addEventListener('click',async()=>{
  if(!active||shopBusy||shopState===null)return;
  if(shopState&&!window.confirm('¿Pausar nuevos pedidos en '+shopChannels+'? Los pedidos que ya entraron se siguen atendiendo.'))return;
  const epoch=version;shopBusy=true;shopToggle.disabled=true;
  try{const v=await api('/api/operators/shop',{body:{ordersOpen:!shopState}});if(active&&epoch===version)showShop(v.ordersOpen,v.channels);}
  catch(error){if(active&&epoch===version){shopStatus.removeAttribute('data-state');shopStatus.textContent='No se confirmó el cambio. Actualiza Pedidos para verificar si la tienda está abierta.';shopState=null;shopToggle.hidden=true;}}
  finally{shopBusy=false;shopToggle.disabled=false;}
 });

 const transferLabels={needsReceipt:'Transferencia · requiere cotejo',pendingReview:'Transferencia · requiere cotejo',approved:'Transferencia verificada',rejected:'Transferencia rechazada'};
 const isTransfer=o=>o.source==='instagram'&&(o.paymentMethod==='transfer'||o.transferReview!=null);
 const transferHeld=o=>isTransfer(o)&&(o.transferReview?.status!=='approved'||o.payment!=='paid');
 const transferStatus=$('transfer-monitor-status'),transferOpen=$('transfer-monitor-open'),transferSound=$('transfer-monitor-sound');
 const AudioEngine=window.AudioContext??window.webkitAudioContext;
 let transferTimer=null,transferReading=false,transferSnapshot=null,pendingTransfers=[],transferAudio=null,soundBusy=false,transferReadId=0,transferAppliedId=0;
 if(!AudioEngine)transferSound.hidden=true;
 function tone(){
  if(transferAudio?.state!=='running')return false;
  try{
   const audio=transferAudio,now=audio.currentTime;
   for(const [offset,frequency] of [[0,740],[.18,988]]){
    const start=now+offset,osc=audio.createOscillator(),gain=audio.createGain();
    osc.frequency.value=frequency;osc.connect(gain);gain.connect(audio.destination);
    gain.gain.setValueAtTime(.001,start);gain.gain.exponentialRampToValueAtTime(.16,start+.02);
    gain.gain.exponentialRampToValueAtTime(.001,start+.15);
    osc.addEventListener('ended',()=>{osc.disconnect();gain.disconnect();},{once:true});
    osc.start(start);osc.stop(start+.16);
   }
   return true;
  }catch{return false;}
 }
 function soundState(enabled){
  transferSound.setAttribute('aria-pressed',String(enabled));
  transferSound.textContent=enabled?'Silenciar avisos':'Activar sonido';
 }
 transferSound.addEventListener('click',async()=>{
  if(!active||!AudioEngine||soundBusy)return;
  if(transferSound.getAttribute('aria-pressed')==='true'){soundState(false);return;}
  const epoch=version;
  soundBusy=true;
  try{
   transferAudio??=new AudioEngine();
   await transferAudio.resume();
   if(active&&epoch===version)soundState(tone());
  }catch{if(epoch===version)soundState(false);}
  finally{soundBusy=false;}
 });
 function resetTransferMonitor(){
  if(transferTimer!==null)window.clearTimeout(transferTimer);
  transferTimer=null;transferSnapshot=null;pendingTransfers=[];
  transferOpen.hidden=true;transferStatus.textContent='Consultando transferencias…';
  soundState(false);
  if(transferAudio){const audio=transferAudio;transferAudio=null;void audio.close?.().catch(()=>{});}
 }
 function showTransferMonitor(snapshot){
  const pending=snapshot.filter(o=>isTransfer(o)&&o.payment==='unpaid'&&['needsReceipt','pendingReview'].includes(o.transferReview?.status));
  const next=new Map(pending.map(o=>[o.folio,o.transferReview.receiptVersion??'']));
  const arrived=transferSnapshot&&pending.some(o=>!transferSnapshot.has(o.folio)||
   (o.transferReview.notReflectedAt&&next.get(o.folio)&&next.get(o.folio)!==transferSnapshot.get(o.folio)));
  const n=pending.length,message=n===1?'1 transferencia por comprobar':n>1?n+' transferencias por comprobar':'Sin transferencias por comprobar';
  transferSnapshot=next;pendingTransfers=pending;
  if(transferStatus.textContent!==message)transferStatus.textContent=message;
  transferOpen.hidden=!n;
  if(arrived&&transferSound.getAttribute('aria-pressed')==='true'&&!tone())soundState(false);
 }
 function scheduleTransferMonitor(){
  if(!active||transferReading||transferTimer!==null||!window.setTimeout)return;
  transferTimer=window.setTimeout(()=>{transferTimer=null;return pollTransferMonitor();},10000);
 }
 async function pollTransferMonitor(){
  if(!active||transferReading)return;
  if(transferTimer!==null){window.clearTimeout(transferTimer);transferTimer=null;}
  if(loading){scheduleTransferMonitor();return;}
  const epoch=version,revision=orderRevision,readId=++transferReadId;transferReading=true;
  try{
   const result=await api('/api/operators/orders');
   if(active&&epoch===version&&revision===orderRevision&&readId>transferAppliedId){transferAppliedId=readId;showTransferMonitor(result.orders);}
  }catch(error){
   if(active&&epoch===version&&readId>transferAppliedId){
    if(error.status===401)handle(error,transferStatus,epoch);
    else transferStatus.textContent=pendingTransfers.length?'Último dato: '+pendingTransfers.length+' por comprobar. No se pudo actualizar.':'No se pudieron actualizar las transferencias. Se reintentará.';
   }
  }finally{transferReading=false;scheduleTransferMonitor();}
 }
 transferOpen.addEventListener('click',async()=>{
  if(!active)return;
  await pollTransferMonitor();
  if(!active||!pendingTransfers.length)return;
  const order=pendingTransfers[0];
  switchView('crm');selected=order.folio;
  const index=orders.findIndex(o=>o.folio===order.folio);
  if(index===-1)orders=[order,...orders];
  else orders[index]=order;
  if(!shownOrders().some(o=>o.folio===order.folio))for(const id of ['crm-search','crm-source','crm-pay','crm-stage'])$(id).value='';
  renderOrders();
 });
 const remoteCashOrder=o=>['web','whatsapp','instagram'].includes(o.source)&&o.payment==='cash'&&['cash_due','cash_received'].includes(o.checkoutStatus);
 const paymentLabel=o=>o.privateStripeTrial?(o.payment==='paid'?'Pagado · prueba privada Stripe':'Pendiente · prueba privada Stripe'):isTransfer(o)?(transferLabels[o.transferReview?.status]??'Transferencia · en espera'):(o.source==='web'||remoteCashOrder(o))&&checkoutLabels[o.checkoutStatus]?checkoutLabels[o.checkoutStatus]:(payments[o.payment]??o.payment);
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
   resetRegister();resetTransferMonitor();
   stopPrintPolling();printRerun=false;if(printMonitorCheckNote){printMonitorCheckNote.textContent='';printMonitorCheckNote.hidden=true;}if(printMonitor)printMonitor.hidden=true;receiptOrder=null;connectionLoaded=false;printerConnection.textContent='Consultando la impresión automática…';receiptQueue.hidden=true;
   closeMenuEditor({restore:false});menuList.replaceChildren();menuRows.clear();menuMessage.textContent='';
   shopState=null;shopChannels='web';shopToggle.hidden=true;shopStatus.removeAttribute('data-state');shopStatus.textContent='Consultando canales de pedidos…';$('kitchen-sync').textContent='Sin actualización confirmada.';if(cashToday){cashToday.hidden=true;cashToday.textContent='';}
   $('stock-alert').hidden=true;$('stock-alert').textContent='';lowStockRevision++;
   inventory=null;inventoryTicket++;inventoryBusy=false;inventoryControls(false);recipeDraft.clear();recipeProduct='';movementIntent=null;$('inventory-content').hidden=true;
   for(const id of ['stock-list','recipe-lines','movement-list','movement-ingredient','recipe-ingredient','recipe-product'])$(id).replaceChildren();
   for(const id of ['ingredient-name','movement-note','movement-quantity','recipe-quantity'])$(id).value='';
   $('recipe-availability').textContent='';$('recipe-quantity-label').textContent='Cantidad por pieza';inventoryMessage.textContent='';kitchenMessage.textContent='';switchView('pos');
   $('key').value='';orders=[];selected=null;if($('topping-dialog')?.open)$('topping-dialog').close();posCart.clear();posRetry=null;refundAttempts.clear();transferIntents.clear();renderOrders();renderSale();
   $('ticket').hidden=true;$('ticket').replaceChildren();$('print-receipt').replaceChildren();$('print-receipt').hidden=true;$('print-status').textContent='';cash.value='';
   posMessage.textContent='';crmMessage.textContent='';
  }else{renderSale();scheduleTransferMonitor();}
 }
 function handle(error,target,epoch=version){
  if(epoch!==version)return;
  if(error.status===401){setSession(false,'La sesión expiró. Vuelve a entrar.');$('key').focus();}
  else target.textContent=error.message;
 }
 function switchView(view){
  if(view!=='crm'&&selected)dismissOrderDetail(false);
  if(view!=='menu')closeMenuEditor({restore:false});
  currentView=view;
  for(const [name,id] of Object.entries(views)){$(id).hidden=name!==view;$('view-'+name).setAttribute('aria-pressed',String(name===view));}
  if(active&&view==='cash-register')void loadRegister();
  if(active&&view==='menu')void loadOperatorMenu();
  if(active&&view==='inventory')void refreshInventory();
  if(view!=='kitchen')stopKitchenTick();
  if(view==='kitchen'){scheduleKitchen();if(canReadKitchen()&&!fulfillmentLocks.size)void refresh({background:true});}
  if(active)void checkPrinter();
 }
 function kitchenHasKeyboardFocus(){const focus=document.activeElement;return !!(focus?.matches?.(':focus-visible')&&$('kitchen-list').contains(focus));}
 function stopKitchenTick(){
  if(kitchenTick!==null){window.clearTimeout(kitchenTick);kitchenTick=null;}
 }
 const canReadKitchen=()=>active&&currentView==='kitchen'&&!document.hidden;
 async function readKitchenInBackground(){
  try{if(canReadKitchen()&&!fulfillmentLocks.size&&!kitchenHasKeyboardFocus())await refresh({background:true});}
  finally{scheduleKitchen();}
 }
 function scheduleKitchen(){
  if(!canReadKitchen()||kitchenTick!==null||!window.setTimeout)return;
  kitchenTick=window.setTimeout(()=>{kitchenTick=null;return readKitchenInBackground();},15000);
 }
 document.addEventListener?.('visibilitychange',()=>{
  if(!document.hidden&&active&&(currentView!=='kitchen'||kitchenHasKeyboardFocus()))void pollTransferMonitor();
  if(document.hidden){stopKitchenTick();stopPrintPolling();}
  else if(active){void checkPrinter();if(canReadKitchen())void readKitchenInBackground();}
 });
 function operatorMessage(){return currentView==='kitchen'?kitchenMessage:crmMessage;}
 function nextStage(order){
  if(order.privateStripeTrial||order.otherStripeEnvironment||transferHeld(order)||!['paid','cash'].includes(order.payment)||['full','pending'].includes(order.refundStatus)||order.inventoryStatus==='hold')return null;
  const sequence=stages[order.fulfillment]??[],step=sequence.indexOf(order.fulfillmentStatus);
  return step>=0?sequence[step+1]??null:null;
 }
 function isInventoryHold(order){return !order.privateStripeTrial&&!order.otherStripeEnvironment&&!transferHeld(order)&&order.inventoryStatus==='hold'&&!['full','pending'].includes(order.refundStatus);}
 function comandaRows(order){return [el('h3','Garden Waffle'),el('p',remoteCashOrder(order)&&['whatsapp','instagram'].includes(order.source)?'COMANDA PRUEBA · '+labels[order.source].toUpperCase()+' · NO PREPARAR · '+checkoutLabels[order.checkoutStatus]+' '+money(order.total):order.checkoutStatus==='cash_due'?'EFECTIVO POR COBRAR · '+money(order.total):order.checkoutStatus==='cash_received'?'EFECTIVO RECIBIDO':isTransfer(order)?'TRANSFERENCIA VERIFICADA':order.stripeMode==='live'&&!order.privateStripeTrial?'COMANDA · PAGO CONFIRMADO STRIPE':'COMANDA SIMULADA · NO PREPARAR'),el('p','Folio: '+short(order.folio)),el('p',order.fulfillment==='delivery'?'ENTREGA A DOMICILIO':'RECOGER'),...(order.details?.lines??[]).map(l=>row(ticketLineLabel(l),'× '+l.quantity))];}
 const kitchenPrintLabels={queued:'Ticket pendiente de enviar',sending:'Enviando a la impresora',spooled:'Enviado a Windows. Verifica el papel.',review:'Revisa la impresora antes de reimprimir',manual:'Impresión manual seleccionada'};
 function showPrintConnection(state){
  const messages={disabled:'Impresión automática desactivada. El botón Imprimir sigue disponible.',offline:'Conector de Windows sin conexión. Consulta Pedidos aunque no salga papel.',queue_unavailable:'El conector responde, pero la cola de Windows no está lista.',unknown:'No se pudo verificar el estado de la comandera.',connected:'Conector de Windows conectado.'};
  if(messages[state]){printerConnection.textContent=messages[state];connectionLoaded=true;}
 }
 function showReceiptQueue(state){
  receiptQueue.textContent=kitchenPrintLabels[state]??'';
  receiptQueue.hidden=!receiptQueue.textContent;
 }
 function stopPrintPolling(){
  if(printPoll!==null){window.clearTimeout(printPoll);printPoll=null;}
 }
 function paintPrintMonitor(state,{pending=0,review=0}={}){
  if(!printMonitor)return;
  const heading=state==='offline'?'Comandera sin conexión':state==='queue_unavailable'?'Windows no puede enviar a la comandera':
   state==='unknown'?'No se pudo verificar la comandera':state==='disabled'?'Impresión automática desactivada':
   review?'Hay comandas por revisar':pending?'Comandas pendientes':'Conector de comandera activo';
  const queue=[pending?(pending===1?'1 comanda pendiente.':pending+' comandas pendientes.'):'',
   review?(review===1?'1 comanda requiere revisión.':review+' comandas requieren revisión.'):''].filter(Boolean).join(' ');
  const details=[queue,
   state==='offline'||state==='queue_unavailable'||state==='unknown'||state==='disabled'?
    'Consulta Pedidos y Cocina aunque no esté saliendo papel.':
    review?'Comprueba si el papel salió antes de imprimir una copia.':
    pending?'Verifica la cola antes de imprimir manualmente.':'Activo no significa que haya salido papel.'].filter(Boolean).join(' ');
  printMonitor.hidden=false;printMonitor.setAttribute('data-state',state==='connected'&&!review&&!pending?'connected':'attention');
  if(printMonitorTitle.textContent!==heading)printMonitorTitle.textContent=heading;
  if(printMonitorDetail.textContent!==details)printMonitorDetail.textContent=details;
  printMonitorOrders.hidden=state==='connected'&&!pending&&!review;
  if(printMonitorReconnect)printMonitorReconnect.hidden=state!=='offline';
  if(printMonitorHelp){printMonitorHelp.hidden=!['offline','queue_unavailable','unknown'].includes(state);if(printMonitorHelp.hidden)printMonitorHelp.open=false;}
 }
 printMonitorOrders?.addEventListener('click',()=>{
  for(const id of ['crm-search','crm-source','crm-pay','crm-stage'])$(id).value='';
  switchView('crm');renderOrders();void refresh();
 });
 function showManualPrintCheck(state){
  if(!printMonitorCheckNote)return;
  const result={connected:'Conector activo.',offline:'Sigue sin conexión. Inicia el conector en Windows.',
   queue_unavailable:'El conector responde, pero la cola de Windows no está lista.',
   disabled:'La impresión automática está desactivada.',unknown:'No se pudo verificar la conexión.'};
  const time=new Date().toLocaleTimeString('es-MX',{timeZone:'America/Hermosillo',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  printMonitorCheckNote.hidden=false;
  printMonitorCheckNote.textContent='Revisión a las '+time+': '+result[state];
 }
 printMonitorReconnect?.addEventListener('click',()=>{
  if(!printMonitorCheckNote)return;
  printMonitorCheckNote.hidden=false;
  printMonitorCheckNote.textContent='Si el navegador pregunta, elige Abrir. Caja actualizará el estado cuando Windows vuelva a conectar.';
 });
 printMonitorCheck?.addEventListener('click',async()=>{stopPrintPolling();await checkPrinter(true);});
 function schedulePrintPolling(delay){
  if(active&&!document.hidden&&window.setTimeout&&printPoll===null){
   printPoll=window.setTimeout(()=>{printPoll=null;return checkPrinter();},delay);
  }
 }
 async function checkPrinter(manual=false){
  if(!active||document.hidden)return;
  if(printReading){printRerun=true;return;}
  const epoch=version,folio=receiptOrder?.folio;
  printReading=true;
  if(printMonitorCheck)printMonitorCheck.disabled=true;
  if(manual&&printMonitorCheckNote){printMonitorCheckNote.hidden=false;printMonitorCheckNote.textContent='Comprobando conexión…';}
  let delay=5000;
  try{
   const data=await api('/api/operators/printing?monitor=1'+(folio?'&folio='+encodeURIComponent(folio):''),{signal:globalThis.AbortSignal?.timeout?.(8000)});
   if(epoch!==version)return;
   const state=['disabled','offline','queue_unavailable','connected'].includes(data.connection)?data.connection:'unknown';
   showPrintConnection(state);paintPrintMonitor(state,data);
   if(manual)showManualPrintCheck(state);
   if(receiptOrder&&folio===receiptOrder.folio&&Object.hasOwn(data,'state')){receiptOrder.printStatus=data.state;showReceiptQueue(data.state);}
   if(state==='disabled')delay=20000;
  }catch(error){
   if(epoch!==version)return;
   if(error.status===401){handle(error,$('print-status'),epoch);return;}
   delay=12000;
   showPrintConnection('unknown');paintPrintMonitor('unknown');
   if(manual)showManualPrintCheck('unknown');
  }finally{
   printReading=false;
   if(printMonitorCheck)printMonitorCheck.disabled=false;
   if(printRerun&&active){printRerun=false;void checkPrinter();}
   else if(epoch===version)schedulePrintPolling(delay);
  }
 }
 function viewPosReceipt(order,reprint=false){
  receiptOrder=order;
  showPrintConnection(order.printerConnection);
  showReceiptQueue(order.printStatus);
  showTicket(order,{reprint,onPrint:rows=>printOrderManual(order,rows,$('print-status'))});
  void checkPrinter();
 }
 async function printOrderManual(order,rows,message){
  if(order.privateStripeTrial||order.otherStripeEnvironment||transferHeld(order)||order.source==='instagram'&&!remoteCashOrder(order)&&!isTransfer(order))return;
  if(['web','whatsapp'].includes(order.source)||order.source==='instagram'&&(remoteCashOrder(order)||isTransfer(order))||order.source==='pos'&&order.printStatus){
   const epoch=version;
   let result;
   try{result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/print-manual',{body:{}});}
   catch(error){handle(error,message,epoch);return;}
   if(epoch!==version)return;
   const previous=result.printStatus??order.printStatus;
   if(['spooled','review','manual'].includes(previous)&&!window.confirm('Revisa si el ticket ya salió. ¿Quieres imprimir una copia?'))return;
  }
  printThermal(rows,message);
 }
 function printKitchenManual(order,message){return printOrderManual(order,comandaRows(order),message);}
 function renderKitchen(){
  const list=$('kitchen-list');list.replaceChildren();
  const groups=new Map([
   ['prep',{title:'Por preparar',orders:[]}],
   ['handoff',{title:'Listos o en reparto',orders:[]}],
   ['held',{title:'Revisar inventario',orders:[]}]
  ]);
  for(const o of orders){
   if(!['paid','cash'].includes(o.payment)||['full','pending'].includes(o.refundStatus))continue;
   const held=isInventoryHold(o),next=nextStage(o);
   if(!held&&!next)continue;
   const section=held?'held':['received','preparing'].includes(o.fulfillmentStatus)?'prep':'handoff';
   groups.get(section).orders.push({o,held,next});
  }
  if([...groups.values()].every(g=>!g.orders.length)){
   list.append(el('p','No hay pedidos por preparar o entregar.'));return;
  }
  for(const {title,orders:items} of groups.values()){
   if(!items.length)continue;
   const section=el('section','','kitchen-group'),grid=el('div','','kitchen-grid');
   section.append(el('h3',title+' ('+items.length+')'),grid);
   for(const {o,held,next} of items){
    const parts=o.details?.lines??[];
    const quantity=parts.reduce((count,l)=>count+l.quantity,0);
    const card=el('article','','kitchen-card');
    card.append(el('strong','Folio '+short(o.folio)),el('p',remoteCashOrder(o)||isTransfer(o)?paymentLabel(o):o.payment==='cash'?'Pagado en efectivo':'Pagado en línea','kitchen-paid'),el('p',(labels[o.source]??'Otro canal')+' · '+(o.fulfillment==='delivery'?'Entrega':'Recoger')+' · '+quantity+' pz'),el('p',held?'Retenido. Faltan ingredientes.':fulfillmentLabels[o.fulfillmentStatus],'stock-state'));
    for(const line of parts)card.append(el('p',line.quantity+' × '+ticketLineLabel(line)));
    if(o.checkoutStatus==='cash_due'&&['ready_pickup','out_for_delivery'].includes(o.fulfillmentStatus))card.append(cashConfirmButton(o));
    if(next){const advance=button(next==='preparing'?'Empezar a preparar':actions[next],()=>updateFulfillment(o,next,advance));advance.disabled=fulfillmentLocks.has(o.folio)||next==='completed'&&o.checkoutStatus==='cash_due';card.append(advance);}
    if(held){const retry=button('Reintentar descuento de inventario',()=>retryStock(o,retry));retry.disabled=fulfillmentLocks.has(o.folio);card.append(retry);}
    if(o.printStatus&&kitchenPrintLabels[o.printStatus])card.append(el('p',kitchenPrintLabels[o.printStatus],'stock-state'));
    if(next&&quantity){const print=button('Imprimir comanda',()=>printKitchenManual(o,kitchenMessage));print.className='outline';print.disabled=o.printStatus==='sending';card.append(print);}
    const detail=button('Ver en pedidos',()=>{switchView('crm');for(const id of ['crm-search','crm-source','crm-pay','crm-stage'])$(id).value='';selected=o.folio;renderOrders();});
    detail.className='text-action';card.append(detail);
    grid.append(card);
   }
   list.append(section);
  }
 }
 const posLocked=()=>!active||savePending||Boolean(posRetry);
 const posCustomizable=id=>product(id)?.kind!=='topping'&&Array.isArray(product(id)?.allowedToppings)&&availableToppings(id).length>0;
 function posUnit(id,toppings){
  function centsFor(sku){return posRetry?.expectedUnits[sku]??product(sku)?.cents??0;}
  return [id,...toppings].reduce((sum,sku)=>sum+centsFor(sku),0);
 }
 function saleTotal(){
  return [...posCart].reduce((sum,[key,n])=>{const {id,toppings}=unpackLine(key);return sum+posUnit(id,toppings)*n;},0);
 }
 function posOnlyModifiers(){
  return posCart.size>0&&[...posCart.keys()].every(key=>{
   const p=product(unpackLine(key).id);return p?.kind==='topping'&&p.pickupOnly!==true;
  });
 }
 function selectPosProduct(id,quantity,trigger,previous=null,resetQty=false){
  if(posLocked())return;
  if(previous||posCustomizable(id)){
   openToppings(id,trigger,previous,{basket:posCart,locked:posLocked,quantity,apply(next,key){
    posCart.clear();for(const entry of next)posCart.set(...entry);
    if(resetQty)$('pos-qty').value=1;
    posMessage.textContent=(previous?'Actualizaste ':'Agregaste ')+productTitle(product(id))+'.';
    renderSale(previous?key:undefined);
   }});
  }else if(changePosQty(id,quantity)&&resetQty)$('pos-qty').value=1;
 }
 function renderQuickSale(locked){
  const quick=$('pos-quick'),sellable=products.filter(p=>!p.hidden&&!p.modifierOnly),live=new Set(sellable.map(p=>p.id));let changed=false;
  for(const id of quickButtons.keys())if(!live.has(id)){quickButtons.delete(id);changed=true;}
  for(const p of sellable){
   let entry=quickButtons.get(p.id);
   if(!entry){
    const control=button('',()=>selectPosProduct(p.id,1,control)),name=el('strong'),meta=el('span');
    control.className='quick-product';control.append(name,meta);entry={control,name,meta};quickButtons.set(p.id,entry);changed=true;
   }
   const qty=[...posCart].reduce((sum,[key,n])=>sum+(unpackLine(key).id===p.id?n:0),0),limit=productLimit(p),custom=posCustomizable(p.id);
   entry.name.textContent=p.name;
   entry.meta.textContent=money(p.cents)+' · '+(limit===0?'Agotado':qty?qty+' en esta venta':custom?'Elegir toppings':'+ Agregar');
   entry.control.setAttribute('aria-label',custom?'Elegir toppings para '+p.name:'Agregar una pieza de '+p.name);
   if(custom)entry.control.setAttribute('aria-haspopup','dialog');else entry.control.removeAttribute('aria-haspopup');
   entry.control.disabled=locked||qty>=limit;
  }
  if(changed)quick.replaceChildren(...sellable.map(p=>quickButtons.get(p.id).control));
 }
 function renderSale(focusKey){
  const lines=$('pos-lines'),total=saleTotal(),received=posRetry?.cash??cents(cash.value),locked=posLocked();lines.replaceChildren();
  renderQuickSale(locked);let focusEdit;
  if(!posCart.size)lines.append(el('p','Agrega productos a la venta.'));
  for(const [key,qty] of posCart){
   const {id,toppings}=unpackLine(key),p=product(id);if(!p)continue;
   const r=row(p.name+' × '+qty,money(posUnit(id,toppings)*qty)),group=el('div','','sale-qty');
   const modifierText=toppings.map(sku=>product(sku)?.name??'topping no disponible').join(', '),suffix=modifierText?' con '+modifierText:'';
   if(toppings.length)r.children[0].append(el('small',modifierText,'cart-modifiers'));
   if(posCustomizable(id)||toppings.length){
    const edit=button('Editar toppings',()=>selectPosProduct(id,qty,edit,key));edit.setAttribute('aria-label','Editar toppings de '+p.name+suffix);edit.setAttribute('aria-haspopup','dialog');
    edit.className='text-action cart-edit';edit.disabled=locked;r.children[0].append(edit);
    if(key===focusKey)focusEdit=edit;
   }
   const plus=button('+',()=>changePosQty(key,1)),minus=button('−',()=>changePosQty(key,-1));
   plus.setAttribute('aria-label','Aumentar '+p.name+suffix);minus.setAttribute('aria-label','Reducir '+p.name+suffix);
   plus.disabled=locked||basketAboveAvailability(adjustCandidate(key,1,null,posCart));minus.disabled=locked;
   group.append(minus,plus);r.append(group);lines.append(r);
  }
  focusEdit?.focus({preventScroll:true});
  $('pos-total').replaceChildren(row('Total',money(total)),...(received!==null&&received>=total&&total>0?[row('Cambio estimado',money(received-total))]:[]));
  const onlyExtras=posOnlyModifiers(),warning='Agrega al menos un waffle para vender esos toppings.';
  if(onlyExtras)posMessage.textContent=warning;else if(posMessage.textContent===warning)posMessage.textContent='';
  save.disabled=!active||savePending||(!posRetry&&(!posCart.size||onlyExtras||received===null||received<total||received>10000000||basketAboveAvailability(posCart)));
  save.textContent=savePending?'Guardando venta…':posRetry?'Reintentar la misma venta':'Registrar venta';
  for(const id of ['pos-item','pos-qty','cash','add-pos'])$(id).disabled=locked;
  $('add-pos').disabled=locked||!$('pos-item').value;
 }
 function changePosQty(key,delta){
  if(posLocked())return false;
  const sku=product(unpackLine(key).id),next=adjustCandidate(key,delta,null,posCart);
  if(!sku||!Number.isSafeInteger(delta)||delta===0||delta>0&&basketAboveAvailability(next)){
   posMessage.textContent='Cantidad no disponible para este producto o sus toppings.';return false;
  }
  posCart.clear();for(const entry of next)posCart.set(...entry);
  posMessage.textContent='';renderSale();return true;
 }
 function shownOrders(){
  const search=$('crm-search').value.trim().toLocaleLowerCase('es-MX'),source=$('crm-source').value,payment=$('crm-pay').value,stage=$('crm-stage').value;
  return orders.filter(o=>(!source||o.source===source)&&(!payment||((o.source==='web'||remoteCashOrder(o))&&checkoutLabels[payment]?o.checkoutStatus===payment||(payment==='paid'&&o.payment==='paid'):o.payment===payment||(payment==='refunded'&&o.refundStatus==='full')))
   &&(!stage||o.fulfillmentStatus===stage)&&(!search||[o.folio,o.details?.name].some(v=>String(v??'').toLocaleLowerCase('es-MX').includes(search))));
 }
 function renderOrders(){
  const results=shownOrders(),list=$('orders');list.replaceChildren();orderButtons.clear();
  if(!results.length)list.append(el('p',orders.length?'No hay pedidos que coincidan.':'No hay pedidos cargados.'));
  for(const o of results){
   const div=el('div','','order-summary');
   const left=el('div');left.append(el('strong',(labels[o.source]??'Otro canal')+' · '+short(o.folio)),el('span',paymentLabel(o)+(o.inventoryStatus==='hold'?' · Retenido por stock':'')+(!o.privateStripeTrial&&fulfillmentLabels[o.fulfillmentStatus]?' · '+fulfillmentLabels[o.fulfillmentStatus]:'')+(o.refundStatus&&o.refundStatus!=='none'?' · '+(refundLabels[o.refundStatus]??o.refundStatus):'')+' · '+date(o.created),'order-meta'));
   const btn=button('Ver pedido',()=>{selected=o.folio;renderDetail();});btn.className='outline';btn.setAttribute('aria-label','Ver pedido '+short(o.folio));btn.setAttribute('aria-haspopup','dialog');orderButtons.set(o.folio,btn);
   div.append(left,el('strong',money(o.total)),btn);list.append(div);
  }
  if(selected&&!results.some(o=>o.folio===selected))dismissOrderDetail(false);
  renderDetail();renderKitchen();
 }
 function renderDetail(){
  const order=orders.find(o=>o.folio===selected),initial=!ol.open;
  if(!order){dismissOrderDetail(false);return;}
  const hadFocus=!initial&&ol.contains?.(document.activeElement);
  ol.replaceChildren();ol.hidden=false;
  const details=order.details??{};
  const head=el('div','','order-dialog-head'),title=el('h3','Pedido '+short(order.folio)),close=button('Cerrar',()=>dismissOrderDetail());
  title.id='order-detail-title';close.className='outline';close.setAttribute('aria-label','Cerrar detalle del pedido');
  head.append(title,close);
  ol.append(head,el('p',(labels[order.source]??'Otro canal')+' · '+date(order.created)),row('Folio completo',order.folio),row('Pago',paymentLabel(order)),row('Modalidad',order.fulfillment==='delivery'?'Entrega':'Recoger'));
  if(!order.privateStripeTrial&&fulfillmentLabels[order.fulfillmentStatus])ol.append(row('Preparación',fulfillmentLabels[order.fulfillmentStatus]));
  if(stockLabels[order.inventoryStatus])ol.append(row('Inventario',stockLabels[order.inventoryStatus]));
  const next=nextStage(order);
  if(order.checkoutStatus==='cash_due'&&['ready_pickup','out_for_delivery'].includes(order.fulfillmentStatus))ol.append(cashConfirmButton(order));
  if(next){
   const advance=button(actions[next],()=>updateFulfillment(order,next,advance));
   advance.disabled=fulfillmentLocks.has(order.folio)||next==='completed'&&order.checkoutStatus==='cash_due';ol.append(advance);
  }
  if(isInventoryHold(order)){const retry=button('Reintentar descuento de inventario',()=>retryStock(order,retry));retry.disabled=fulfillmentLocks.has(order.folio);ol.append(retry);}
  if(details.name)ol.append(row('Cliente',details.name));
  if(details.address)ol.append(row('Dirección',details.address));
  for(const l of (details.lines??[]))ol.append(row(ticketLineLabel(l)+' × '+l.quantity,money(l.unit*l.quantity)));
  if(details.delivery)ol.append(row('Envío',money(details.delivery)));
  ol.append(row('Total',money(order.total)));
  if(isTransfer(order))addTransferReview(order);
  if(order.source==='pos')ol.append(button('Ver ticket de esta venta',()=>{switchView('pos');viewPosReceipt(order,true);$('ticket').tabIndex=-1;$('ticket').focus();}));
  else if(nextStage(order)&&details.lines?.length)ol.append(button('Imprimir comanda de cocina',()=>printKitchenManual(order,crmMessage)));
  if(order.source==='web'&&order.payment!=='cash'&&Number.isSafeInteger(order.refundedCents)) {
   ol.append(row('Monto reembolsado',money(order.refundedCents)));
   if(Number.isSafeInteger(order.refundableCents))ol.append(row('Disponible para reembolso',money(order.refundableCents)));
   const history=order.refunds??[];
   for(const r of history)ol.append(row('Reembolso · '+(refundLabels[r.status]??r.status),money(r.amountCents)));
   if(order.payment==='paid'&&!order.otherStripeEnvironment){
    const sync=button('Cotejar con Stripe',()=>void syncRefunds(order,sync));sync.className='outline';ol.append(sync);
    let attempt=refundAttempts.get(order.folio);
    if(attempt&&history.some(r=>r.id===attempt.requestId&&r.status!=='submitting')) {refundAttempts.delete(order.folio);attempt=null;}
    const held=history.find(r=>r.status==='submitting'&&(r.requestedAmountCents===null||Number.isSafeInteger(r.requestedAmountCents)));
    if(!attempt&&held)attempt={requestId:held.id,value:held.requestedAmountCents,effective:held.amountCents};
    if(attempt||order.refundableCents>0&&order.refundStatus!=='pending')addRefundForm(order,attempt);
   }
  }
  if(initial)ol.showModal?.();
  if(initial||hadFocus)close.focus({preventScroll:true});
 }
 const transferIntents=new Map(),transferLocks=new Map();
 function addTransferReview(order){
  const review=order.transferReview??{},box=el('section','','transfer-review');
  box.append(el('h4','Cotejo de transferencia'));
  if(review.status==='approved'){
   box.append(el('p','El depósito fue cotejado y aprobado por Caja.'));
   if(review.reviewedAt)box.append(row('Fecha de revisión',date(review.reviewedAt)));
   ol.append(box);return;
  }
  if(review.notReflectedAt)box.append(row('Último aviso · no se ha reflejado',date(review.notReflectedAt)));
  const hint=el('p',review.status==='rejected'
   ?'No se confirmó el pago. Pedido retenido; espera un comprobante nuevo.'
   :'Pedido retenido. Confirma el abono real en la banca. El comprobante de Instagram es opcional y por sí solo no verifica un pago.');
  box.append(hint);ol.append(box);
  if(!['pendingReview','needsReceipt'].includes(review.status))return;
  const receiptVersion=typeof review.receiptVersion==='string'&&review.receiptVersion?review.receiptVersion:null;
  if(review.hasReceipt===true&&!receiptVersion)return;
  const path='/api/operators/orders/'+encodeURIComponent(order.folio);
  const preview=button('Mostrar comprobante',()=>{
   if(!active||selected!==order.folio||!receiptVersion)return;
   const image=el('img','','transfer-receipt');image.alt='Comprobante enviado por Instagram';
   image.referrerPolicy='no-referrer';image.setAttribute('draggable','false');
   image.addEventListener('error',()=>{image.remove();preview.disabled=false;feedback.textContent='No se pudo cargar el comprobante privado. Actualiza el pedido.';});
   preview.disabled=true;feedback.textContent='';
   image.src=path+'/transfer-receipt?version='+encodeURIComponent(receiptVersion);
   previewBox.append(image);
  });
  preview.className='outline';
  const previewBox=el('div'),feedback=el('p','','transfer-feedback');feedback.setAttribute('role','status');feedback.tabIndex=-1;
  if(review.hasReceipt===true&&receiptVersion)box.append(preview,previewBox);
  else box.append(el('p','No se adjuntó comprobante. Puedes cotejar el abono sin imagen.'));
  const field=(label,type,placeholder)=>{
   const wrap=el('label'),input=el('input');input.type=type;input.placeholder=placeholder;input.autocomplete='off';
   wrap.append(el('span',label),input);box.append(wrap);return input;
  };
  const amount=field('Importe acreditado (MXN)','text','0.00');amount.inputMode='decimal';amount.maxLength=12;
  const reference=field('Referencia o clave de rastreo del movimiento','text','Referencia del abono');reference.maxLength=64;
  const note=field('Nota interna (opcional)','text','Máximo 160 caracteres');note.maxLength=160;
  const approve=button('Confirmar transferencia',()=>submit('approve'));
  const notReflected=button('No se ha reflejado',()=>submit('not_reflected'));notReflected.className='outline';
  const reloadReview=button('Actualizar comprobante',()=>refresh());
  reloadReview.className='outline';reloadReview.hidden=true;
  const buttons=el('div','','transfer-actions');buttons.append(approve,notReflected);box.append(buttons,feedback,reloadReview);
  const contentKey=order.folio+'|'+(receiptVersion??'no-receipt');
  const retry=transferIntents.get(contentKey);
  if(retry){amount.value=retry.body.creditedAmountCents===undefined?'':(retry.body.creditedAmountCents/100).toFixed(2);reference.value=retry.body.creditedReference??'';note.value=retry.body.note??'';feedback.textContent='La respuesta no fue concluyente. Reintenta la misma decisión.';}
  const setBusy=(busy)=>{
   for(const control of [amount,reference,note])control.disabled=busy;
   approve.disabled=busy||registerAmount(amount)!==order.total||!reference.value.trim()||reference.value.trim().length>64;
   notReflected.disabled=busy||note.value.trim().length>160;
  };
  for(const field of [amount,reference,note])field.addEventListener('input',()=>setBusy(transferLocks.has(contentKey)));
  setBusy(transferLocks.has(contentKey));
  async function submit(decision){
   if(!active||selected!==order.folio||transferLocks.has(contentKey))return;
   const epoch=version,body={decision,receiptVersion};
   if(decision==='approve'){
    const creditedAmountCents=registerAmount(amount),creditedReference=reference.value.trim();
    if(creditedAmountCents!==order.total){feedback.textContent='El abono cotejado debe coincidir exactamente con el total.';amount.focus();return;}
    if(!creditedReference||creditedReference.length>64){feedback.textContent='Escribe la referencia del movimiento acreditado.';reference.focus();return;}
    Object.assign(body,{creditedAmountCents,creditedReference});
   }
   const internalNote=note.value.trim();
   if(internalNote.length>160){feedback.textContent='La nota interna debe tener 160 caracteres como máximo.';note.focus();return;}
   if(internalNote)body.note=internalNote;
   const fingerprint=JSON.stringify(body),existing=transferIntents.get(contentKey);
   if(existing&&existing.fingerprint!==fingerprint){feedback.textContent='No cambies una decisión sin confirmar. Reintenta con los mismos datos o vuelve a cargar el pedido.';return;}
   if(!window.confirm(decision==='approve'?'¿Confirmas que verificaste en banca el abono real y coincide con este pedido?':'¿Avisar que el abono no se ha reflejado, pedir otro comprobante y mantener el pedido pendiente?'))return;
   const intent=existing??{fingerprint,body:{...body,requestId:crypto.randomUUID()}};
   transferIntents.set(contentKey,intent);transferLocks.set(contentKey,intent);setBusy(true);feedback.textContent='Guardando revisión…';
   try{
    const data=await api(path+'/transfer-review',{body:intent.body});
    if(data.order?.folio!==order.folio||(decision==='approve'?data.order.transferReview?.status!=='approved':!['needsReceipt','pendingReview'].includes(data.order.transferReview?.status)||!data.order.transferReview?.notReflectedAt))throw new Error('No se recibió el resultado de la revisión.');
    transferIntents.delete(contentKey);
    if(epoch===version){showOrderUpdate(data.order);renderOrders();crmMessage.textContent=decision==='approve'?'Transferencia verificada.':'Aviso de transferencia no reflejada registrado. Pedido pendiente.';}
   }catch(error){
    if(epoch!==version)return;
    if(error.status>=400&&error.status<500)transferIntents.delete(contentKey);
    if(error.status===401)handle(error,crmMessage,epoch);
    else{
     const reviewErrors={
      transfer_credit_used:'Esta referencia ya se usó en otro pedido. Este pedido sigue pendiente. Coteja el movimiento correcto antes de aprobarlo.',
      TRANSFER_AMOUNT_MISMATCH:'El importe acreditado no coincide con el total. Este pedido sigue pendiente.',
      INVALID_CREDITED_REFERENCE:'Escribe una referencia bancaria válida.',
      STALE_TRANSFER_RECEIPT:'Llegó otro comprobante. Actualízalo y vuelve a cotejar antes de confirmar.',
      TRANSFER_NOT_REVIEWABLE:'La transferencia ya se revisó. Actualiza para ver el resultado.',
      transfer_not_pending:'Este pedido ya no está pendiente de transferencia. Actualiza para ver el resultado.',
      inventory_unavailable:'No hay insumos suficientes para liberar el pedido. La aprobación no se guardó.',
      transfer_qa_disabled:'La revisión de transferencias no está habilitada. El pedido sigue pendiente.',
      transfer_print_not_queued:'La comanda no entró en la cola. El pedido sigue pendiente.',
     };
     reloadReview.hidden=!['STALE_TRANSFER_RECEIPT','TRANSFER_NOT_REVIEWABLE','transfer_not_pending'].includes(error.code);
     feedback.textContent=reviewErrors[error.code]??(error.status>=400&&error.status<500?'No se guardó la revisión. El pedido no se actualizó.':'Sin confirmación del servidor. Reintenta la misma decisión.');
     feedback.focus();
    }
   }finally{
    if(transferLocks.get(contentKey)===intent)transferLocks.delete(contentKey);
    if(epoch===version){setBusy(false);if(!ol.contains?.(box)&&selected===order.folio)renderDetail();}
   }
  }
 }
 function cashConfirmButton(order){
  const control=button('Registrar efectivo · '+money(order.total),async()=>{
   if(!active||fulfillmentLocks.has(order.folio)||!window.confirm('¿Ya recibiste '+money(order.total)+' en efectivo?'))return;
   const epoch=version;fulfillmentLocks.add(order.folio);control.disabled=true;
   try{const data=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/cash-received',{body:{amountCents:order.total}});if(epoch===version){showOrderUpdate(data.order);operatorMessage().textContent='Efectivo registrado.';}}
   catch(error){handle(error,operatorMessage(),epoch);}
   finally{fulfillmentLocks.delete(order.folio);if(epoch===version)renderOrders();else control.disabled=false;}
  });
  return control;
 }
 function showOrderUpdate(order) {
  const index=orders.findIndex(x=>x.folio===order?.folio);
  if(index>=0){
   const prior=orders[index];
   const oldUpdate=prior.fulfillmentUpdatedAt;
   if(oldUpdate&&oldUpdate>(order.fulfillmentUpdatedAt??''))order={...order,fulfillmentStatus:prior.fulfillmentStatus,fulfillmentUpdatedAt:oldUpdate};
   orders[index]=order;orderRevision++;
   if(transferSnapshot?.has(order.folio))showTransferMonitor(pendingTransfers.map(o=>o.folio===order.folio?order:o));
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
   operatorMessage().textContent='Estado guardado: '+(fulfillmentLabels[result.order.fulfillmentStatus]??'Actualizado')+'.';
  }catch(error){
   handle(error,operatorMessage(),epoch);
   if(epoch===version&&error.status===409)void refresh();
  }finally{
   fulfillmentLocks.delete(order.folio);
   if(epoch===version)renderOrders();
  }
 }
 async function retryStock(order,control){
  const epoch=version;if(fulfillmentLocks.has(order.folio))return;
  fulfillmentLocks.add(order.folio);control.disabled=true;
  try{
   const result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/inventory/retry',{body:{}});
   if(epoch!==version)return;
   const index=orders.findIndex(o=>o.folio===order.folio);
   if(index>=0){orders[index]={...orders[index],inventoryStatus:result.order.inventoryStatus};orderRevision++;}
   operatorMessage().textContent='Inventario descontado. Ya se puede preparar el pedido.';
   if(inventory)void refreshInventory();
  }catch(error){handle(error,operatorMessage(),epoch);}
  finally{fulfillmentLocks.delete(order.folio);if(epoch===version)renderOrders();}
 }
 function putOptions(id,items,label){
  const select=$(id),old=select.value;select.replaceChildren();
  for(const item of items){const op=el('option',label(item));op.value=item.id;select.append(op);}
  select.value=items.some(item=>item.id===old)?old:items[0]?.id??'';
 }
 function syncProductAvailability(){
  const byId=new Map(inventory.products.map(p=>[p.id,p]));
  products=products.map(p=>byId.has(p.id)?{...p,available:p.paused?0:byId.get(p.id).available}:p);
  paintCatalog();renderSale();
 }
 function showRecipeDraft(){
  const product=inventory?.products.find(p=>p.id===recipeProduct),list=$('recipe-lines');
  const available=product?.available,suggestion=$('recipe-suggest');
  suggestion.hidden=!product?.suggestedRecipe?.length;suggestion.disabled=inventoryBusy;
  $('recipe-availability').textContent=!product?'Elige un producto.':available===null?'Sin receta guardada.':Number.isSafeInteger(available)?'Piezas con existencias actuales: '+available+'.':availabilityText(product,true);
  list.replaceChildren();
  if(!recipeDraft.size)list.append(el('li','Añade los insumos que consume una unidad del producto.'));
  for(const [ingredientId,quantity] of recipeDraft){
   const ingredient=inventory.ingredients.find(i=>i.id===ingredientId),preset=product?.suggestedRecipe?.find(i=>i.ingredientId===ingredientId),info=ingredient??preset;if(!info)continue;
   const line=el('li','','row'),remove=button('Quitar',()=>{recipeDraft.delete(ingredientId);showRecipeDraft();});
   remove.setAttribute('aria-label','Quitar '+info.name+' de la receta');
   const description=el('div');description.append(el('strong',info.name),el('small',ingredient?'Existencia: '+ingredient.quantity.toLocaleString('es-MX')+' '+info.unit:'Insumo aún no registrado'));
   const label=el('label',info.unit+' por pieza'),amount=el('input');
   amount.type='number';amount.min='1';amount.max='1000000';amount.step='1';amount.value=quantity;amount.required=true;
   amount.setAttribute('aria-label',info.name+' ('+info.unit+' por pieza)');
   amount.addEventListener('input',()=>{recipeDraft.set(ingredientId,amount.valueAsNumber);});
   label.append(amount);line.append(description,label,remove);list.append(line);
  }
  $('recipe-add').disabled=inventoryBusy||!product||!inventory?.ingredients.length;
  $('recipe-save').disabled=inventoryBusy||!product||!recipeDraft.size;
  showRecipeUnit();
 }
 function showRecipeUnit(){
  const ingredient=inventory?.ingredients.find(i=>i.id===$('recipe-ingredient').value);
  $('recipe-quantity-label').textContent='Cantidad por pieza'+(ingredient?' ('+ingredient.unit+')':'');
 }
 function loadRecipeDraft(){
  recipeProduct=$('recipe-product').value;
  recipeDraft=new Map((inventory?.products.find(p=>p.id===recipeProduct)?.recipe??[]).map(part=>[part.ingredientId,part.quantity]));
  showRecipeDraft();
 }
 function movementHint(){
  const adjustment=$('movement-kind').value==='adjustment',field=$('movement-quantity');
  field.min=adjustment?-1000000000:1;field.max=1000000000;$('movement-note').required=adjustment;
  $('movement-hint').textContent=adjustment?'Ingresa una variación positiva o negativa. Anota el motivo; no se permiten existencias negativas.':'Usa unidades enteras. Ejemplo: 1 kg se registra como 1000 g.';
 }
 let lowStockRevision=0;
 function showLowStock(items){
  const alert=$('stock-alert'),n=items.length;
  const label=n===1?'1 insumo con stock bajo':n+' insumos con stock bajo';
  alert.hidden=n===0;
  if(alert.textContent!==(n?label:''))alert.textContent=n?label:'';
 }
 async function refreshLowStock(epoch){
  const revision=++lowStockRevision;
  try{
   const result=await api('/api/operators/inventory/alerts');
   if(active&&version===epoch&&revision===lowStockRevision&&Array.isArray(result.lowStock))showLowStock(result.lowStock);
  }catch{}
 }
 function loadMinimumField(){
  const input=$('minimum-quantity'),i=inventory?.ingredients.find(item=>item.id===$('minimum-ingredient').value);
  input.value=i?.minimum==null?'':String(i.minimum);
  $('minimum-help').textContent=(i?'Unidad: '+i.unit+'. ':'')+'Se avisa al llegar al mínimo. Déjalo vacío para quitar el aviso. No cambia las porciones disponibles.';
 }
 $('stock-alert').addEventListener('click',()=>switchView('inventory'));
 $('minimum-ingredient').addEventListener('input',loadMinimumField);
 $('minimum-form').addEventListener('submit',e=>{
  e.preventDefault();if(inventoryBusy)return;
  const ingredientId=$('minimum-ingredient').value,raw=$('minimum-quantity').value.trim();
  if(!inventory?.ingredients.some(i=>i.id===ingredientId)||raw!==''&&(!/^\d{1,10}$/.test(raw)||Number(raw)>1000000000)){
   inventoryMessage.textContent='Ingresa una cantidad mínima entera o deja el campo vacío.';return;
  }
  return requestInventory(()=>api('/api/operators/inventory/minimum',{body:{ingredientId,minimum:raw===''?null:Number(raw)}}),'Mínimo del insumo guardado.');
 });
 function paintInventory({resetRecipe=false}={}){
  if(!inventory)return;
  $('inventory-content').hidden=false;
  const ingredients=inventory.ingredients,byId=new Map(ingredients.map(i=>[i.id,i]));
  const stocks=$('stock-list');stocks.replaceChildren();
  for(const i of ingredients){
   const item=el('li','','row'),name=el('div');
   name.append(el('strong',i.name));
   if(i.minimum!=null)name.append(el('small','Mínimo: '+i.minimum.toLocaleString('es-MX')+' '+i.unit));
   if(i.lowStock)name.append(el('span','Stock bajo','stock-state stock-low'));
   item.append(name,el('strong',i.quantity.toLocaleString('es-MX')+' '+i.unit));stocks.append(item);
  }
  lowStockRevision++;showLowStock(ingredients.filter(i=>i.lowStock));
  putOptions('minimum-ingredient',ingredients,i=>i.name+' ('+i.unit+')');loadMinimumField();
  if(!ingredients.length)stocks.append(el('li','Todavía no hay insumos. Registra el primero para comenzar.'));
  putOptions('movement-ingredient',ingredients,i=>i.name+' ('+i.unit+')');
  putOptions('recipe-ingredient',ingredients,i=>i.name+' ('+i.unit+')');
  putOptions('recipe-product',inventory.products,p=>p.title??p.name);
  const moves=$('movement-list'),kindLabels={receipt:'Entrada',adjustment:'Ajuste',sale:'Venta'};moves.replaceChildren();
  for(const m of inventory.movements){
   const item=el('li','','row'),ingredient=byId.get(m.ingredientId),main=el('div');
   main.append(el('strong',(kindLabels[m.kind]??m.kind)+' · '+(ingredient?.name??m.ingredientId)),el('small',date(m.created)+(m.note?' · '+m.note:'')+(m.orderFolio?' · Folio '+short(m.orderFolio):'')));
   item.append(main,el('strong',(m.delta>0?'+':'')+m.delta.toLocaleString('es-MX')+' '+(ingredient?.unit??'')));moves.append(item);
  }
  if(!inventory.movements.length)moves.append(el('li','Todavía no hay movimientos.'));
  if(resetRecipe||recipeProduct!==$('recipe-product').value)loadRecipeDraft();else showRecipeDraft();
  movementHint();syncProductAvailability();
 }
 function inventoryControls(busy){
  for(const id of ['ingredient-save','inventory-refresh','movement-save','recipe-add','recipe-save','minimum-save','minimum-ingredient','minimum-quantity'])$(id).disabled=busy;
  if(!busy&&inventory){$('minimum-save').disabled=!inventory.ingredients.length;$('movement-save').disabled=!inventory.ingredients.length;showRecipeDraft();}
 }
 async function requestInventory(run,success,{resetRecipe=false,done}={}){
  if(!active||inventoryBusy)return;
  const epoch=version,ticket=++inventoryTicket;inventoryBusy=true;inventoryControls(true);
  inventoryMessage.textContent='Procesando inventario…';
  try{
   const data=await run();if(epoch!==version)return;
   const result=data.inventory??data;
   if(!Array.isArray(result.ingredients)||!Array.isArray(result.products)||!Array.isArray(result.movements))throw Error('No se pudo leer el inventario.');
   inventory=result;
   if(done)done();paintInventory({resetRecipe});inventoryMessage.textContent=success;
  }catch(error){handle(error,inventoryMessage,epoch);}
  finally{if(ticket===inventoryTicket){inventoryBusy=false;if(epoch===version)inventoryControls(false);}}
 }
 function refreshInventory(){return requestInventory(()=>api('/api/operators/inventory'),'Inventario actualizado.');}
 $('inventory-refresh').addEventListener('click',refreshInventory);
 $('movement-kind').addEventListener('input',movementHint);
 $('ingredient-form').addEventListener('submit',e=>{
  e.preventDefault();if(inventoryBusy)return;
  const name=$('ingredient-name').value.trim().replace(/\s+/g,' '),unit=$('ingredient-unit').value;
  const id=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40).replace(/-$/,'');
  if(id.length<2){inventoryMessage.textContent='Usa un nombre identificable de al menos dos caracteres.';return;}
  return requestInventory(()=>api('/api/operators/inventory/ingredients',{body:{id,name,unit}}),'Insumo registrado. Su existencia inicial es cero.',{done:()=>{$('ingredient-name').value='';}});
 });
 $('movement-form').addEventListener('submit',e=>{
  e.preventDefault();if(inventoryBusy)return;
  const ingredientId=$('movement-ingredient').value,kind=$('movement-kind').value,quantity=Number($('movement-quantity').value),note=$('movement-note').value.trim().replace(/\s+/g,' ');
  if(!inventory?.ingredients.some(i=>i.id===ingredientId)||!Number.isSafeInteger(quantity)||!quantity||Math.abs(quantity)>1000000000||kind==='receipt'&&quantity<0||kind==='adjustment'&&!note){
   inventoryMessage.textContent='Comprueba el insumo y la cantidad entera. Para un ajuste, indica el motivo.';return;
  }
  const body={ingredientId,kind,quantity,note},fingerprint=JSON.stringify(body);
  if(movementIntent?.fingerprint!==fingerprint)movementIntent={fingerprint,requestId:crypto.randomUUID()};
  const requestId=movementIntent.requestId;
  return requestInventory(()=>api('/api/operators/inventory/movements',{body:{...body,requestId}}),'Movimiento registrado.',{done:()=>{movementIntent=null;$('movement-quantity').value='';$('movement-note').value='';}});
 });
 $('recipe-suggest').addEventListener('click',()=>{
  const suggested=inventory?.products.find(p=>p.id===recipeProduct)?.suggestedRecipe;
  if(inventoryBusy||!suggested?.length)return;
  recipeDraft=new Map(suggested.map(p=>[p.ingredientId,p.quantity]));showRecipeDraft();
  inventoryMessage.textContent='Receta sugerida cargada. Revisa las porciones y registra el stock real antes de activarla.';
 });
 $('recipe-product').addEventListener('input',loadRecipeDraft);
 $('recipe-ingredient').addEventListener('input',showRecipeUnit);
 $('recipe-add').addEventListener('click',()=>{
  const ingredientId=$('recipe-ingredient').value,quantity=Number($('recipe-quantity').value);
  if(inventoryBusy||!recipeProduct||!inventory?.ingredients.some(i=>i.id===ingredientId)||!Number.isSafeInteger(quantity)||quantity<1||quantity>1000000||recipeDraft.size>=30&&!recipeDraft.has(ingredientId)){
   inventoryMessage.textContent='Selecciona un insumo y una cantidad entera entre 1 y 1,000,000.';return;
  }
  recipeDraft.set(ingredientId,quantity);$('recipe-quantity').value='';showRecipeDraft();inventoryMessage.textContent='Cambio agregado al borrador; guarda la receta para aplicarlo.';
 });
 $('recipe-form').addEventListener('submit',e=>{
  e.preventDefault();if(inventoryBusy||!recipeProduct||!recipeDraft.size)return;
  const ingredients=[...recipeDraft].map(([ingredientId,quantity])=>({ingredientId,quantity}));
  if(ingredients.some(p=>!Number.isSafeInteger(p.quantity)||p.quantity<1||p.quantity>1000000)){inventoryMessage.textContent='Revisa la cantidad entera de cada insumo.';return;}
  const addSuggestedIngredients=ingredients.some(p=>!inventory.ingredients.some(i=>i.id===p.ingredientId));
  if(ingredients.some(p=>(inventory.ingredients.find(i=>i.id===p.ingredientId)?.quantity??0)<p.quantity)&&
     !window.confirm('Con las existencias actuales el producto quedará agotado. ¿Guardar la receta de todos modos?'))return;
  return requestInventory(()=>api('/api/operators/inventory/recipes/'+encodeURIComponent(recipeProduct),{body:{ingredients,...(addSuggestedIngredients?{addSuggestedIngredients:true}:{})}}),'Receta guardada. Las existencias no se modificaron.',{resetRecipe:true});
 });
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
  const form=el('form','','refund-form'),heading=el('h4','Reembolso simulado · sin devolución bancaria');
  const label=el('label','Monto a reembolsar (MXN)'),amount=el('input');
  amount.type='number';amount.min='.01';amount.max=((attempt?.effective??order.refundableCents)/100).toFixed(2);amount.step='.01';
  amount.placeholder='Vacío = saldo total';amount.autocomplete='off';label.append(amount);
  if(attempt){amount.value=(attempt.effective/100).toFixed(2);amount.disabled=true;}
  const submit=el('button',attempt?'Reintentar el mismo reembolso':'Solicitar reembolso simulado','btn'),status=el('p','','message');
  submit.type='submit';submit.disabled=refundLocks.has(order.folio);status.setAttribute('role','status');form.append(heading,label,submit,status);ol.append(form);
  form.addEventListener('submit',async e=>{
   e.preventDefault();
   if(refundLocks.has(order.folio))return;
   const epoch=version;
   let intent=attempt??refundAttempts.get(order.folio);
   if(!intent){
    const value=amount.value===''?null:cents(amount.value),effective=value??order.refundableCents;
    if(effective<=0||effective>order.refundableCents||(amount.value!==''&&value===null)){status.textContent='El monto no es válido.';return;}
    if(!window.confirm('Solicitar un reembolso simulado por '+money(effective)+' para este pedido. ¿Continuar?'))return;
    intent={requestId:crypto.randomUUID(),value,effective};refundAttempts.set(order.folio,intent);
   }
   refundLocks.add(order.folio);submit.disabled=true;amount.disabled=true;
   try {
    const result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/refunds',{body:{requestId:intent.requestId,...(intent.value===null?{}:{amountCents:intent.value})}});
    if(epoch!==version)return;
    refundAttempts.delete(order.folio);
    showOrderUpdate(result.order);
    crmMessage.textContent='Reembolso simulado: '+(refundLabels[result.refund?.status]??'registrado')+'.';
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
 async function refresh({background=false}={}) {
  if(!active||loading)return;
  const epoch=version,revision=orderRevision,readId=++transferReadId;if(!background)void refreshOperatorSummary(epoch);loading=true;reload.disabled=true;$('kitchen-refresh').disabled=true;
  try {
   const data=await api('/api/operators/orders');
   if(epoch!==version||revision!==orderRevision)return;
   if(readId>transferAppliedId){transferAppliedId=readId;showTransferMonitor(data.orders);}
   if(background&&(currentView!=='kitchen'||document.hidden||fulfillmentLocks.size||kitchenHasKeyboardFocus()))return;
   $('kitchen-sync').textContent='Última actualización: '+new Date().toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'America/Hermosillo'});
   if(background&&JSON.stringify(data.orders)===JSON.stringify(orders)){
    if(kitchenMessage.getAttribute?.('data-sync-error')==='true'){kitchenMessage.textContent='Cola actualizada.';kitchenMessage.setAttribute('data-sync-error','false');}
    return;
   }
   orders=data.orders;renderOrders();
   if(background)void refreshLowStock(epoch);
   if(!connectionLoaded&&currentView==='pos')void checkPrinter();
   crmMessage.textContent=orders.length?'Pedidos cargados: '+orders.length+'.':'Aún no hay pedidos.';
   kitchenMessage.textContent='Cola actualizada.';kitchenMessage.setAttribute('data-sync-error','false');
  }catch(error){
   if(background&&error.status!==401){
    if(epoch!==version||currentView!=='kitchen')return;
    const note='No se pudo actualizar Cocina. Se conservan los últimos pedidos.';
    if(kitchenMessage.textContent!==note)kitchenMessage.textContent=note;
    kitchenMessage.setAttribute('data-sync-error','true');
   }else handle(error,operatorMessage(),epoch);
  }
  finally{loading=false;reload.disabled=false;$('kitchen-refresh').disabled=false;if(epoch!==version&&active)void refresh();}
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
  printThermal([el('h3','Garden Waffle'),el('p','CALIBRACIÓN POS-58 · SIN VENTA'),el('p','Límite de 32 caracteres:'),el('p','|123456789012345678901234567890|','thermal-ruler'),row('Acentos','Canción · Café'),row('Waffle de pollo con miel picante × 2',money(21000)),row('Importe de muestra',money(21050)),el('p','FIN DE CALIBRACIÓN')]);
 });
 $('add-pos').addEventListener('click',()=>{
  const n=Number($('pos-qty').value);
  if(!Number.isSafeInteger(n)||n<1){posMessage.textContent='Selecciona una cantidad de al menos una pieza.';return;}
  selectPosProduct($('pos-item').value,n,$('add-pos'),null,true);
 });
 $('pos-item').addEventListener('input',renderSale);
 cash.addEventListener('input',renderSale);
 cashier.addEventListener('submit',async e=>{
  e.preventDefault();if(!active||save.disabled)return;const epoch=version,received=cents(cash.value);
  const saleItems=items(posCart);
  posRetry??={requestId:crypto.randomUUID(),items:saleItems,cash:received,expectedUnits:expectedUnits(saleItems)};savePending=true;renderSale();
  try {
   const order=await api('/api/operators/sales',{body:posRetry});
   if(epoch!==version)return;
   posRetry=null;posCart.clear();cash.value='';posMessage.textContent='Venta guardada · '+short(order.folio)+'.';viewPosReceipt(order);void refresh();
   if(inventory)void refreshInventory();
   else if(products.some(p=>Number.isSafeInteger(p.available))){try{const snapshot=await api('/api/catalog');if(epoch===version){products=snapshot.catalog;paintCatalog();}}catch{}}
  }catch(error){
   if(epoch!==version)return;
   if(!error.status||error.status>=500||error.status===429){
    posMessage.textContent=error.status===429?'Espera un minuto y reintenta la misma venta.':'No se pudo confirmar la venta. Reintenta la misma venta sin registrarla de nuevo.';
    return;
   }
   posRetry=null;
   if(error.status===401){setSession(false,'La sesión expiró. Al volver a entrar, revisa Pedidos antes de registrar otra vez.');$('key').focus();}
   else handle(error,posMessage,epoch);
   if(['inventory_unavailable','menu_price_changed'].includes(error.code)&&active&&epoch===version){
    try{const snapshot=await api('/api/catalog');if(active&&epoch===version){products=snapshot.catalog;paintCatalog();}}catch{}
   }
  }
  finally{savePending=false;renderSale();}
 });
 reload.addEventListener('click',refresh);
 $('kitchen-refresh').addEventListener('click',refresh);
 for(const name of Object.keys(views))$('view-'+name).addEventListener('click',e=>{e.preventDefault();switchView(name);});
 switchView('pos');
 for(const id of ['crm-search','crm-source','crm-pay','crm-stage'])$(id).addEventListener('input',renderOrders);
 renderSale();
 const epoch=version;
 try{await api('/api/operators/session');if(epoch===version){setSession(true);await refresh();}}
 catch(error){if(epoch===version){if(error.status!==401){authMessage.hidden=false;authMessage.textContent=error.message;}}}
}
