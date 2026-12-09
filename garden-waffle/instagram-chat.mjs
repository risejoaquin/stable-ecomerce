import {randomUUID} from 'node:crypto';
import {quote,menuDisplay,formatCurrency,fromMinorUnits,DELIVERY_MINOR,operationalStatus} from './domain.mjs';

const norm=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('_',' ').replace(/[.!?¡¿,:]+/g,' ').replace(/\s+/g,' ').trim();
const clean=(s,max)=>String(s??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,max);
const mx=c=>formatCurrency(fromMinorUnits(c));
const qa='Esta es una prueba: no cobres dinero ni prepares el pedido.';
const defaultState=()=>({items:[],mode:'',address:'',name:'',cash:false,payment:''});
const orderTtl=30*60_000;
const aliases={
 pollo_picante:['chicken waffle spicy honey','chicken waffle','waffle de pollo picante','pollo picante','spicy honey','spicy'],
 pollo_bbq:['chicken waffle bbq','waffle de pollo bbq','pollo bbq','bbq','barbecue'],
 jamon_queso:['waffle de jamon y queso','jamon y queso','jamon queso'],
 fresa:['waffle de fresa y crema','fresa y crema','fresas con crema','fresa','fresas'],
 platano_chocolate:['platano con chocolate','platano y chocolate','platano chocolate','platano'],
 azucar_canela:['azucar y canela','azucar con canela','azucar canela','canela']
};
const numbers={un:1,una:1,uno:1,in:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,diez:10};
const qtyPattern='-?\\d+|'+Object.keys(numbers).join('|');
const qtyRe=new RegExp('(?:^| )('+qtyPattern+')(?: (?:waffles?)(?: de)?)?$');
const escape=s=>s.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
const getMode=s=>{
 const pickup=/(?:^| )(?:recoger|recojo|pickup|para llevar)(?: |$)/.test(s);
 const delivery=/(?:^| )(?:domicilio|delivery|envio|entrega)(?: |$)/.test(s);
 return pickup&&delivery?'ambiguous':pickup?'pickup':delivery?'delivery':'';
};
const modeText=m=>m==='pickup'?'Recoger':'A domicilio';
const formatName=s=>/^[\p{L}][\p{L}\p{M} .'’-]{0,69}$/u.test(s)&&s.split(' ').length<=5?s:'';
const addressOK=s=>s.length>=8&&s.length<=170&&/[\p{L}]/u.test(s)&&(/\d/.test(s)||/\b(calle|colonia|avenida|carretera|frente|entre|esquina|lote|andador|sector|domicilio|direccion)\b/i.test(s));
const nameSet=(name)=>formatName(clean(name,70));
function stockFor(menu,id,qty){
 const p=menu.find(p=>p.id===id);
 return p&&!p.paused&&(!Number.isSafeInteger(p.available)||p.available>=qty);
}
function availableMenu(menu){
 return menu.filter(p=>stockFor(menu,p.id,1)).map(p=>'• '+menuDisplay(p).displayTitle+' · '+menuDisplay(p).displayPrice).join('\n')||'No quedan waffles disponibles por ahora.';
}
function heading(menu){
 const rows=menu.map(p=>{const v=menuDisplay(p);return '• '+v.displayTitle+' · '+v.displayPrice+(stockFor(menu,p.id,1)?'':' (agotado)');});
 return (rows.length?'Menú Garden Waffle\n'+rows.join('\n'):'Por ahora no hay waffles en el menú.')+
  '\nRecoger sin cargo de envío · Domicilio +'+mx(DELIVERY_MINOR)+' MXN.\nDime qué waffles quieres y si es para recoger o a domicilio.';
}
function exactProducts(text,menu){
 const byAlias=new Map();
 for(const p of menu)for(const a of [p.id,p.title??p.name,p.name,...(aliases[p.id]??[])]){
  const k=norm(a);if(k){const list=byAlias.get(k)??new Set();list.add(p.id);byAlias.set(k,list);}
 }
 const sorted=[...byAlias.keys()].sort((a,b)=>b.length-a.length);
 if(!sorted.length)return {items:[],rest:text};
 const re=new RegExp('(?:^| )('+sorted.map(escape).join('|')+')(?= |$)','g');
 const matches=[];let m;
 while((m=re.exec(text))){
  const a=m[1],start=m.index+(m[0].length-a.length),end=start+a.length,set=byAlias.get(a);
  if(set.size!==1)return {error:'Hay más de un producto con ese nombre. Escribe la opción exacta del MENÚ.'};
  matches.push({id:[...set][0],start,end});
 }
 const parts=[],items=[];let after=0;
 for(const row of matches){
  const left=text.slice(after,row.start).trimEnd(),n=left.match(qtyRe),qty=n?(Object.hasOwn(numbers,n[1])?numbers[n[1]]:Number(n[1])):1;
  if(!Number.isSafeInteger(qty)||qty<1||qty>10)return {error:'Escribe una cantidad entre 1 y 10 por producto.'};
  parts.push(n?left.slice(0,n.index):left);
  items.push({id:row.id,qty,explicitCount:Boolean(n)});
  after=row.end;
 }
 parts.push(text.slice(after));
 return {items,rest:parts.join(' ').trim()};
}
const acceptedConnector=new Set(['quiero','quisiera','dame','deseo','pedir','me','das','da','puedes','poner','pon','agrega','agregar','anade','anadir','suma','sumar','otro','otra','tambien','un','una','in','el','la','los','las','de','y','e','unidades','x','waffle','waffles','por','favor','gracias','para','recoger','recojo','pickup','llevar','a','al','domicilio','delivery','envio','entrega','con','pago','efectivo','quita','quitar','elimina','eliminar','cantidad','cambia','aumenta','reduce','pedido','mi','mixto','hola','buenas','buenos','tardes','dias','noches','pagar','pagare','en','recibir','al','paso','voy','pasar']).add('y');
const noUnknownResidue=s=>s.split(' ').every(w=>!w||acceptedConnector.has(w));
const nextField=s=>!s.items.length?'items':!s.mode?'mode':s.mode==='delivery'&&!s.address?'address':!s.name?'name':!s.cash&&!s.payment?'cash':'ready';
const prompt={
 items:'¿Qué waffles quieres? Puedes escribir, por ejemplo, «un chicken waffle y una fresa y crema».',
 mode:'¿Tu pedido es para recoger o a domicilio?',
 address:'¿Cuál es la dirección? Escribe calle, número y una referencia si hace falta. Usa datos ficticios para esta prueba.',
 name:'¿A nombre de quién va el pedido de prueba?',
 cash:'En Instagram el pedido queda en efectivo al recibir, sin cargo en línea. ¿Te parece bien el efectivo? Responde «efectivo» para continuar.'
};
const regular=s=>s.length?norm(s):'';
function collectFields(text){
 const fields={};const residual=[];
 for(const part of text.split(/\n|;/)){
  const m=part.trim().match(/^([^:]{1,20}):\s*(.+)$/);
  if(!m){residual.push(part);continue;}
  const key=norm(m[1]);
  if(['nombre','direccion','domicilio','pago','modalidad','producto','cantidad'].includes(key))fields[key==='domicilio'?'direccion':key]=m[2];
  else residual.push(part);
 }
 return {fields,residual:residual.join(' ')};
}
const statuses={received:'recibido',preparing:'en preparación',ready_pickup:'listo para recoger',out_for_delivery:'en reparto',completed:'entregado',awaiting_payment:'pendiente de pago'};
const shortFolio=f=>f.slice(0,8).toUpperCase();
function statusLine(db,last){
 const o=last&&db.folio(last);
 if(!o||o.source!=='instagram')return 'No encuentro un pedido confirmado de esta conversación.';
 const ui=db.inventory.state(o.request_id)==='hold'?'en revisión por falta de ingredientes':statuses[operationalStatus(o)]??'en revisión';
 const cash=o.payment==='cash'?(o.cash_received?'efectivo registrado':'efectivo por cobrar'):o.payment==='paid'&&o.details?.paymentMethod==='transfer'?'transferencia verificada':'pago pendiente';
 return 'Folio '+shortFolio(o.folio)+' · '+ui+' · '+cash+'.';
}
export function instagramConversation({db,key,prior,text,menu,now,sent,event,outboxId,onOrderConfirmed,pickupAddress,senderProfile,transfer,reply}){
 const original=text.trim(),s=norm(original),expired=Boolean(prior&&prior.expires<=now);
 const saved=prior?.data?.chat;
 const state=(!expired&&saved&&!prior.folio)?{...saved,items:saved.items.map(v=>({...v}))}:defaultState();
 const enabled=typeof transfer?.register==='function';
 const paymentPrompt=enabled?'¿Pagas en efectivo al recibir o por transferencia?':'En Instagram el pedido queda en efectivo al recibir, sin cargo en línea. Responde «efectivo» para continuar.';
 const prompts={...prompt,cash:paymentPrompt};
 const last=prior?.folio??prior?.data?.lastFolio??'';
 const persist=()=>db.zSaveDraft(key,'-',sent,now+orderTtl,{chat:state,lastFolio:last});
 const replyNext=()=>{persist();return prompts[nextField(state)]??'Dime qué quieres cambiar.';};
 const supplyOptions=prefix=>prefix+' Opciones disponibles:\n'+availableMenu(menu);
 const help='Escribe MENÚ para ver los waffles, dime cuáles quieres y para recoger o domicilio, o usa EDITAR, CANCELAR o ESTADO.';
 const finish=(q,fulfillment)=>{
  if(state.payment==='transferencia'){
   if(!enabled)return 'La transferencia todavía no está habilitada aquí. No se registró el pedido.';
   const pending=transfer.pending?.(key);
   if(pending?.folio)return 'Ya hay una transferencia pendiente en este chat. Folio '+shortFolio(pending.folio)+'. No generé otra solicitud.';
   const result=transfer.register({scope:key,requestId:state.requestId,mode:fulfillment,details:q,now,reply});
   db.zConfirm(key,result.folio,sent);
   return 'Solicitud de prueba registrada. Folio '+shortFolio(result.folio)+'. Total '+mx(q.total)+' MXN. Transferencia pendiente de revisión manual. No se ha confirmado el pago ni se enviará a cocina. Si ya transferiste puedes enviar una foto con «Folio '+shortFolio(result.folio)+'».';
  }
  const ord=db.put({request_id:randomUUID(),folio:randomUUID(),fingerprint:event,source:'instagram',payment:'cash',
   created:new Date(now).toISOString(),fulfillment,total_minor:q.total,details:q});
  db.inventory.capture(ord.request_id,ord.details.lines);
  db.inventory.settle(ord);
  onOrderConfirmed(ord.request_id);
  db.zConfirm(key,ord.folio,sent);
  return 'Pedido de prueba confirmado. Folio '+shortFolio(ord.folio)+'. Total '+mx(q.total)+'. Efectivo por cobrar al recibir; no se hizo un cargo en línea. NO PREPARAR.';
 };
 const pickupName=()=>{
  if(state.mode!=='pickup'||state.name)return;
  const display=nameSet(senderProfile?.name);
  const handle=typeof senderProfile?.username==='string'&&/^[A-Za-z0-9_.]{1,30}$/.test(senderProfile.username)?'@'+senderProfile.username:'';
  state.name=display||handle;
 };
 const preview=(prefix='')=>{
  pickupName();
  const next=nextField(state);if(next!=='ready')return replyNext();
  const q=quote(state.items,state.mode,{products:menu}),token=randomUUID().slice(0,8);
  state.requestId=randomUUID();
  if(!db.inventory.canCapture(q.lines)){persist();return supplyOptions('No hay ingredientes suficientes para esa combinación. Puedes quitar una opción o cambiar cantidades.');}
  db.zSaveDraft(key,token,sent,now+orderTtl,{chat:state,lastFolio:last,mode:state.mode,details:{...q,name:state.name,address:state.mode==='delivery'?state.address:'',cash:null,change:null},summaryEvent:outboxId});
  return (prefix?prefix+'\n':'')+'Resumen de prueba:\n'+q.lines.map(l=>'• '+l.quantity+' × '+l.name+' · '+mx(l.quantity*l.unit)).join('\n')+
   '\n'+modeText(state.mode)+' · Subtotal '+mx(q.subtotal)+' · Envío '+mx(q.delivery)+' · Total '+mx(q.total)+' MXN. '+(state.payment==='transferencia'?'Transferencia pendiente de revisión manual.':'Efectivo por cobrar.')+'\n'+
   'Responde CONFIRMO '+token+' (o SÍ después de ver este resumen). Puedes escribir EDITAR o CANCELAR. '+qa;
 };
 if(/^(menu|carta|catalogo)( por favor)?$/.test(s)||/^(que (?:tienen|venden|hay)|me (?:manda|mandas|pasas) el menu)$/.test(s))return heading(menu);
 if(/^(hola|buen(?:os dias|as tardes|as noches)|buenas|ayuda|informacion)( garden waffle)?$/.test(s))return 'Hola, soy el asistente de Garden Waffle. '+help;
 if(/^(gracias|muchas gracias|ok|sale|va|entiendo)$/.test(s))return state.items.length?prompts[nextField(state)]??'Para confirmar, usa el código del resumen.':help;
 if(/\b(?:humano|persona real|encargad[oa]|asesor|hablar con alguien)\b/.test(s))return 'Puedes dejar tu solicitud en este mismo chat para que la vea una persona del negocio. No puedo garantizar cuándo la revisará.';
 if(/^(?:cual es )?(?:la )?(?:ubicacion|direccion|donde (?:estan|se recoge|puedo recoger))$/.test(s)){
  const address=clean(pickupAddress,170);
  return address?'Punto de recogida: '+address+'. Elige «recoger» al pedir.':'No tengo una dirección de recogida confirmada en este chat. Pídela al negocio antes de acudir.';
 }
 if(/\b(?:horario|hora abren|cuanto tarda|tiempo (?:de|para)|cuando abren|hora cierran|manana|hoy a las|programad[oa])\b/.test(s))return 'No puedo confirmar horarios, tiempos ni pedidos programados por este chat. Consulta directamente con el negocio.';
 if(/^(?:pago|pagos|formas? de pago|como (?:pago|puedo pagar)|aceptan tarjeta)$/.test(s))return enabled?'En este canal de prueba puedes elegir efectivo al recibir o transferencia revisada por el negocio. No envíes datos de tarjeta ni claves.':'En este canal de prueba solo efectivo al recibir. No se hacen cargos en línea. No envíes datos de tarjeta, cuenta ni comprobantes por el chat.';
 const transferWord=/\b(?:transferencia|transferir|spei|clabe)\b/.test(s);
 if(transferWord&&!enabled) return 'La transferencia todavía no está habilitada aquí. No envíes datos bancarios ni comprobantes. No se registró el pedido ni se verificó ningún pago. Podemos seguir con efectivo al recibir.';
 if(/\b(?:tarjeta|paypal|stripe)\b/.test(s))return 'Esta conversación de prueba no acepta tarjeta ni pagos en línea. No envíes datos de pago. Si quieres seguir, indica Pago: efectivo al recibir.';
 const check=s.match(/^(?:estado|seguimiento|mi pedido)(?: (?:folio )?([0-9a-f-]{8,36}))?$/);
 if(check){
  const pending=enabled&&transfer.pending?.(key);
  if(pending?.folio&&(!check[1]||check[1]===pending.folio.slice(0,8).toLowerCase()||check[1]===pending.folio.toLowerCase()))
   return 'Folio '+shortFolio(pending.folio)+' · transferencia pendiente de revisión manual.';
  if(check[1]&&(!last||check[1]!==last&&check[1]!==last.slice(0,8)))return 'No encuentro ese folio en esta conversación.';
  return statusLine(db,last);
 }
 if(/^(cancelar|cancela|cancelo|cancela mi pedido)$/.test(s)){
  if(!state.items.length)return last?'Ese pedido ya fue registrado. Para solicitar una cancelación déjala por aquí para revisión del negocio.':'No hay un pedido en borrador para cancelar.';
  Object.assign(state,defaultState());persist();return 'Borrador cancelado. No se registró ni se cobró ningún pedido.';
 }
 if(/^nuevo pedido$/.test(s)){Object.assign(state,defaultState());return replyNext();}
 if(/^(editar|editar pedido|cambiar)$/.test(s)&&!state.items.length&&last)return 'El pedido confirmado no se puede editar desde el chat. Deja el cambio al negocio para revisión. '+statusLine(db,last);
 if(/^(editar|editar pedido|cambiar|no)$/.test(s)&&state.items.length){
  persist();return 'Borrador en edición. Escribe «Agrega fresa», «Quita pollo BBQ», «Cantidad 2 fresa», «Recoger» o «Domicilio». Te mostraré un nuevo resumen antes de confirmar.';
 }
 const confirm=s.match(/^confirmo ([0-9a-f]{8})$/);
 const yes=/^(si|si confirmo|confirmo|de acuerdo)$/.test(s);
 if(confirm||yes){
  if(prior?.folio&&(!confirm||confirm[1]===prior.token))return 'Ese pedido ya se registró. Folio '+shortFolio(prior.folio)+'. No se generó un segundo pedido.';
  const q=prior?.data?.details??null;
  if(yes&&nextField(state)==='cash'&&!q){state.cash=true;state.payment='efectivo';return preview();}
  if(expired||!q||!prior||prior.token==='-'||confirm&&confirm[1]!==prior.token)
   return 'No tengo una cotización activa para ese código. '+(state.items.length?prompts[nextField(state)]??help:help);
  // A plain yes cannot confirm a preview the provider has not accepted for this exact conversation.
  if(yes&&!db.zReplyWasSent(prior.data?.summaryEvent))return 'Para confirmar después de ver el resumen, responde CONFIRMO seguido de su código.';
  if(!db.ordersOpen())return 'Los pedidos están pausados por ahora. No se registró ni se cobró nada.';
  if(q.lines.some(l=>!stockFor(menu,l.id,l.quantity))||!db.inventory.canCapture(q.lines)){
   persist();return supplyOptions('El producto se agotó antes de confirmar o no hay ingredientes suficientes. No se registró el pedido ni se hizo ningún cobro.');
  }
  if(q.lines.some(l=>menu.find(p=>p.id===l.id)?.cents!==l.unit)){
   if(!state.items.length){Object.assign(state,{items:q.lines.map(l=>({id:l.id,quantity:l.quantity})),mode:prior.data.mode,name:q.name,address:q.address,cash:true});}
   return preview('El precio cambió. Revisa este nuevo resumen; no se registró ni cobró el pedido.');
  }
  return finish(q,prior.data.mode);
 }
 if(!db.ordersOpen())return 'Los pedidos están pausados por ahora. No se registró ni se cobró nada.';
 const {fields,residual}=collectFields(original);
 const fieldStep=nextField(state);
 const transferChoice=/\b(?:(?:pago|pagar|pagare)(?: (?:con|por|en|mediante))? (?:transferencia|spei)|por transferencia)\b/;
 const exactTransfer=/^(?:transferencia|spei|transferencia bancaria)$/;
 const paymentText=norm(fields.pago??'');
 const naturalTransfer=enabled&&(exactTransfer.test(paymentText)||transferChoice.test(norm(residual))||(fieldStep==='cash'&&exactTransfer.test(norm(residual))));
 if(transferWord&&!naturalTransfer)return 'Si quieres pagar por transferencia, escribe «pago con transferencia». No compartas datos de tu cuenta.';
 if(naturalTransfer&&/\befectivo\b/.test(s))return 'Elige una sola forma de pago: efectivo o transferencia.';
 if(naturalTransfer){state.cash=false;state.payment='transferencia';}
 let remainder=regular(residual),edit=naturalTransfer;
 const orderIntent=/\b(?:quiero|quisiera|dame|deseo|pedir|me das)\b/.test(remainder);
 if(naturalTransfer)remainder=remainder.replace(transferChoice,'').replace(exactTransfer,'').trim();
 let mode=getMode(regular(fields.modalidad??'')||remainder);
 const simpleMode=/^(?:para |a )?(?:recoger|recojo|pickup|domicilio|entrega|envio|delivery|para llevar)$/.test(remainder);
 if(mode==='ambiguous')return 'Elige una modalidad: ¿recoger o a domicilio?';
 const conventionalName=original.match(/^(?:soy|me llamo|mi nombre es)\s+(.+)$/i)?.[1];
 if(fields.nombre!==undefined||conventionalName){
  const name=nameSet(fields.nombre??conventionalName);
  if(!name)return prompt.name;
  state.name=name;edit=true;if(conventionalName)remainder='';
 }
 if(fields.direccion!==undefined){
  const a=clean(fields.direccion,170);if(!addressOK(a))return prompt.address;
  state.address=a;edit=true;
 }
 if(fields.pago!==undefined){
  if(!naturalTransfer&&paymentText!=='efectivo')return paymentPrompt;
  if(!naturalTransfer){state.cash=true;state.payment='efectivo';}edit=true;
 }
 if(fields.modalidad!==undefined&&!mode)return prompt.mode;
 if(mode&&(fields.modalidad!==undefined||simpleMode)){
  state.mode=mode;if(mode==='pickup')state.address='';
  edit=true;if(simpleMode)remainder='';
 }
 if(/^(?:efectivo|pago(?: en)? efectivo|en efectivo)$/.test(remainder)){state.cash=true;state.payment='efectivo';edit=true;remainder='';}
 else if(/^(?:no|tarjeta|transferencia|pago(?: con| por)? (?:tarjeta|transferencia))$/.test(remainder)&&fieldStep==='cash')return prompt.cash;
 if(remainder&&fieldStep==='address'&&fields.direccion===undefined&&addressOK(clean(original,170))&&!/^(?:quiero|agrega|quita|cantidad)\b/.test(remainder)){
  state.address=clean(original,170);return preview();
 }
 if(/^pollo(?: para recoger| a domicilio)?$/.test(remainder)||/^(?:quiero|dame)(?: un| uno| in)? pollo(?: para recoger| a domicilio)?$/.test(remainder))
  return 'Tenemos Chicken Waffle Spicy Honey y Pollo BBQ. ¿Cuál quieres?';
 const change=remainder.match(/^(?:(quita|elimina|cantidad|cambia) )/);
 const source=regular(fields.producto??'')||remainder;
 const chosen=exactProducts(source,menu);
 if(chosen.error)return chosen.error;
 if(chosen.items.length){
  if(!noUnknownResidue(chosen.rest))return supplyOptions('Entendí un producto, pero no pude identificar todo lo que pediste. No añadí nada; dime las opciones exactas.');
  if(fields.cantidad!==undefined){
   const qty=Number(fields.cantidad);if(!Number.isSafeInteger(qty)||qty<1||qty>10||chosen.items.length!==1)return 'Indica una cantidad de 1 a 10 para un waffle.';
   chosen.items[0].qty=qty;chosen.items[0].explicitCount=true;
  }
  const basket=new Map((fields.producto!==undefined?[]:state.items).map(l=>[l.id,l.quantity]));
  for(const item of chosen.items){
   const old=basket.get(item.id)??0;
   if(change&&['cantidad','cambia'].includes(change[1])&&!item.explicitCount)return 'Indica el número y el waffle, por ejemplo «Cantidad 2 fresa». No cambié tu pedido.';
   if(change?.[1]==='quita'||change?.[1]==='elimina'){
    if(!old)return 'Ese waffle no estaba en el borrador. '+help;
    if(!item.explicitCount||item.qty>=old)basket.delete(item.id);else basket.set(item.id,old-item.qty);
   }else{
    const n=change?item.qty:old+item.qty;
    if(n>10)return 'El máximo es 10 por waffle en un pedido.';
    if(!stockFor(menu,item.id,n)){const title=menu.find(p=>p.id===item.id)?.title??'Ese waffle';return supplyOptions(title+' no está disponible en esa cantidad.');}
    basket.set(item.id,n);
   }
  }
  if(basket.size>10)return 'El máximo es 10 tipos de waffle en un pedido.';
  state.items=[...basket].map(([id,quantity])=>({id,quantity}));
  if(mode){state.mode=mode;if(mode==='pickup')state.address='';}
  const naturalCash=norm(fields.pago??'')==='efectivo'||/\b(?:(?:pago|pagar|pagare)(?: en)? efectivo|en efectivo al recibir)\b/.test(remainder);
  if(naturalCash){state.cash=true;state.payment='efectivo';}
  pickupName();
  const oneShot=(!saved||!saved.items.length||expired||prior?.folio)&&!change&&!fields.producto&&Boolean(mode)&&(naturalCash||naturalTransfer)&&orderIntent&&nextField(state)==='ready';
  if(oneShot){
   const q=quote(state.items,state.mode,{products:menu});
   if(!db.inventory.canCapture(q.lines)){persist();return supplyOptions('No hay ingredientes suficientes para esa combinación.');}
   const details={...q,name:state.name,address:state.mode==='delivery'?state.address:'',cash:null,change:null};
   const previous=prior?.folio&&!expired?db.folio(prior.folio):null;
   if(previous&&previous.fulfillment===state.mode&&(previous.payment==='transfer')===naturalTransfer&&JSON.stringify(previous.details)===JSON.stringify(details))
    return 'Ese pedido ya se registró. Folio '+shortFolio(previous.folio)+'. Si de verdad quieres otro igual, escribe NUEVO PEDIDO antes de repetirlo.';
   state.requestId=randomUUID();persist();
   return finish(details,state.mode)+'\n'+q.lines.map(l=>l.quantity+' × '+l.name).join(' · ')+' · '+modeText(state.mode)+' · Subtotal '+mx(q.subtotal)+' · Envío '+mx(q.delivery)+'.';
  }
  return preview();
 }
 if(remainder&&fieldStep==='name'&&!/^(?:quiero|pedir|agrega|pago|dame|quita|cantidad|pedido|confirmo)\b/.test(remainder)){
  const name=nameSet(original);
  if(name){state.name=name;return preview();}
 }
 if(fields.producto!==undefined||chosen.rest&&/\b(?:quiero|quisiera|waffles?|agrega|dame|pedido|pollo|chocolate)\b/.test(remainder)&&remainder!=='pedido')
  return supplyOptions('No encontré ese waffle. No cambié tu pedido.');
 if(edit)return preview();
 if(remainder==='pedido'||remainder==='pedir')return replyNext();
 return (expired?'El borrador anterior venció. ':'')+(state.items.length?prompts[nextField(state)]??help:'No entendí el mensaje. '+help);
}
