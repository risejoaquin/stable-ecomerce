import {resolveTransferReceipt} from './transfer-media.mjs';
import {sonoraCashDay} from './cash-report.mjs';
import {createServer} from 'node:http';
import {randomUUID,timingSafeEqual,createHash,createHmac} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {quote,DELIVERY_MINOR,validRequestId,operationalStatus,fulfillmentTargets,nextFulfillment,menuDisplay,confirmedTransfer,quotedUnitPrices,quotedProducts} from './domain.mjs';
import {openStore} from './store.mjs';
import {makeStripeRefunds} from './refunds.mjs';
import {makeOperatorAuth} from './operators-auth.mjs';
import {validZernio,processZernio,startZernioOutbox,isZernioPilotReady,validZernioEnvelope,instagramReplyPrefix} from './instagram.mjs';
const urls={'/informacion':['informacion.html','text/html; charset=utf-8'],'/favicon.ico':['brand/favicon.ico','image/x-icon'],'/brand/favicon.svg':['brand/favicon.svg','image/svg+xml'],'/brand/apple-touch-icon.png':['brand/apple-touch-icon.png','image/png'],'/caja':['index.html','text/html; charset=utf-8'],'/':['index.html','text/html; charset=utf-8'],'/app.mjs':['app.mjs','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8'],'/brand/garden-waffles.png':['brand/garden-waffles.png','image/png']};
const menuPhotos={
 fresa:['fresa-y-crema','Waffle con fresas y crema'],
 pollo_picante:['chicken-spicy-honey','Waffle con pollo crujiente y miel picante'],
 pollo_bbq:['pollo-bbq','Waffle con pollo y salsa BBQ'],
 jamon_queso:['jamon-y-queso','Waffle con jamón y queso'],
 platano_chocolate:['platano-chocolate','Waffle con plátano y chocolate'],
 azucar_canela:['azucar-canela','Waffle con azúcar y canela'],
 chocolate_recoger:['chocolate-recoger','Porción de chocolate en un recipiente pequeño']
};
// Expose only bundled files. Cards without a photo use a local illustration.
const availablePhotos=new Map(Object.entries(menuPhotos).flatMap(([id,[file,alt]])=>{
 const asset='brand/'+file+'.webp',url='/'+asset;
 if(!existsSync(new URL('./public/'+asset,import.meta.url)))return [];
 urls[url]=[asset,'image/webp'];
 return [[id,{url,alt}]];
}));
const storefrontProduct=({revision,hidden,...p})=>{
 const photo=availablePhotos.get(p.id);
 return {...p,...menuDisplay(p),...(photo?{photo}:{})};
};
const clean=(x,max)=>typeof x==='string'?x.trim().replace(/\s+/g,' ').slice(0,max):'';
const err=(status,message,extra={})=>Object.assign(new Error(message),{status,...extra});
const digest=x=>createHash('sha256').update(x).digest();
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&timingSafeEqual(digest(a),digest(b));
const stripeSessionId=(id,mode)=>typeof id==='string'&&/^[a-zA-Z0-9_]+$/.test(id)&&id.startsWith('cs_'+mode+'_')&&id.length>mode.length+4;
const stripeOrder=o=>o?.source==='web'&&o?.payment!=='cash';
const isPrivateOrder=o=>stripeOrder(o)&&o.stripe_private===1;
const privateHold=()=>err(409,'La prueba privada no prepara pedidos ni imprime comandas.',{code:'private_trial_no_fulfillment'});
function canonicalTrialOrigin(value){
 try{const u=new URL(value);return u.protocol==='https:'&&u.origin===value&&!u.username&&!u.password?u.origin:'';}
 catch{return '';}
}
const checkoutStatus=o=>o.payment==='cash'?(o.cash_received?'cash_received':'cash_due'):o.payment==='paid'?'paid':o.checkout_state||'open';
const remoteCash=o=>['web','whatsapp','instagram'].includes(o.source)&&o.payment==='cash';
const publicOrder=o=>({folio:o.folio,payment:o.payment,total:o.total_minor,source:o.source,...(stripeOrder(o)?{stripeMode:o.stripe_mode??'test',...(isPrivateOrder(o)?{privateStripeTrial:true}:{})}:{}),created:o.created,fulfillment:o.fulfillment,fulfillmentStatus:isPrivateOrder(o)?'awaiting_payment':operationalStatus(o),...(o.source==='web'||remoteCash(o)?{checkoutStatus:checkoutStatus(o)}:{})});
const PLATANO_PROMO='platano-chocolate-una-compra',PROMO_PRODUCT='platano_chocolate',PROMO_TOPPING='chocolate_recoger';
const promoExpiry=o=>Math.floor(Date.parse(o.created)/1000)+35*60;
const CHECKOUT_RETRY_WINDOW_MS=23*3600*1000;
async function jsonBody(req,max=32*1024){
 const chunks=[];let len=0;
 for await(const chunk of req){len+=chunk.length;if(len>max)throw err(413,'Solicitud demasiado grande.');chunks.push(chunk);}
 const raw=Buffer.concat(chunks);
 try{return {body:JSON.parse(raw.toString('utf8')),raw};}catch{throw err(400,'JSON inválido.');}
}
export function validStripeSignature(raw,header,secret,now=Date.now()){
 if(!secret||typeof header!=='string')return false;
 const fields=header.split(',').map(v=>v.trim().split('='));
 const time=fields.find(([k])=>k==='t')?.[1];
 if(!/^\d{1,12}$/.test(time??'')||Math.abs(Math.floor(now/1000)-Number(time))>300)return false;
 const mac=createHmac('sha256',secret).update(time+'.').update(raw).digest('hex');
 return fields.some(([k,v])=>k==='v1'&&same(mac,v));
}
function googlePickupEmbed(value){
 if(typeof value!=='string'||value.length>2048)return '';
 try{
  const u=new URL(value.trim());
  return u.origin==='https://www.google.com'&&u.pathname==='/maps/embed'&&!u.username&&!u.password&&!u.hash&&u.searchParams.has('pb')&&[...u.searchParams.keys()].every(k=>k==='pb')?u.href:'';
 }catch{return '';}
}
export function makeServer({db,operatorKey='',stripeKey='',webhookSecret='',site='',pickupAddress='',pickupMapEmbed='',fetcher=fetch,zernio={},zernioWhatsApp={},instagramOrderQA=false,instagramPrintQA=false,cashNow=Date.now,printToken='',printNow=Date.now,webCash=false,instagramTransferQA=false,transferNow=Date.now,privateStripeTrial=false,trialOrigin='',trialMaxCents=0,liveStripeKey='',liveWebhookSecret='',liveStripe=false,liveAccountId='',platanoPromoCents=0}){
  const publicLive=liveStripe===true&&!privateStripeTrial,liveMode=publicLive||privateStripeTrial;
 const stripeMode=liveMode?'live':'test';
 if(liveMode){stripeKey=liveStripeKey;webhookSecret=liveWebhookSecret;}
 if(privateStripeTrial){
  webCash=false;printToken='';
  zernio={};zernioWhatsApp={};
 }
 const liveConfig=canonicalTrialOrigin(site)!==''&&site===trialOrigin&&Number.isSafeInteger(trialMaxCents)&&trialMaxCents>=1000&&trialMaxCents<=100000&&
  typeof operatorKey==='string'&&operatorKey.length>=24&&operatorKey.length<=300&&operatorKey===operatorKey.trim();
 const mapEmbed=pickupAddress.trim()?googlePickupEmbed(pickupMapEmbed):'';
 const accountValid=/^acct_[a-zA-Z0-9_]+$/.test(liveAccountId);
 const canStripe=(liveMode?(!privateStripeTrial||liveConfig)&&(!publicLive||accountValid)&&
  /^(?:sk|rk)_live_[a-zA-Z0-9_]+$/.test(stripeKey)&&/^whsec_[a-zA-Z0-9_]+$/.test(webhookSecret)&&!!canonicalTrialOrigin(site):
  /^(?:sk|rk)_test_/.test(stripeKey)&&/^whsec_/.test(webhookSecret)&&/^https:\/\/[^/]+$/.test(site));
 let accountVerifiedUntil=0,accountVerification=null;
 async function confirmLiveAccount(){
  if(!publicLive)return;
  if(!canStripe)throw err(503,'El pago en línea no está disponible.');
  if(accountVerifiedUntil>Date.now())return;
  if(!accountVerification){
   accountVerification=(async()=>{
    const res=await fetcher('https://api.stripe.com/v1/account',{headers:{Authorization:'Bearer '+stripeKey},signal:AbortSignal.timeout(6000)});
    if(!res.ok)throw Error('Account unavailable');
    const account=await res.json();
    if(account?.object!=='account'||account.id!==liveAccountId||account.charges_enabled!==true)throw Error('Account unavailable');
    accountVerifiedUntil=Date.now()+60_000;
   })();
  }
  const pending=accountVerification;
  try{await pending;}catch{throw err(503,'El pago en línea no está disponible.');}
  finally{if(accountVerification===pending)accountVerification=null;}
 }
 const promoEnabled=publicLive&&canStripe&&Number.isSafeInteger(platanoPromoCents)&&platanoPromoCents>=1200&&platanoPromoCents<=100000;
 function promoItems(menu){
  const p=menu.find(x=>x.id===PROMO_PRODUCT);
  if(!p||p.hidden||p.paused||p.available===0)return null;
  try{
   const q=quote([{id:PROMO_PRODUCT,quantity:1,toppings:[PROMO_TOPPING]}],'pickup',{products:menu});
   return db.inventory.canCapture(q.lines)?q:null;
  }catch{return null;}
 }
 function publicPromo(menu,stripeAllowed){
  if(!promoEnabled||!stripeAllowed)return {};
  const prior=db.promoOrder(PLATANO_PROMO);
  if(prior?.payment==='paid')return {};
  const q=promoItems(menu);
  if(!q&&!prior)return {};
  return {publicPromo:{code:PLATANO_PROMO,cents:prior?.total_minor??platanoPromoCents,
   state:prior?'reserved':db.ordersOpen()?'available':'paused'}};
 }
 const orderModeMatches=o=>!stripeOrder(o)||(o.stripe_mode??'test')===stripeMode&&isPrivateOrder(o)===privateStripeTrial;
 const operationalHold=o=>privateStripeTrial||isPrivateOrder(o)||!orderModeMatches(o);
 const assertOperationalOrder=o=>{
  if(privateStripeTrial||isPrivateOrder(o))throw privateHold();
  if(!orderModeMatches(o))throw err(409,'Este pedido pertenece a otro entorno de Stripe.',{code:'stripe_order_mode_hold'});
 };
 const igReady=isZernioPilotReady(zernio);
 const igOrderReady=igReady&&instagramOrderQA===true;
 const igPrintReady=igOrderReady&&instagramPrintQA===true;
 const igTransferReady=igOrderReady&&instagramTransferQA===true;
 const waReady=isZernioPilotReady(zernioWhatsApp,'whatsapp')&&zernioWhatsApp.accountId!==zernio.accountId;
 const auth=makeOperatorAuth({operatorKey,site});
 const attempts=new Map();
 const printOn=/^[a-f\d]{64}$/i.test(printToken);
 let printSeen=null,localPrinterState='offline';
 const notePrintHeartbeat=state=>{localPrinterState=state;printSeen=printNow();};
 const printHealth=()=>!printOn?'disabled':printSeen!==null&&printNow()-printSeen<20000?localPrinterState:'offline';
 const checkOps=req=>auth.check(req);
 const refunds=makeStripeRefunds({db,stripeKey,fetcher,stripeMode,privateStripeTrial});
 const stockStatus=o=>{const status=db.inventory.state(o.request_id);return status==='open'?'untracked':status;};
 const printable=id=>{
  const o=db.get(id);
  if(!o||operationalHold(o)||stockStatus(o)==='hold'||o.source==='instagram'&&!igOrderReady)return false;
  return o.source==='pos'&&o.payment==='cash'||(o.source==='web'&&o.payment==='paid'||remoteCash(o)||confirmedTransfer(o))&&operationalStatus(o)==='received'
   &&!['full','pending'].includes(refunds.summary(o).refundStatus);
 };
 const printIfReady=id=>{if(printOn&&printable(id))db.print.enqueue(id,printNow());};
 const staffOrder=o=>{
  const transferReview=db.transfer.summary(o.request_id);
  return {...publicOrder(o),inventoryStatus:stockStatus(o),fulfillmentUpdatedAt:o.fulfillment_changed??null,
   printStatus:db.print.state(o.request_id,printNow()),details:o.details,...refunds.summary(o),
   ...(transferReview?{transferReview}:{}),...(stripeOrder(o)&&!orderModeMatches(o)?{otherStripeEnvironment:true}:{})};
 };
 const transferForMessage=body=>{
  const m=body?.message,conv=m?.conversationId,sender=m?.sender?.id;
  const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,180}$/.test(x);
  if(!igTransferReady||body?.test===true||body?.metadata?.standby||body?.event!=='message.received'||
     m?.platform!=='instagram'||m?.direction!=='incoming'||m.storyReply||m.isStoryMention||
     !id(conv)||!id(sender)||body?.account?.accountId!==zernio.accountId||
     (zernio.profileId&&body?.account?.profileId!==zernio.profileId)||
     (zernio.allowedSender&&zernio.allowedSender!==sender)||(zernio.allowedConversation&&zernio.allowedConversation!==conv))return null;
  const sent=Date.parse(m.sentAt),current=transferNow();
  if(!Number.isFinite(sent)||sent<current-24*3600*1000||sent>current+60*1000)return null;
  const expectedScope=createHash('sha256').update(JSON.stringify(['instagram-order-qa-v1',zernio.profileId,zernio.accountId,conv,sender])).digest('hex');
  const verify=scope=>{if(scope!==expectedScope)throw err(403,'Chat distinto a la solicitud de transferencia.');};
  const replyPrefix=instagramReplyPrefix(zernio);
  return {
   register({scope,requestId,mode,details}){verify(scope);return db.transfer.register({scope,requestId,mode,details,now:transferNow(),account:zernio.accountId,conversation:conv,replyPrefix});},
   pending(scope){verify(scope);return db.transfer.pending(scope);},
   hasPending(){return Boolean(db.transfer.pending(expectedScope)?.folio);},
   attach({scope,folio,receiptBytes,contentType}){verify(scope);return db.transfer.attach({scope,folio,receiptBytes,contentType,now:transferNow()});},
  };
 };
 function orderView(o){
  const result=publicOrder(o);
  if(o.source==='web'&&o.payment==='paid'){
   const {refundStatus,refundedCents}=refunds.summary(o);
   return {...result,refundStatus,refundedCents};
  }
  return result;
 }
 function checkCheckoutState(o){
  const state=checkoutStatus(o),detail={code:'checkout_'+state,folio:o.folio};
  if(state==='expired')throw err(409,'La sesión expiró. Puedes volver a iniciar el pago con tu carrito.',detail);
  if(state==='failed')throw err(409,'Stripe no completó el pago. Puedes volver a iniciar el pago con tu carrito.',detail);
  if(state==='paid')throw err(409,'Este pedido ya está pagado.',detail);
  if(state==='processing')throw err(409,'Stripe está procesando este pago. No inicies otro intento para este pedido.',detail);
 }
 function sessionMatches(o,s){
  return orderModeMatches(o)&&stripeSessionId(s?.id,stripeMode)&&(!liveMode||s.metadata?.gw_stripe_mode==='live')&&s.currency==='mxn'&&s.amount_total===o.total_minor&&s.metadata?.request_id===o.request_id;
 }
 function recordCheckout(o,s,state){
  if(state==='paid'){
   db.zTransaction(()=>{
     if(o.details.promotion===PLATANO_PROMO&&db.promoOrder(PLATANO_PROMO)?.request_id!==o.request_id)return;
     const paidNow=db.pay(o.request_id,s.id,s.amount_total);
     refunds.notePaid(o,s.payment_intent);
     if(paidNow&&!isPrivateOrder(o)){db.inventory.settle(db.get(o.request_id));printIfReady(o.request_id);}});
  }else if(o.payment!=='paid')db.zTransaction(()=>{
   const current=db.get(o.request_id);
   if(current.payment==='paid')return;
   db.checkoutStage(o.request_id,state);
   if(current.details.promotion===PLATANO_PROMO&&['expired','failed'].includes(checkoutStatus(db.get(o.request_id))))
    db.releasePromo(PLATANO_PROMO,o.request_id);
  });
 }
 async function stripeCheckoutRequest(path,init={}){
  let body;
  try{
   const res=await fetcher('https://api.stripe.com/v1/checkout/sessions'+path,{...init,headers:{Authorization:'Bearer '+stripeKey,...init.headers},signal:AbortSignal.timeout(10000)});
   if(!res.ok)throw Error('Stripe no disponible');
   body=await res.json();
  }catch{throw err(502,'Stripe no respondió. Reintenta el mismo pedido.',{code:'checkout_retry'});}
  return body;
 }
 function checkoutUrl(o,s){
  if(s?.livemode!==(stripeMode==='live')||!sessionMatches(o,s)||(o.stripe_session&&o.stripe_session!==s.id))throw err(502,'No se pudo verificar la sesión de pago.');
  if(!o.stripe_session&&db.checkout(o.request_id,s.id).stripe_session!==s.id)throw err(409,'Referencia de pago diferente.');
  if(s.payment_status==='paid')recordCheckout(o,s,'paid');
  else if(s.status==='expired'&&s.payment_status==='unpaid')recordCheckout(o,s,'expired');
  else if(s.status==='complete'&&s.payment_status==='unpaid')recordCheckout(o,s,'processing');
  checkCheckoutState(db.get(o.request_id));
  let url;
  try{url=new URL(s.url);}catch{throw err(502,'La sesión de pago no está disponible.');}
  if(s.status!=='open'||s.payment_status!=='unpaid'||url.origin!=='https://checkout.stripe.com'||url.username||url.password)throw err(502,'La sesión de pago no es válida.');
  return url.href;
 }
 async function checkout(o){
  if(!orderModeMatches(o))throw err(409,'Este intento es de otro entorno. No se creó un cobro.',{code:'checkout_mode_changed'});
  checkCheckoutState(o);
  // Reuse the known session by querying Stripe, not by replaying a create request.
  if(o.stripe_session){
   if(!stripeSessionId(o.stripe_session,stripeMode))throw err(502,'La sesión de pago no es válida.');
   const s=await stripeCheckoutRequest('/'+encodeURIComponent(o.stripe_session));
   return checkoutUrl(o,s);
  }
  // Stripe may discard an idempotency key after 24 hours. An old unknown attempt must not recreate a session.
  if(Date.now()-Date.parse(o.created)>=CHECKOUT_RETRY_WINDOW_MS)throw err(409,'El intento anterior requiere revisión. No se abrirá otro pago automáticamente.',{code:'checkout_retry_window_closed',folio:o.folio});
  const data=new URLSearchParams({mode:'payment',success_url:site+'/?pedido='+o.folio,cancel_url:site+'/?cancelado=1','metadata[request_id]':o.request_id});
  if(o.details.promotion===PLATANO_PROMO){
   data.set('expires_at',String(promoExpiry(o)));
   data.set('cancel_url',site+'/?promo_cancelada=1#promocion');
   data.set('adaptive_pricing[enabled]','false');
  }
  // Private trial is card-only; no other payment methods are opened by this opt-in.
  if(liveMode){data.set('payment_method_types[0]','card');data.set('metadata[gw_stripe_mode]','live');}
  const items=[...o.details.lines,...(o.details.delivery?[{name:'Entrega a domicilio',unit:o.details.delivery,quantity:1}]:[])];
  items.forEach((v,i)=>{const k='line_items['+i+']';data.set(k+'[price_data][currency]','mxn');data.set(k+'[price_data][product_data][name]',v.toppings?.length?(v.name+' + '+v.toppings.map(t=>t.name).join(' + ')).slice(0,250):v.name);data.set(k+'[price_data][unit_amount]',v.unit);data.set(k+'[quantity]',v.quantity);});
  const s=await stripeCheckoutRequest('',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':o.request_id},body:data});
  return checkoutUrl(o,s);
 }
 let promoReconcile=null,promoCheckedAt=0;
 async function refreshPromoReservation(){
  const o=db.promoOrder(PLATANO_PROMO);
  if(!o||o.payment==='paid'||!o.stripe_session||!stripeSessionId(o.stripe_session,stripeMode)||
     Date.now()<promoExpiry(o)*1000)return;
  if(!promoReconcile&&Date.now()-promoCheckedAt<10000)return;
  if(!promoReconcile){promoCheckedAt=Date.now();promoReconcile=(async()=>{
   try{
    const session=await stripeCheckoutRequest('/'+encodeURIComponent(o.stripe_session));
    if(session.livemode===true&&session.id===o.stripe_session&&sessionMatches(o,session)){
     if(session.payment_status==='paid')recordCheckout(o,session,'paid');
     else if(session.status==='expired'&&session.payment_status==='unpaid')recordCheckout(o,session,'expired');
    }
   }catch{} // Don't release a slot until the processor has confirmed it.
   finally{promoReconcile=null;}
  })();}
  await promoReconcile;
 }
 const app=createServer({requestTimeout:18000,headersTimeout:8000},async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()');if(site.startsWith('https://'))res.setHeader('Strict-Transport-Security','max-age=31536000');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; frame-src https://www.google.com/maps/embed; form-action 'self'");
  const respond=(n,v)=>{res.writeHead(n,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(v));};
  try{
   const p=new URL(req.url,'http://localhost').pathname,m=req.method;
   if(p.startsWith('/api/operators/')&&await auth.route({req,res,p,m,respond,jsonBody}))return;
   if(m==='POST'&&['/api/print/claim','/api/print/finish','/api/print/heartbeat'].includes(p)){
    if(!printOn)throw err(503,'Impresión automática no habilitada.');
    if(!same(req.headers.authorization,'Bearer '+printToken))throw err(401,'Acceso de impresora no autorizado.');
    if(p.endsWith('/claim')){
     const now=printNow(),job=db.zTransaction(()=>db.print.claim(now,printable,{allowInstagram:igPrintReady}));
     notePrintHeartbeat('connected');return respond(200,{job});
    }
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,512);
    if(p==='/api/print/heartbeat'){
     if(body?.status!=='queue_unavailable')throw err(400,'Estado de la comandera inválido.');
     notePrintHeartbeat('queue_unavailable');return respond(200,{ok:true});
    }
    if(typeof body?.folio!=='string'||typeof body?.lease!=='string'||!['spooled','review'].includes(body?.result))throw err(400,'Confirmación inválida.');
    if(!db.zTransaction(()=>db.print.finish(body.folio,body.lease,body.result,printNow())))throw err(409,'Este envío ya no está activo.');
    return respond(200,{ok:true});
   }
   if(m==='GET'&&p==='/api/operators/printing/instalar-reconexion'){
    checkOps(req);
    const installer=await readFile(new URL('./scripts/instalar-reconexion.ps1',import.meta.url));
    res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','Content-Disposition':'attachment; filename="instalar-reconexion.ps1"'});
    return res.end(installer);
   }
   if(m==='GET'&&p==='/api/operators/printing'){
    checkOps(req);
    const params=new URL(req.url,'http://localhost').searchParams,folio=params.get('folio');
    if(folio!==null&&!/^[a-f\d-]{36}$/i.test(folio))throw err(400,'Folio inválido.');
    const order=folio&&db.folio(folio);
    const now=printNow();
    return respond(200,{connection:printHealth(),state:order?db.print.state(order.request_id,now):null,
     ...(params.get('monitor')==='1'?db.print.monitor(now,{allowInstagram:igPrintReady,stripeMode}):{})});
   }
   const manualPrint=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/print-manual$/i);
   if(m==='POST'&&manualPrint){
    checkOps(req);
    const o=db.folio(manualPrint[1]);
    if(!o)throw err(404,'Pedido no localizado.');
    const reservation=db.zTransaction(()=>{
     const current=db.get(o.request_id);
     assertOperationalOrder(current);
     if(operationalStatus(current)==='awaiting_payment')throw err(409,'El pedido aún no tiene pago confirmado.',{code:'print_unpaid'});
     if(current.source==='instagram'&&!igPrintReady)throw err(409,'La impresión de prueba de Instagram no está habilitada.',{code:'instagram_print_qa_disabled'});
     if(stockStatus(current)==='hold')throw err(409,'El pedido está retenido por falta de ingredientes.',{code:'inventory_hold'});
     if(current.source==='web'&&['full','pending'].includes(refunds.summary(current).refundStatus))throw err(409,'El pedido está retenido por un reembolso.',{code:'fulfillment_refund_hold'});
     return db.print.reserveManual(current.request_id,printNow());
    });
    if(reservation.blocked)throw err(409,'El conector ya tomó esta comanda. Revisa el estado antes de imprimir una copia.');
    return respond(200,{ok:true,printStatus:reservation.state});
   }
   if(m==='GET'&&p==='/healthz')return respond(db.ok()?200:503,{ok:db.ok()});
   if(m==='GET'&&p==='/api/catalog'){
    let stripeAllowed=canStripe;
    if(privateStripeTrial)try{checkOps(req);}catch{stripeAllowed=false;}
    const menu=db.catalog();
    if(promoEnabled)void refreshPromoReservation();
    return respond(200,{...publicPromo(menu,stripeAllowed),...(liveMode?{stripeMode:'live',...(privateStripeTrial?{privateStripeTrial:true}:{})}:{}),catalog:menu.filter(p=>!p.hidden).map(storefrontProduct),stripe:stripeAllowed,...(webCash?{webCash:true}:{}),deliveryFee:DELIVERY_MINOR,ordersOpen:db.ordersOpen(),demo:!liveMode,pickupAddress:clean(pickupAddress,170),...(mapEmbed?{pickupMapEmbed:mapEmbed}:{})});
   }
   if(m==='GET'&&p==='/api/operators/menu'){checkOps(req);return respond(200,{catalog:db.catalog()});}
   const menuRoute=p.match(/^\/api\/operators\/menu\/([a-z0-9_-]{1,40})$/);
   if(m==='POST'&&menuRoute){
    checkOps(req);
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,4096);
    if(!Number.isSafeInteger(body?.cents)||body.cents<1||body.cents>1000000||typeof body?.paused!=='boolean'||!Number.isSafeInteger(body?.revision)||body.revision<0)throw err(400,'Indica un precio entre $0.01 y $10,000 MXN y el estado del producto.');
    const create=body.create===true;
    let details;
    if(create||Object.hasOwn(body,'details')){
     const {title,description,tag,kind,hidden}=body.details??{};
     if(typeof title!=='string'||!title.trim()||title.trim().length>70||typeof description!=='string'||description.trim().length>240||typeof tag!=='string'||tag.trim().length>30||!['waffle','topping'].includes(kind)||typeof hidden!=='boolean'||create&&(body.revision!==0||!/^item_[a-f0-9]{24}$/.test(menuRoute[1])))throw err(400,'Revisa nombre, descripción, categoría y visibilidad.');
     details={title:clean(title,70),description:clean(description,240),tag:clean(tag,30),kind,hidden};
    }
    const result=db.zTransaction(()=>db.saveMenu(menuRoute[1],{...body,create,details}));
    if(result===null)throw err(404,'Producto no localizado.');
    if(result===false)throw err(409,'El menú se editó en otra sesión. Actualízalo antes de guardar.',{code:'menu_conflict'});
    return respond(200,{catalog:result});
   }
   if(m==='GET'&&p==='/api/operators/orders'){checkOps(req);return respond(200,{orders:db.list().map(staffOrder)});}
   if(p==='/api/operators/shop'&&['GET','POST'].includes(m)){
    checkOps(req);
    if(m==='POST'){
      if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
      const {body}=await jsonBody(req,512);
      if(typeof body?.ordersOpen!=='boolean')throw err(400,'Indica si se aceptan pedidos web.');
      db.setOrdersOpen(body.ordersOpen);
    }
    return respond(200,{ordersOpen:db.ordersOpen(),channels:['web',...(igOrderReady?['instagram']:[]),...(waReady?['whatsapp']:[])]});
   }
   if(m==='GET'&&p==='/api/operators/cash-register'){
    checkOps(req);
    const before=new URL(req.url,'http://localhost').searchParams.get('before');
    return respond(200,db.zTransaction(()=>db.cashRegister.dto(cashNow(),before)));
   }
   if(m==='POST'&&['/api/operators/cash-register/open','/api/operators/cash-register/close'].includes(p)){
    checkOps(req);
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,2048);
    if(!body||typeof body!=='object'||Array.isArray(body))throw err(400,'Datos del corte no válidos.');
    const result=db.zTransaction(()=>p.endsWith('/open')?db.cashRegister.open(body,cashNow()):db.cashRegister.close(body,cashNow()));
    return respond(200,result);
   }
   if(m==='GET'&&p==='/api/operators/cash-summary'){
    checkOps(req);
    const {date,timezone,start,end}=sonoraCashDay();
    return respond(200,{date,timezone,...db.cashSalesRange(start,end)});
   }
   if(m==='GET'&&p==='/api/operators/inventory'){checkOps(req);return respond(200,db.inventory.dto());}
   if(m==='GET'&&p==='/api/operators/inventory/alerts'){checkOps(req);return respond(200,{lowStock:db.inventory.lowStock()});}
   const recipeRoute=p.match(/^\/api\/operators\/inventory\/recipes\/([a-z0-9_-]{1,40})$/);
   const stockRetryRoute=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/inventory\/retry$/i);
   if(m==='POST'&&(p==='/api/operators/inventory/ingredients'||p==='/api/operators/inventory/movements'||p==='/api/operators/inventory/minimum'||recipeRoute||stockRetryRoute)){
    checkOps(req);
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,8192);
    const changed=db.zTransaction(()=>{
     if(stockRetryRoute){
      const o=db.folio(stockRetryRoute[1]);
      if(!o)throw err(404,'Pedido no localizado.');
      if(!(o.source==='web'&&o.payment==='paid'||remoteCash(o))||!['hold','deducted'].includes(stockStatus(o)))throw err(409,'El pedido no tiene un descuento de stock pendiente.');
      assertOperationalOrder(o);
      if(['full','pending'].includes(refunds.summary(o).refundStatus))throw err(409,'Este pedido está retenido por un reembolso.');
      db.inventory.settle(o);
      if(stockStatus(o)==='hold')throw err(409,'Faltan ingredientes. Registra la entrada y vuelve a intentar.',{code:'inventory_unavailable'});
      printIfReady(o.request_id);
      return {order:staffOrder(o)};
     }
     if(recipeRoute)db.inventory.setRecipe(recipeRoute[1],body);
     else if(p.endsWith('/minimum'))db.inventory.setMinimum(body);
     else if(p.endsWith('/ingredients'))db.inventory.setupIngredient(body);
     else db.inventory.movement(body);
     return {inventory:db.inventory.dto()};
    });
    return respond(200,changed);
   }
   const transferRoute=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/transfer-(receipt|review)$/i);
   if(transferRoute&&(m==='GET'&&transferRoute[2]==='receipt'||m==='POST'&&transferRoute[2]==='review')){
    checkOps(req);
    const folio=transferRoute[1];
    if(m==='GET'){
     const order=db.folio(folio),image=order&&db.transfer.image(order.request_id);
     if(!image)throw err(404,'Este pedido no tiene imagen de comprobante.');
     const bytes=Buffer.from(image.bytes);
     res.writeHead(200,{'Content-Type':image.mimetype,'Content-Length':bytes.length,'Cache-Control':'private, no-store',
      'Cross-Origin-Resource-Policy':'same-origin','Content-Disposition':'inline'});
     res.end(bytes);return;
    }
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,2048);
    if(!body||typeof body!=='object'||Array.isArray(body))throw err(400,'Revisión inválida.');
    const result=db.zTransaction(()=>{
     const order=db.folio(folio);
     if(!order)throw err(404,'Pedido no localizado.');
     // The current Caja pilot has one shared role, not individual operator logins.
     return db.transfer.review(order,body,{operatorId:'caja-compartida',now:transferNow(),onApproved:id=>{
      if(!igTransferReady)throw err(409,'El piloto de transferencias no está habilitado.',{code:'transfer_qa_disabled'});
      db.print.enqueue(id,printNow());
      if(db.print.state(id,printNow())!=='queued')throw err(409,'No se pudo poner la comanda en cola.',{code:'transfer_print_not_queued'});
     }});
    });
    return respond(200,{order:staffOrder(result)});
   }
   const cashRoute=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/cash-received$/i);
   if(m==='POST'&&cashRoute){
    checkOps(req);
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,1024);
    const order=db.zTransaction(()=>{
     const o=db.folio(cashRoute[1]);
     if(!o)throw err(404,'Pedido no localizado.');
     if(!remoteCash(o))throw err(409,'No es un pedido remoto en efectivo.');
     if(!Number.isSafeInteger(body?.amountCents)||body.amountCents!==o.total_minor)throw err(400,'El monto debe coincidir con el total del pedido.');
     if(o.cash_received)return staffOrder(o);
     if(!['ready_pickup','out_for_delivery'].includes(operationalStatus(o)))throw err(409,'Registra el efectivo al entregar el pedido.');
     return staffOrder(db.acceptCash(o.request_id,new Date().toISOString()));
    });
    return respond(200,{order});
   }
   const fulfillmentRoute=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/fulfillment$/i);
   if(m==='POST'&&fulfillmentRoute){
    checkOps(req);
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const {body}=await jsonBody(req,2048);
    const target=body?.status;
    if(!fulfillmentTargets.includes(target))throw err(400,'Estado operativo inválido.');
    const order=db.zTransaction(()=>{
     const o=db.folio(fulfillmentRoute[1]);
     if(!o)throw err(404,'Pedido no localizado.');
     assertOperationalOrder(o);
     const current=operationalStatus(o);
     if(target===current)return staffOrder(o);
     if(stockStatus(o)==='hold')throw err(409,'Este pedido está retenido por falta de ingredientes.',{code:'inventory_hold'});
     if(current==='awaiting_payment')throw err(409,'El pedido no tiene un pago confirmado.',{code:'fulfillment_unpaid'});
     if(o.source==='web'&&['pending','full'].includes(refunds.summary(o).refundStatus))throw err(409,'El reembolso en proceso o total impide avanzar este pedido.',{code:'fulfillment_refund_hold'});
     if(target==='completed'&&remoteCash(o)&&!o.cash_received)throw err(409,'Registra el efectivo recibido antes de completar.',{code:'cash_not_received'});
     if(target!==nextFulfillment(o))throw err(409,'Ese paso no corresponde al estado o modalidad del pedido.',{code:'fulfillment_invalid_transition'});
     db.fulfillmentStage(o.request_id,target,new Date().toISOString());
     return staffOrder(db.get(o.request_id));
    });
    return respond(200,{order});
   }
   const refundRoute=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/refunds(\/sync)?$/i);
   if(m==='POST'&&refundRoute){
    checkOps(req);
    if(req.headers['sec-fetch-site']==='cross-site')throw err(403,'Solicitud de otro sitio rechazada.');
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    if(!canStripe)throw err(503,'El pago en línea no está disponible.');
    const o=db.folio(refundRoute[1]);if(!o)throw err(404,'Pedido no localizado.');
    const {body}=await jsonBody(req);
    await confirmLiveAccount();
    if(refundRoute[2]){await refunds.sync(o);return respond(200,{order:staffOrder(o)});}
    if(!body||!validRequestId(body.requestId))throw err(400,'Identificador de reembolso inválido.');
    const amount=Object.hasOwn(body,'amountCents')?body.amountCents:null;
    if(Object.hasOwn(body,'amountCents')&&amount===null)throw err(400,'Monto de reembolso inválido.');
    const refund=await refunds.start(o,body.requestId,amount);
    return respond(200,{refund,order:staffOrder(o)});
   }
   if(m==='GET'&&/^\/api\/status\/[a-f\d-]{36}$/i.test(p)){if(privateStripeTrial)checkOps(req);const o=db.folio(p.split('/').at(-1));if(!o)throw err(404,'Pedido no localizado.');if(!privateStripeTrial&&isPrivateOrder(o))checkOps(req);return respond(200,orderView(o));}
   if(m==='POST'&&['/webhooks/zernio','/webhooks/zernio/whatsapp'].includes(p)){
    const whatsapp=p.endsWith('/whatsapp');
    if(!(whatsapp?waReady:igReady))throw err(503,whatsapp?'WhatsApp no configurado.':'Instagram no configurado.');
    const config=whatsapp?zernioWhatsApp:zernio;
    const {body,raw}=await jsonBody(req,128*1024);
    if(!validZernio(raw,req.headers['x-zernio-signature'],config.secret))throw err(401,'Firma Zernio no válida.');
    if(!validZernioEnvelope(body,req.headers))throw err(400,'Encabezados Zernio inválidos.');
    const transfer=whatsapp?null:transferForMessage(body);
    const verifiedReceipt=transfer?.hasPending()&&Array.isArray(body.message?.attachments)&&body.message.attachments.length===1
     ?await resolveTransferReceipt({body,apiKey:config.apiKey,accountId:config.accountId,conversationId:body.message.conversationId,fetcher}):null;
    const result=processZernio({db,body,...config,platform:whatsapp?'whatsapp':'instagram',instagramOrderQA:!whatsapp&&igOrderReady,pickupAddress,onOrderConfirmed:printIfReady,transfer,verifiedReceipt});
    if(!whatsapp&&config.allowedConversation){
     // Record only progress and matching predicates for the pilot, not contact IDs or contents.
     console.info('Instagram pilot',JSON.stringify({queued:!!result.queued,duplicate:!!result.duplicate,ignored:!!result.ignored,
      accountMatch:body?.account?.accountId===config.accountId,conversationMatch:body?.message?.conversationId===config.allowedConversation,
      incoming:body?.message?.direction==='incoming',instagram:body?.message?.platform==='instagram',
      senderPresent:typeof body?.message?.sender?.id==='string'&&Boolean(body.message.sender.id),standby:body?.metadata?.standby===true}));
    }
    return respond(200,{ok:true,...result});
   }
   if(m==='POST'&&p==='/webhooks/stripe'){
    const {body,raw}=await jsonBody(req,128*1024);
    if(!canStripe||!validStripeSignature(raw,req.headers['stripe-signature'],webhookSecret))throw err(400,'Evento Stripe inválido.');
    const s=body?.data?.object;
    if(body?.livemode!==liveMode)return respond(200,{ok:true});
    if(publicLive&&body.account!==undefined&&body.account!==liveAccountId)throw err(400,'Evento Stripe inválido.');
    await confirmLiveAccount();
    if((liveMode?s?.livemode===true:s?.livemode!==true)&&['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired'].includes(body.type)&&stripeSessionId(s?.id,stripeMode)&&validRequestId(s.metadata?.request_id)){
     const o=db.get(s.metadata.request_id);
     if(o?.source==='web'&&sessionMatches(o,s)){
      // Retry an authentic matching event that arrives before we persist the session.
      if(!o.stripe_session&&o.details.promotion===PLATANO_PROMO&&db.promoOrder(PLATANO_PROMO)?.request_id===o.request_id)
       db.checkout(o.request_id,s.id); // Recover an authenticated event if the promo create reply was lost.
      if(!db.get(o.request_id).stripe_session)throw err(503,'Reintentar evento.');
      if(db.get(o.request_id).stripe_session===s.id){
       if(s.payment_status==='paid'&&['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(body.type))recordCheckout(o,s,'paid');
       else if(s.payment_status==='unpaid'){
        const state={'checkout.session.completed':'processing','checkout.session.async_payment_failed':'failed','checkout.session.expired':'expired'}[body.type];
        if(state)recordCheckout(o,s,state);
       }
      }
     }
    }
    if(['refund.created','refund.updated','refund.failed'].includes(body.type))refunds.fromEvent(s,body.created);
    return respond(200,{ok:true});
   }
   if(m==='POST'&&['/api/checkout','/api/operators/sales','/api/checkout/promo'].includes(p)){
    if(req.headers['sec-fetch-site']==='cross-site')throw err(403,'Solicitud de otro sitio rechazada.');
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const now=Date.now(),ip=req.socket.remoteAddress;
    if(attempts.size>1000)for(const [k,v] of attempts)if(v.until<now)attempts.delete(k);
    let a=attempts.get(ip);if(!a||now>a.until){a={until:now+60000,n:0};attempts.set(ip,a);}
    if(++a.n>90)throw err(429,'Intenta de nuevo en un minuto.');
    const pos=p.endsWith('/sales');if(pos||privateStripeTrial)checkOps(req);
    if(pos&&privateStripeTrial)throw privateHold();
    const {body}=await jsonBody(req);
    if(p==='/api/checkout/promo'){
     if(!promoEnabled)throw err(404,'Promoción no disponible.');
     const name=clean(body?.name,80);
     if(!name||!validRequestId(body?.requestId)||body.code!==PLATANO_PROMO||body.expectedStripeMode!=='live'||
        Object.keys(body).some(k=>!['name','requestId','code','expectedCents','expectedStripeMode'].includes(k)))
      throw err(400,'La promoción solo admite un waffle con chocolate para recoger y pago con tarjeta.');
     if(body.expectedCents!==platanoPromoCents)throw err(409,'El precio de la promoción cambió. Actualiza el menú.',{code:'promo_price_changed'});
     await confirmLiveAccount();
     if(db.promoOrder(PLATANO_PROMO)?.request_id!==body.requestId)await refreshPromoReservation();
     const o=db.zTransaction(()=>{
      const fingerprint=digest(JSON.stringify([PLATANO_PROMO,name])).toString('hex');
      const previous=db.get(body.requestId);
      if(previous){
       if(previous.fingerprint!==fingerprint||previous.details.promotion!==PLATANO_PROMO)
        throw err(409,'Este identificador ya pertenece a otro intento.');
       checkCheckoutState(previous);
       if(db.promoOrder(PLATANO_PROMO)?.request_id!==previous.request_id)
        throw err(409,'La promoción ya no pertenece a este intento.',{code:'promo_unavailable'});
       return previous;
      }
      const holder=db.promoOrder(PLATANO_PROMO);
      if(holder)throw err(409,holder.payment==='paid'?'La promoción ya se usó.':'La promoción está reservada mientras se confirma otro pago.',{code:holder.payment==='paid'?'promo_used':'promo_reserved'});
      if(!db.ordersOpen())throw err(409,'La cocina pausó los nuevos pedidos web.',{code:'store_closed'});
      const q=promoItems(db.catalog());
      if(!q)throw err(409,'Por ahora no hay existencias para la promoción.',{code:'promo_unavailable'});
      const lines=q.lines.map(line=>({...line,unit:platanoPromoCents}));
      const order=db.put({request_id:body.requestId,folio:randomUUID(),fingerprint,source:'web',payment:'unpaid',
       created:new Date().toISOString(),fulfillment:'pickup',total_minor:platanoPromoCents,stripe_mode:'live',
       details:{lines,subtotal:platanoPromoCents,delivery:0,total:platanoPromoCents,name,address:'',cash:null,change:null,promotion:PLATANO_PROMO}});
      if(!db.reservePromo(PLATANO_PROMO,order.request_id))throw err(409,'La promoción acaba de reservarse.',{code:'promo_reserved'});
      db.inventory.capture(order.request_id,lines);
      return order;
     });
     return respond(200,{...publicOrder(o),url:await checkout(o)});
    }
    if(!pos&&body?.paymentMethod!==undefined&&!['stripe','cash'].includes(body.paymentMethod))throw err(400,'Método de pago inválido.');
    const cashWeb=!pos&&body?.paymentMethod==='cash';
    if(!pos&&!cashWeb&&(liveMode&&body?.expectedStripeMode!=='live'||!liveMode&&body?.expectedStripeMode==='live'))
     throw err(409,'Cambió el entorno de cobro. Recarga antes de continuar.',{code:'checkout_mode_changed'});
    if(!pos&&!cashWeb&&!canStripe)throw err(503,'El pago en línea no está disponible.');
    if(cashWeb&&!webCash)throw err(409,'Por ahora no se aceptan pedidos web en efectivo.',{code:'cash_disabled'});
    if(!body||!validRequestId(body.requestId))throw err(400,'Identificador de pedido inválido.');
    const mode=pos?'pickup':body.mode;
    const name=pos?'Mostrador':clean(body.name,80),address=mode==='delivery'?clean(body.address,170):'';
    if(!name||(mode==='delivery'&&!address))throw err(400,'Completa los datos del pedido.');
    const cash=pos?body.cash:null;
    const source=pos?'pos':'web';
    if(!pos&&!cashWeb)await confirmLiveAccount();
    const o=db.zTransaction(()=>{
     const existing=db.get(body.requestId),menu=db.catalog();
     // Retries reproduce the original quote; only new purchases consult today's menu.
     const prices=existing?quotedProducts(existing.details.lines):menu;
     let q;try{q=quote(body.items,mode,{products:prices});}catch(e){throw err(e.status??400,e.message,{code:e.code});}
     if(!existing&&(liveMode||Object.hasOwn(body,'expectedUnits'))){
      const expected=body.expectedUnits,pricedSkus=quotedUnitPrices(q.lines);
      if(!expected||typeof expected!=='object'||Array.isArray(expected)||Object.keys(expected).length!==pricedSkus.size||[...pricedSkus.keys()].some(id=>!Object.hasOwn(expected,id)||!Number.isSafeInteger(expected[id])))throw err(400,'Confirma los precios del pedido.');
      if([...pricedSkus].some(([id,unit])=>expected[id]!==unit))throw err(409,'El precio del menú cambió. Revisa el nuevo total antes de confirmar.',{code:'menu_price_changed'});
     }
     if(privateStripeTrial&&q.total>trialMaxCents)throw err(409,'El total supera el límite de esta prueba privada.',{code:'private_trial_amount_limit'});
     if(pos&&(!Number.isSafeInteger(cash)||cash<q.total||cash>10000000))throw err(400,'El efectivo debe cubrir el total.');
     const details={...q,name,address,cash,change:pos?cash-q.total:null};
     const fingerprint=digest(JSON.stringify(cashWeb?[source,mode,details,'cash']: [source,mode,details])).toString('hex');
     if(existing){
      if(existing.fingerprint!==fingerprint)throw err(409,'Este identificador ya pertenece a otro intento.');
      return existing;
     }
     if(q.lines.some(l=>menu.some(p=>p.id===l.id&&(p.paused||p.hidden))))throw err(409,'Un producto del pedido está agotado. Ajusta las piezas antes de confirmar.',{code:'inventory_unavailable'});
     if(!pos&&!db.ordersOpen())throw err(409,'La cocina pausó los nuevos pedidos web. Conserva tu carrito.',{code:'store_closed'});
     const order=db.put({request_id:body.requestId,folio:randomUUID(),fingerprint,source,payment:pos||cashWeb?'cash':'unpaid',created:new Date().toISOString(),fulfillment:mode,total_minor:q.total,details,stripe_mode:!pos&&!cashWeb?stripeMode:'test',stripe_private:privateStripeTrial});
     if(!privateStripeTrial)db.inventory.capture(order.request_id,order.details.lines);
     if(pos||cashWeb){db.inventory.settle(order);if(pos)db.cashRegister.capture(order.request_id);printIfReady(order.request_id);}
     return order;
    });
    return respond(200,pos?{...staffOrder(o),printerConnection:printHealth()}:cashWeb?publicOrder(o):{...publicOrder(o),url:await checkout(o)});
   }
   if(m==='GET'&&urls[p]){const [f,mime]=urls[p];const buf=await readFile(new URL('./public/'+f,import.meta.url));res.writeHead(200,{'Content-Type':mime,'Cache-Control':f.endsWith('.html')?'no-store':'no-cache'});res.end(p==='/caja'?buf.toString('utf8').replace('data-page="store"','data-page="pos"'):buf);return;}
   return respond(404,{error:'Ruta no encontrada.'});
  }catch(e){return respond(e.status??500,{error:e.status?e.message:'No se pudo completar la solicitud.',...(e.code&&e.status?{code:e.code}:{}),...(e.folio&&e.status?{folio:e.folio}:{})});}
 });
 const stops=[...(igReady?[{...zernio,eventPrefix:instagramReplyPrefix(zernio)}]:[]),...(waReady?[zernioWhatsApp]:[])].map(config=>startZernioOutbox({db,apiKey:config.apiKey,accountId:config.accountId,eventPrefix:config.eventPrefix,fetcher}));
 const stop=()=>stops.forEach(fn=>fn());
 app.once('close',stop);return app;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const privateStripeTrial=process.env.GW_STRIPE_PRIVATE_TRIAL==='1',liveStripe=process.env.GW_STRIPE_LIVE==='1';
 if(privateStripeTrial&&liveStripe)throw new Error('Selecciona un solo modo Stripe real.');
 const dbPath=process.env.GW_DB_PATH||'./data/garden.sqlite';
 if(privateStripeTrial&&!/^\/[^\r\n]+\/stripe-private\.sqlite$/.test(dbPath))throw new Error('La prueba privada requiere un volumen dedicado con stripe-private.sqlite.');
 const db=openStore(dbPath,{pickupChocolateCents:Number(process.env.GW_CHOCOLATE_PICKUP_CENTS),curatedRecipes:true});
 const app=makeServer({db,privateStripeTrial,liveStripe,platanoPromoCents:Number(process.env.GW_PLATANO_PROMO_CENTS),liveAccountId:process.env.GW_STRIPE_LIVE_ACCOUNT_ID,trialOrigin:process.env.GW_STRIPE_PRIVATE_ORIGIN,trialMaxCents:Number(process.env.GW_STRIPE_PRIVATE_MAX_CENTS),liveStripeKey:process.env.GW_STRIPE_LIVE_KEY,liveWebhookSecret:process.env.GW_STRIPE_LIVE_WEBHOOK_SECRET,operatorKey:privateStripeTrial?process.env.GW_STRIPE_PRIVATE_OPERATOR_KEY:process.env.GW_OPERATOR_KEY,stripeKey:process.env.GW_STRIPE_TEST_KEY,webhookSecret:process.env.GW_STRIPE_WEBHOOK_SECRET,site:process.env.GW_PUBLIC_URL,pickupAddress:process.env.GW_PICKUP_ADDRESS,pickupMapEmbed:process.env.GW_PICKUP_MAP_EMBED_URL,printToken:process.env.GW_KITCHEN_PRINT_TOKEN,webCash:process.env.GW_WEB_CASH==='1',instagramOrderQA:process.env.GW_ZERNIO_IG_ORDER_QA==='1',instagramPrintQA:process.env.GW_ZERNIO_IG_PRINT_QA==='1',instagramTransferQA:process.env.GW_ZERNIO_IG_TRANSFER_QA==='1',zernio:{secret:process.env.GW_ZERNIO_WEBHOOK_SECRET,apiKey:process.env.GW_ZERNIO_API_KEY,accountId:process.env.GW_ZERNIO_ACCOUNT_ID,profileId:process.env.GW_ZERNIO_PROFILE_ID,allowedSender:process.env.GW_ZERNIO_TEST_SENDER_ID,allowedConversation:process.env.GW_ZERNIO_TEST_CONVERSATION_ID},zernioWhatsApp:{secret:process.env.GW_ZERNIO_WA_WEBHOOK_SECRET,apiKey:process.env.GW_ZERNIO_WA_API_KEY,accountId:process.env.GW_ZERNIO_WA_ACCOUNT_ID,profileId:process.env.GW_ZERNIO_WA_PROFILE_ID,allowedSender:process.env.GW_ZERNIO_WA_TEST_SENDER_ID}});
 app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Garden Waffle listo'));
 process.once('SIGTERM',()=>app.close(()=>{db.close();process.exit(0);}));
}

