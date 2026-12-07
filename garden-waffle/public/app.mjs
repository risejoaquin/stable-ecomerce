const $=id=>document.getElementById(id);
const money=v=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(v/100);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e};
async function api(path,{body,key}={}){
 const headers=body?{'Content-Type':'application/json'}:{};
 if(key)headers.authorization='Bearer '+key;
 const res=await fetch(path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
 const data=await res.json();
 if(!res.ok)throw new Error(data.error??'No se completó la solicitud.');
 return data;
}
const cart=new Map(),b=$('checkout'),msg=$('web-message');
let products=[],stripe=false,webKey=null,posKey=null;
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
$('cashier').addEventListener('input',()=>{posKey=null;});
$('cashier').addEventListener('submit',async e=>{
 e.preventDefault();const sb=e.submitter;sb.disabled=true;
 const p=$('pos-message');
 try{
  posKey??=crypto.randomUUID();
  const order=await api('/api/operators/sales',{key:$('key').value,body:{requestId:posKey,items:[{id:$('pos-item').value,quantity:Number($('pos-qty').value)}],cash:Math.round(Number($('cash').value)*100)}});
  p.textContent='Venta guardada.';
  showTicket(order);
 }catch(ex){p.textContent=ex.message;}finally{sb.disabled=false;}
});
$('recent').addEventListener('click',async()=>{
 try{const data=await api('/api/operators/orders',{key:$('key').value});const names={web:'Web',pos:'Caja',instagram:'Instagram'};$('orders').replaceChildren(...data.orders.map(o=>{const r=row((names[o.source]??o.source)+' · '+o.folio.slice(0,8)+' · '+o.payment,money(o.total));if(o.source==='pos')r.append(button('Ver ticket',()=>showTicket(o)));return r;}));$('pos-message').textContent=data.orders.length?'Pedidos cargados.':'Aún no hay pedidos.';}
 catch(ex){$('pos-message').textContent=ex.message;}
});
