import {createHash,createHmac,timingSafeEqual,randomUUID} from 'node:crypto';
import {quote,formatCurrency,fromMinorUnits,catalog,menuDisplay,DELIVERY_MINOR} from './domain.mjs';
import {instagramConversation} from './instagram-chat.mjs';
const short=(s,n)=>typeof s==='string'&&s.length<=n?s:'';
const simplify=s=>s.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
const trim=(s,n)=>s.trim().replace(/\s+/g,' ').slice(0,n);
const mx=s=>formatCurrency(fromMinorUnits(s));
const pilotId=value=>typeof value==='string'&&/^[A-Za-z0-9:_-]{1,180}$/.test(value);
const eventId=value=>typeof value==='string'&&/^[!-~]{1,180}$/.test(value);
const scopedConfig=({profileId,accountId,allowedSender,allowedConversation}={},platform='instagram')=>
 pilotId(accountId)&&(platform==='instagram'&&pilotId(allowedConversation)||[profileId,allowedSender].every(pilotId));
// Old queued replies or replies for a previous tester cannot leave the IG pilot.
export function instagramReplyPrefix({profileId,accountId,allowedSender,allowedConversation}){
 return 'instagram-qa:'+createHash('sha256').update(JSON.stringify([profileId,accountId,allowedSender,...(allowedConversation?[allowedConversation]:[])])).digest('hex')+':';
}
export function isZernioPilotReady(config={},platform='instagram'){
 return scopedConfig(config,platform)&&typeof config.apiKey==='string'&&Boolean(config.apiKey.trim())&&
  typeof config.secret==='string'&&config.secret.length>=20&&Boolean(config.secret.trim());
}
export function validZernioEnvelope(body,headers){
 return eventId(body?.id)&&
  typeof body.event==='string'&&/^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/.test(body.event)&&
  body.id===headers?.['x-zernio-event-id']&&body.event===headers?.['x-zernio-event'];
}
export function validZernio(raw,signature,secret){
 if(typeof secret!=='string'||secret.length<20||typeof signature!=='string'||!/^[a-f0-9]{64}$/i.test(signature))return false;
 return timingSafeEqual(Buffer.from(signature,'hex'),createHmac('sha256',secret).update(raw).digest());
}
export function parseInstagram(text,products=catalog){
 const lines=text.trim().split(/\n|;/).map(s=>s.trim()).filter(Boolean);
 if(!lines.length)return {action:'ignore'};
 const head=simplify(lines[0]);
 if(head==='menu')return {action:'menu'};
 if(head==='pedido'){
  const fields={};
  for(const l of lines.slice(1)){
   const colon=l.indexOf(':');if(colon<1)continue;
   const key=simplify(l.slice(0,colon));const value=trim(l.slice(colon+1),170);
   if(['producto','cantidad','modalidad','nombre','direccion'].includes(key))fields[key]=value;
  }
  const product=products.find(p=>p.kind!=='topping'&&[p.id,simplify(p.name),simplify(p.title??p.name)].includes(simplify(fields.producto??'')));
  const qty=Number(fields.cantidad??0),mode=simplify(fields.modalidad??'');
  return {action:'draft',product,qty,mode:mode==='recoger'?'pickup':mode==='entrega'||mode==='domicilio'?'delivery':'',name:trim(fields.nombre??'',80),address:fields.direccion??''};
 }
 const token=/^confirmo ([\da-f]{8})$/.exec(head)?.[1];if(token)return {action:'confirm',token};
 return {action:'ignore'};
}
const menuOnly='Solo el menú está disponible en Instagram. No se reciben pedidos por este canal.';
const cashForm='Escribe en un mensaje: PEDIDO; Producto: nombre o clave del menú; Cantidad: 1; Modalidad: recoger o entrega; Nombre: tu nombre; Pago: efectivo. Si es entrega, agrega Dirección: calle y referencia. No envíes datos bancarios.';
const hasCashAgreement=text=>{
 const payments=text.split(/\n|;/).map(s=>simplify(s)).filter(s=>/^pago\s*:/.test(s));
 return payments.length===1&&/^pago\s*:\s*efectivo$/.test(payments[0]);
};
export function processZernio({db,body,profileId,accountId,allowedSender,allowedConversation,now=Date.now(),platform='instagram',instagramOrderQA=false,pickupAddress='',transfer=null,verifiedReceipt=null,onOrderConfirmed=()=>{}}){
 if(!['instagram','whatsapp'].includes(platform))return {ignored:true};
 const whatsapp=platform==='whatsapp',acceptOrders=whatsapp||instagramOrderQA===true,instruction=acceptOrders?cashForm:menuOnly;
 if(!scopedConfig({profileId,accountId,allowedSender,allowedConversation},platform))return {ignored:true};
 if(body?.event==='webhook.test'||body?.test===true)return {ignored:true};
 const m=body?.message,a=body?.account,providerEvent=body?.id;
 if(body?.event!=='message.received'||m?.direction!=='incoming'||m?.platform!==platform||a?.accountId!==accountId||(profileId&&a?.profileId!==profileId)||body?.metadata?.standby||!eventId(providerEvent))return {ignored:true};
 const event=whatsapp?'whatsapp:'+providerEvent:providerEvent;
 const conv=m.conversationId,sender=m.sender?.id,text=short(m.text,1600),sent=Date.parse(m.sentAt);
 const images=Array.isArray(m.attachments)?m.attachments.filter(a=>a?.type==='image'):[];
 const imageMessage=!whatsapp&&acceptOrders&&typeof transfer?.attach==='function'&&images.length>0;
 if(!pilotId(conv)||!pilotId(sender)||(allowedSender&&sender!==allowedSender)||(!whatsapp&&allowedConversation&&conv!==allowedConversation)||(!text&&!imageMessage)||!Number.isFinite(sent)||sent<now-86300000||sent>now+60000)return {ignored:true};
 const key=createHash('sha256').update(JSON.stringify([whatsapp?'whatsapp':'instagram-order-qa-v1',profileId,accountId,conv,sender])).digest('hex'),menu=db.catalog().filter(p=>!p.hidden&&p.kind!=='topping'),parsed=parseInstagram(text,menu);
 if(parsed.action==='ignore'&&(whatsapp||!acceptOrders))return {ignored:true};
 const outboxId=whatsapp?event:instagramReplyPrefix({profileId,accountId,allowedSender,allowedConversation})+event;
 return db.zTransaction(()=>{
  if(!db.zRegister(event,now))return {duplicate:true};
  const prior=db.zDraft(key);
  if(prior&&prior.sent>sent)return {ignored:true};
  if(!whatsapp&&acceptOrders){
   if(imageMessage){
    const pending=transfer?.pending?.(key), explicit=text.match(/^(?:folio\s*[:#]?\s*)?([0-9a-f]{8}|[0-9a-f-]{36})$/i)?.[1]?.toLowerCase();
    let response='No hay una transferencia pendiente de esta conversación. No se guardó la foto ni se verificó ningún pago.';
    if(pending?.folio){
     const full=pending.folio.toLowerCase(), f=full.slice(0,8);
     if(text&&explicit!==full&&explicit!==f)response='Para vincular una foto a tu pedido, envía una sola imagen con «Folio '+f.toUpperCase()+'» como texto. No se guardó la foto.';
     else if(images.length!==1||verifiedReceipt?.event!==providerEvent||!Buffer.isBuffer(verifiedReceipt?.receiptBytes)
      ||!['image/jpeg','image/png'].includes(verifiedReceipt?.contentType))response='No pude guardar la foto en esta prueba. Reenvía una sola imagen JPG o PNG por este chat, o espera la revisión manual. El pago no está confirmado.';
     else{
      const stored=transfer.attach?.({scope:key,folio:pending.folio,receiptBytes:verifiedReceipt.receiptBytes,contentType:verifiedReceipt.contentType,now});
      response=stored?'Recibí tu comprobante para el folio '+f.toUpperCase()+'. Está pendiente de revisión manual; el pago no está confirmado.':'No pude vincular la foto al folio de esta conversación. El pago no está confirmado.';
     }
    }
    db.zQueue(outboxId,accountId,conv,response,Math.min(now+1800000,sent+86300000));
    return {queued:true};
   }
   const response=instagramConversation({db,key,prior,text,menu,now,sent,event,outboxId,onOrderConfirmed,pickupAddress,senderProfile:m.sender,transfer,reply:{outboxId,accountId,conversationId:conv,sent}});
   db.zQueue(outboxId,accountId,conv,response,Math.min(now+1800000,sent+86300000));
   return {queued:true};
  }
  const unavailable=(id,qty)=>{
   const p=menu.find(p=>p.id===id);return !p||p.paused||Number.isSafeInteger(p.available)&&p.available<qty;
  };
  let response;
  if(parsed.action==='menu'){
   const rows=menu.map(product=>{
    const {displayTitle,displayPrice}=menuDisplay(product);
    return '• '+displayTitle+' · '+displayPrice+(unavailable(product.id,1)?' (agotado)':'');
   });
   response=rows.length?'Menú Garden Waffle\n'+rows.join('\n')+'\nRecoger sin cargo de envío · Domicilio +'+mx(DELIVERY_MINOR)+' MXN.\n'+instruction:
    'Por ahora no hay waffles en el menú.';
  } else if(!acceptOrders){
   response=menuOnly;
  } else if(!db.ordersOpen()&&!(parsed.action==='confirm'&&prior?.folio&&prior.token===parsed.token)){
   response='Los pedidos están pausados por ahora. No se registró ni se cobró nada.';
  } else if(parsed.action==='draft'){
   const {product,qty,mode,name,address}=parsed;
   if(!product||!Number.isInteger(qty)||qty<1||qty>10||!mode||!name||(mode==='delivery'&&!address)||!hasCashAgreement(text))response=instruction;
   else if(unavailable(product.id,qty))response='Por ahora no hay suficientes porciones de ese producto. Escribe MENU para consultar las opciones.';
   else{
    const q=quote([{id:product.id,quantity:qty}],mode,{products:menu}),token=randomUUID().slice(0,8);
    db.zSaveDraft(key,token,sent,now+1800000,{mode,details:{...q,name,address:mode==='delivery'?address:'',cash:null,change:null}});
    response=qty+' × '+product.name+' · '+(mode==='delivery'?'Entrega '+mx(q.delivery):'Recoger')+' · Total '+mx(q.total)+'. Si está bien, responde CONFIRMO '+token+'. Pago en efectivo al recibir; no habrá cargo en línea. Prueba de Garden Waffle.';
   }
  }else if(!prior||prior.token!==parsed.token||prior.expires<now){
   response='No tengo una cotización activa para ese código. '+instruction;
  }else if(prior.folio){
   response='Ese pedido ya se registró. Folio '+prior.folio.slice(0,8).toUpperCase()+'. No se generó un segundo pedido.';
  }else if(prior.data.details.lines.some(l=>unavailable(l.id,l.quantity))){
   response='El producto se agotó antes de confirmar. No se registró el pedido ni se hizo ningún cobro.';
  }else if(prior.data.details.lines.some(l=>menu.find(p=>p.id===l.id)?.cents!==l.unit)){
   response='El precio cambió. Envía PEDIDO de nuevo para recibir un total actualizado. No se registró ni cobró el pedido.';
  }else{
   const req=randomUUID(),folio=randomUUID(),q=prior.data.details,ord=db.put({request_id:req,folio,fingerprint:event,source:platform,payment:'cash',created:new Date(now).toISOString(),fulfillment:prior.data.mode,total_minor:q.total,details:q});
   db.inventory.capture(ord.request_id,ord.details.lines);
   db.inventory.settle(ord);
   onOrderConfirmed(ord.request_id);
   db.zConfirm(key,ord.folio,sent);
   response='Pedido de prueba confirmado. Folio '+ord.folio.slice(0,8).toUpperCase()+'. Total '+mx(q.total)+'. Efectivo por cobrar al recibir; no se hizo un cargo en línea.';
  }
  db.zQueue(outboxId,accountId,conv,response,Math.min(now+1800000,sent+86300000));
  return {queued:true};
 });
}
// Keep transport errors and provider response bodies out of logs and storage.
export async function deliverZernioReply({row,apiKey,accountId,fetcher=fetch}){
 if(typeof apiKey!=='string'||!apiKey.trim()||!pilotId(accountId)||row?.account!==accountId||!pilotId(row.conversation))return 'failed';
 try{
  const response=await fetcher('https://zernio.com/api/v1/inbox/conversations/'+encodeURIComponent(row.conversation)+'/messages',{
   method:'POST',headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
   body:JSON.stringify({accountId,message:row.reply}),redirect:'error',signal:AbortSignal.timeout(6000)
  });
  // Ignore the response body; it can contain the reply or private conversation data.
  try{await response.body?.cancel();}catch{}
  return response.ok?'sent':'failed';
 }catch{
  // Unknown acknowledgement: do not retry a potentially sent reply automatically.
  return 'unknown';
 }
}
export function startZernioOutbox({db,apiKey,accountId,eventPrefix=null,fetcher=fetch}){
 if(typeof apiKey!=='string'||!apiKey.trim()||!pilotId(accountId))return ()=>{};
 let busy=false;
 const tick=setInterval(async()=>{
  if(busy)return;
  busy=true;let row;
  try{
   row=db.zTake(Date.now(),accountId,eventPrefix);if(!row)return;
   db.zMark(row.event,await deliverZernioReply({row,apiKey,accountId,fetcher}));
  }catch{
   if(row)try{db.zMark(row.event,'unknown');}catch{}
  }finally{busy=false;}
 },1100);
 tick.unref();return ()=>clearInterval(tick);
}
