// Minor-unit arithmetic and request-key pattern adapted from the
// Stable E-Commerce POS domain (src/hooks/usePosCart.ts, main 37ba8bb).
export const toMinorUnits = amount => Math.round(amount * 100);
export const fromMinorUnits = cents => cents / 100;
export const formatCurrency = amount => new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(amount);
export const DELIVERY_MINOR=4000;
export const catalog=Object.freeze([
 Object.freeze({id:'fresa',name:'Fresa y crema',title:'Fresa y crema',tag:'Dulce',description:'Waffle con fresas y crema suave.',cents:9500,color:'berry'}),
 Object.freeze({id:'pollo_picante',name:'Chicken Waffle Spicy Honey',title:'Chicken Waffle Spicy Honey',tag:'Salado',description:'Waffle con pollo crujiente y miel picante.',cents:10500,color:'spicy'}),
 Object.freeze({id:'pollo_bbq',name:'Pollo BBQ',title:'Pollo BBQ',tag:'Salado',description:'Waffle con pollo y salsa BBQ.',cents:10500,color:'spicy'}),
 Object.freeze({id:'jamon_queso',name:'Jamón y queso',title:'Jamón y queso',tag:'Salado',description:'Waffle con jamón y queso.',cents:8900,color:'spicy'}),
 Object.freeze({id:'platano_chocolate',name:'Plátano con chocolate',title:'Plátano con chocolate',tag:'Dulce',description:'Waffle con plátano y chocolate.',cents:9900,color:'berry'}),
 Object.freeze({id:'azucar_canela',name:'Azúcar y canela',title:'Azúcar y canela',tag:'Dulce',description:'Waffle con azúcar y canela.',cents:7900,color:'berry'})
]);
export function menuDisplay(product){
 return {displayTitle:product.title??product.name,displayPrice:formatCurrency(fromMinorUnits(product.cents))};
}
export function validRequestId(value){return typeof value==='string'&&/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value);}
const legacy=Object.freeze({id:'chocolate',name:'Chocolate',cents:10500});
export function quote(items,mode,{includeLegacy=false,products=catalog}={}){
 const choices=includeLegacy?[...products,legacy]:products;
 if(!['pickup','delivery'].includes(mode))throw new Error('Selecciona recogida o entrega.');
 if(!Array.isArray(items)||items.length<1||items.length>10)throw new Error('Agrega un producto.');
 const counts=new Map;
 for(const item of items){
  if(!item||!Number.isInteger(item.quantity)||item.quantity<1||!choices.some(x=>x.id===item.id))throw new Error('Producto o cantidad inválidos.');
  const qty=(counts.get(item.id)??0)+item.quantity;if(qty>10)throw new Error('Máximo 10 por producto.');
  counts.set(item.id,qty);
 }
 const lines=Array.from(counts).sort(([a],[b])=>a.localeCompare(b)).map(([id,quantity])=>{
  const p=choices.find(x=>x.id===id);
  return {id,name:p.name,unit:p.cents,quantity};
 });
 const selected=[...counts.keys()].map(id=>choices.find(p=>p.id===id));
 if(mode==='delivery'&&selected.some(p=>p.pickupOnly===true))throw new Error('El chocolate solo está disponible para recoger.');
 if(selected.length&&selected.every(p=>p.kind==='topping'&&p.pickupOnly!==true))throw new Error('Agrega al menos un waffle para pedir extras.');
 const subtotal=lines.reduce((n,l)=>n+l.unit*l.quantity,0),delivery=mode==='delivery'?DELIVERY_MINOR:0;
 return {lines,subtotal,delivery,total:subtotal+delivery};
}

const fulfillmentPaths=Object.freeze({
 pickup:Object.freeze({received:'preparing',preparing:'ready_pickup',ready_pickup:'completed'}),
 delivery:Object.freeze({received:'preparing',preparing:'out_for_delivery',out_for_delivery:'completed'})
});
export const fulfillmentTargets=Object.freeze(['preparing','ready_pickup','out_for_delivery','completed']);
export const confirmedTransfer=o=>o?.source==='instagram'&&o.payment==='paid'&&o.details?.paymentMethod==='transfer';
export function operationalStatus(o){
 if(!(o.source==='web'&&['paid','cash'].includes(o.payment)||['pos','whatsapp','instagram'].includes(o.source)&&o.payment==='cash'||confirmedTransfer(o)))return 'awaiting_payment';
 return o.fulfillment_stage||'received';
}
export function nextFulfillment(o){return (Object.hasOwn(fulfillmentPaths,o.fulfillment)?fulfillmentPaths[o.fulfillment]:null)?.[operationalStatus(o)]??null;}

