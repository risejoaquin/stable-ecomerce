const $=id=>document.getElementById(id);
const money=v=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(v/100);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e};
async function api(path,{body}={}){
 const headers=body?{'Content-Type':'application/json'}:{};
 const res=await fetch(path,{credentials:'same-origin',method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
 const data=await res.json();
 if(!res.ok)throw Object.assign(new Error(data.error??'No se completó la solicitud.'),{status:res.status});
 return data;
}
const cart=new Map(),b=$('checkout'),msg=$('web-message');
let products=[],stripe=false,webKey=null;
function button(label,fn){const e=el('button',label,'btn');e.type='button';e.addEventListener('click',fn);return e;}
function illustration(color){
 const art=el('div','','art '+color),plate=el('div','','plate'),waffle=el('div','','waffle');
 art.setAttribute('aria-hidden','true');for(let i=0;i<4;i++)waffle.append(el('i'));plate.append(waffle);art.append(plate);return art;
}
function items(){return [...cart].map(([id,quantity])=>({id,quantity}));}
function detail(p){
 const panel=$('detail'),d=$('product-detail'),h=el('h2','Waffle de '+p.name.toLowerCase());h.id='detail-title';
 panel.replaceChildren(illustration(p.color),h,el('p',p.description),el('strong',money(p.cents)),el('br'),button('Agregar al carrito',()=>{adjust(p.id,1);d.close();}));
 d.showModal();
}
$('close-detail').addEventListener('click',()=>$('product-detail').close());
function showTicket(order){
 const t=$('ticket');
 const rows=[el('h3','Garden Waffle'),el('p','TICKET DE PRUEBA'),el('p','Folio: '+order.folio.slice(0,8).toUpperCase()),el('p',new Date(order.created).toLocaleString('es-MX',{timeZone:'America/Hermosillo'})),...order.details.lines.map(l=>row(l.name+' × '+l.quantity,money(l.unit*l.quantity))),row('Total',money(order.total)),row('Efectivo',money(order.details.cash)),row('Cambio',money(order.details.change))];
 t.hidden=false;t.replaceChildren(...rows,button('Imprimir ticket',()=>{const receipt=$('print-receipt');receipt.replaceChildren(...rows.map(x=>x.cloneNode(true)));receipt.hidden=false;window.print();}));
}
window.addEventListener('afterprint',()=>{$('print-receipt').hidden=true;});
function adjust(id,offset){const n=Math.min(10,(cart.get(id)??0)+offset);if(n<=0)cart.delete(id);else cart.set(id,n);webKey=null;render();}
function row(left,right){const d=el('div','','row');d.append(el('span',left),el('strong',right));return d;}
function render(){
 const out=$('lines');out.replaceChildren();
 let subtotal=0,count=0;
 for(const [id,n] of cart){const p=products.find(x=>x.id===id);if(!p)continue;subtotal+=p.cents*n;count+=n;const r=row(p.name+' × '+n,money(p.cents*n));for(const [symbol,offset] of [['−',-1],['+',1]]){const bt=button(symbol,()=>adjust(id,offset));bt.setAttribute('aria-label',(offset<0?'Reducir ':'Agregar ')+p.name);r.append(bt);}out.append(r);}
 if(!count)out.append(el('p','Tu carrito está vacío.'));
 const delivery=$('mode').value==='delivery';
 $('address-label').hidden=!delivery;$('address').required=delivery;
 $('count').textContent=count;
 $('totals').replaceChildren(row('Subtotal',money(subtotal)),row('Envío',money(delivery?4000:0)),row('Total',money(subtotal+(delivery?4000:0))));
 b.disabled=!stripe||!count;
}
try{
 const data=await api('/api/catalog');products=data.catalog;stripe=data.stripe;
 for(const p of products){
  const c=el('article','','card');
  c.append(illustration(p.color),el('p',p.tag,'meta'),el('h3','Waffle de '+p.name.toLowerCase()),el('p',p.description),el('strong',money(p.cents)),el('br'),button('Agregar al carrito',()=>adjust(p.id,1)),button('Ver detalle',()=>detail(p)));
  $('products').append(c);const op=el('option',p.name+' · '+money(p.cents));op.value=p.id;$('pos-item').append(op);
 }
 if(!stripe)msg.textContent='Stripe de prueba aún no está conectado. Puedes probar el menú y el carrito.';
 const q=new URLSearchParams(location.search);
 if(q.has('pedido')){const order=await api('/api/status/'+encodeURIComponent(q.get('pedido')));msg.textContent=order.payment==='paid'?'Pago de prueba confirmado. Folio: '+order.folio:'Pedido registrado. Aún no llega la confirmación de Stripe.';location.hash='carrito';}
 if(q.has('cancelado'))msg.textContent='Pago cancelado. No se confirmó ningún cobro.';
}catch(e){msg.textContent=e.message;}
render();
$('order').addEventListener('input',()=>{webKey=null;render();});
$('order').addEventListener('submit',async e=>{
 e.preventDefault();b.disabled=true;
 try{
  webKey??=crypto.randomUUID();
  const data=await api('/api/checkout',{body:{requestId:webKey,items:items(),mode:$('mode').value,name:$('customer').value,address:$('address').value}});
  location.assign(data.url);
 }catch(ex){msg.textContent=ex.message;render();}
});

if(document.body.dataset.page==='pos')startOperators();

async function startOperators() {
 const login=$('operator-login'),panel=$('operator-panel'),authMessage=$('auth-message'),cashier=$('cashier');
 const posMessage=$('pos-message'),crmMessage=$('crm-message'),cash=$('cash'),save=$('save-sale'),reload=$('recent');
 const labels={web:'Web',pos:'Caja',instagram:'Instagram'},payments={paid:'Pagado',unpaid:'Pendiente',cash:'Efectivo',refunded:'Reembolsado'};
 const refundLabels={none:'Sin reembolso',partial:'Reembolso parcial',full:'Reembolso total',pending:'Reembolso en proceso',failed:'Reembolso fallido',submitting:'Enviando',requires_action:'Requiere acción',succeeded:'Completado',canceled:'Cancelado'};
 const posCart=new Map(),refundAttempts=new Map();
 let posKey=null,orders=[],selected=null,loading=false,active=false,savePending=false,version=0;
 const ol=$('order-detail');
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
   $('ticket').hidden=true;$('ticket').replaceChildren();$('print-receipt').replaceChildren();$('print-receipt').hidden=true;cash.value='';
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
  const search=$('crm-search').value.trim().toLocaleLowerCase('es-MX'),source=$('crm-source').value,payment=$('crm-pay').value;
  return orders.filter(o=>(!source||o.source===source)&&(!payment||o.payment===payment||(payment==='refunded'&&o.refundStatus==='full'))
   &&(!search||[o.folio,o.details?.name].some(v=>String(v??'').toLocaleLowerCase('es-MX').includes(search))));
 }
 function renderOrders(){
  const results=shownOrders(),list=$('orders');list.replaceChildren();
  if(!results.length)list.append(el('p',orders.length?'No hay pedidos que coincidan.':'No hay pedidos cargados.'));
  for(const o of results){
   const div=el('div','','order-summary');
   const left=el('div');left.append(el('strong',(labels[o.source]??'Otro canal')+' · '+short(o.folio)),el('span',(payments[o.payment]??o.payment)+(o.refundStatus&&o.refundStatus!=='none'?' · '+(refundLabels[o.refundStatus]??o.refundStatus):'')+' · '+date(o.created),'order-meta'));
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
  ol.append(title,el('p',(labels[order.source]??'Otro canal')+' · '+date(order.created)),row('Folio completo',order.folio),row('Pago',payments[order.payment]??order.payment),row('Modalidad',order.fulfillment==='delivery'?'Entrega':'Recoger'));
  if(details.name)ol.append(row('Cliente',details.name));
  if(details.address)ol.append(row('Dirección',details.address));
  for(const l of (details.lines??[]))ol.append(row(l.name+' × '+l.quantity,money(l.unit*l.quantity)));
  if(details.delivery)ol.append(row('Envío',money(details.delivery)));
  ol.append(row('Total',money(order.total)));
  if(order.source==='pos')ol.append(button('Ver ticket de esta venta',()=>{showTicket(order);$('ticket').tabIndex=-1;$('ticket').focus();}));
  if(order.source==='web'&&Number.isSafeInteger(order.refundedCents)) {
   ol.append(row('Monto reembolsado',money(order.refundedCents)));
   if(Number.isSafeInteger(order.refundableCents))ol.append(row('Disponible para reembolso',money(order.refundableCents)));
   for(const r of order.refunds??[])ol.append(row('Reembolso · '+(refundLabels[r.status]??r.status),money(r.amountCents)));
   if(order.payment==='paid'&&order.refundableCents>0&&order.refundStatus!=='pending')addRefundForm(order);
  }
  ol.append(close);
 }
 function addRefundForm(order) {
  const form=el('form','','refund-form'),heading=el('h4','Reembolso Stripe · solo pruebas');
  const label=el('label','Monto a reembolsar (MXN)'),amount=el('input');
  amount.type='number';amount.min='.01';amount.max=(order.refundableCents/100).toFixed(2);amount.step='.01';
  amount.placeholder='Vacío = saldo total';amount.autocomplete='off';label.append(amount);
  const submit=el('button','Solicitar reembolso de prueba','btn'),status=el('p','','message');
  submit.type='submit';status.setAttribute('role','status');form.append(heading,label,submit,status);ol.append(form);
  form.addEventListener('submit',async e=>{
   e.preventDefault();
   const value=amount.value===''?null:cents(amount.value),effective=value??order.refundableCents;
   if(effective<=0||effective>order.refundableCents||(amount.value!==''&&value===null)){status.textContent='El monto no es válido.';return;}
   const key=order.folio+':'+(value??'total'),epoch=version;
   let requestId=refundAttempts.get(key);
   if(!requestId){
    if(!window.confirm('Solicitar un reembolso de prueba por '+money(effective)+' para este pedido. ¿Continuar?'))return;
    requestId=crypto.randomUUID();refundAttempts.set(key,requestId);
   }
   submit.disabled=true;
   try {
    const result=await api('/api/operators/orders/'+encodeURIComponent(order.folio)+'/refunds',{body:{requestId,...(value===null?{}:{amountCents:value})}});
    if(epoch!==version)return;
    refundAttempts.delete(key);
    const i=orders.findIndex(x=>x.folio===result.order?.folio);if(i>=0)orders[i]=result.order;
    renderOrders();crmMessage.textContent='Reembolso de prueba: '+(refundLabels[result.refund?.status]??'registrado')+'.';
   }catch(error){
    handle(error,status,epoch);
    if(error.status&&error.status<500&&error.status!==429)refundAttempts.delete(key);
   }finally{submit.disabled=false;}
  });
 }
 async function refresh() {
  if(!active||loading)return;
  const epoch=version;loading=true;reload.disabled=true;
  try {
   const data=await api('/api/operators/orders');
   if(epoch!==version)return;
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
 for(const id of ['crm-search','crm-source','crm-pay'])$(id).addEventListener('input',renderOrders);
 renderSale();
 const epoch=version;
 try{await api('/api/operators/session');if(epoch===version){setSession(true);await refresh();}}
 catch(error){if(epoch===version){if(error.status!==401){authMessage.hidden=false;authMessage.textContent=error.message;}}}
}
