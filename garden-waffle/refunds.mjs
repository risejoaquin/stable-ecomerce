const statuses=new Set(['pending','requires_action','succeeded','failed','canceled']);
const inactive=new Set(['failed','canceled']);
const terminal=new Set(['failed','canceled','succeeded']);
const stripeId=(x,prefix)=>typeof x==='string'&&new RegExp('^'+prefix+'[A-Za-z0-9_]+$').test(x);
const err=(status,message)=>Object.assign(new Error(message),{status});
const api='https://api.stripe.com/v1/';
const view=r=>({id:r.id,providerId:r.provider_id,status:r.status,amountCents:r.amount_minor,requestedAmountCents:r.requested_minor,created:r.created});
const MAX_RETRY_MS=23*3600*1000;
export function makeStripeRefunds({db,stripeKey,fetcher,stripeMode='test',privateStripeTrial=false}){
 const historicalStripeOrder=o=>o.source==='web'&&o.payment==='paid'&&stripeId(o.stripe_session,'cs_'+(o.stripe_mode??'test')+'_');
 const matching=o=>historicalStripeOrder(o)&&(o.stripe_mode??'test')===stripeMode&&(o.stripe_private===1)===privateStripeTrial;
 function summary(o){
  const refunds=db.refundRows(o.request_id);
  const refundedCents=refunds.filter(r=>r.status==='succeeded').reduce((a,r)=>a+r.amount_minor,0);
  const held=refunds.filter(r=>r.status!=='succeeded'&&!inactive.has(r.status)).reduce((a,r)=>a+r.amount_minor,0);
  const eligible=matching(o);
  const refundableCents=eligible?Math.max(0,o.total_minor-refundedCents-held):0;
  const refundStatus=refundedCents>=o.total_minor&&historicalStripeOrder(o)?'full':held?'pending':refundedCents?'partial':refunds.some(r=>inactive.has(r.status))?'failed':'none';
  return {refundedCents,refundableCents,refundStatus,refunds:refunds.map(view)};
 }
 function syncObject(o,pi,r,at){
  if(r?.object!=='refund'||typeof r.livemode==='boolean'&&r.livemode!==(stripeMode==='live')||!stripeId(r.id,'re_')||r.payment_intent!==pi||r.currency!=='mxn'||!Number.isSafeInteger(r.amount)||r.amount<1||r.amount>o.total_minor||!statuses.has(r.status))return false;
  const provider=db.refundByProvider(r.id);
  if(provider&&(provider.order_id!==o.request_id||provider.amount_minor!==r.amount))return false;
  const claimedId=r.metadata?.gw_refund_request;
  const local=provider??(typeof claimedId==='string'?db.refundById(claimedId):null);
  if(local&&(local.order_id!==o.request_id||local.amount_minor!==r.amount||local.provider_id&&local.provider_id!==r.id))return false;
  if(local){
   // A late pending or requires_action delivery must not undo a terminal result.
   if((local.event_time>at&&local.status!=='submitting'&&(terminal.has(local.status)||!terminal.has(r.status)))||
      (terminal.has(local.status)&&!terminal.has(r.status))||
      (inactive.has(local.status)&&r.status==='succeeded'&&local.event_time>=at))return view(local);
   return view(db.refundSave(local.id,r.id,r.status,Math.max(at,local.event_time)));
  }
  const created=Number.isSafeInteger(r.created)&&r.created>0&&r.created<8640000000000?new Date(r.created*1000).toISOString():new Date().toISOString();
  return view(db.refundAdd({id:'stripe:'+r.id,order_id:o.request_id,requested_minor:null,amount_minor:r.amount,status:r.status,provider_id:r.id,created,event_time:at}));
 }
 function notePaid(o,intent){
  if(stripeId(intent,'pi_'))db.bindPaymentIntent(o.request_id,intent);
 }
 function fromEvent(r,created){
  if(!stripeId(r?.payment_intent,'pi_'))return;
  const o=db.findByPaymentIntent(r.payment_intent);
  if(o&&matching(o))syncObject(o,r.payment_intent,r,Number.isSafeInteger(created)?created:0);
 }
 async function req(path,init={},options={}){
  let response,body;
  try{
   response=await fetcher(api+path,{...init,headers:{...init.headers,Authorization:'Bearer '+stripeKey},signal:AbortSignal.timeout(6000)});
   body=await response.json();
  }catch{throw err(502,'Stripe no respondió. Reintenta con el mismo identificador.');}
  if(!response.ok){
   if(options.onPermanentRejection&&response.status===400&&['charge_already_refunded','amount_too_large','charge_expired','charge_disputed'].includes(body?.error?.code)){
    options.onPermanentRejection();throw err(409,'Stripe no permite este reembolso. Revisa el saldo y el estado del pago.');
   }
   throw err(502,'Stripe no confirmó la operación. Reintenta con el mismo identificador.');
  }
  return body;
 }
 function eligible(o){
  if(!matching(o))throw err(409,'Solo se pueden reembolsar pedidos pagados en este entorno de Stripe.');
 }
 async function reconciliation(o){
  eligible(o);
  let intent=db.getPaymentIntent(o.request_id);
  if(!intent){
   const s=await req('checkout/sessions/'+encodeURIComponent(o.stripe_session));
   if(s?.livemode!==(stripeMode==='live')||s.id!==o.stripe_session||s.payment_status!=='paid'||s.amount_total!==o.total_minor||s.currency!=='mxn'||s.metadata?.request_id!==o.request_id||stripeMode==='live'&&s.metadata?.gw_stripe_mode!=='live'||!stripeId(s.payment_intent,'pi_'))throw err(502,'No se pudo verificar el pago de Stripe.');
   notePaid(o,s.payment_intent);
   intent=db.getPaymentIntent(o.request_id);
   if(intent!==s.payment_intent)throw err(409,'Referencia de pago diferente.');
  }
  const q=new URLSearchParams({payment_intent:intent,limit:'100'});
  const l=await req('refunds?'+q);
  if(!Array.isArray(l?.data)||l.has_more!==false)throw err(502,'No se pudo comprobar todos los reembolsos en Stripe.');
  if(!l.data.every(r=>syncObject(o,intent,r,Math.floor(Date.now()/1000))))throw err(502,'Stripe devolvió un listado de reembolsos no válido.');
  return intent;
 }
 async function start(o,requestId,requestedMinor){
  eligible(o);
  if(requestedMinor!==null&&(!Number.isSafeInteger(requestedMinor)||requestedMinor<1||requestedMinor>o.total_minor))throw err(400,'Monto de reembolso inválido.');
  const previous=db.refundById(requestId);
  const requireSame=r=>{if(r.order_id!==o.request_id||r.requested_minor!==requestedMinor)throw err(409,'El identificador ya corresponde a otro reembolso.');};
  if(previous){
   requireSame(previous);
   if(previous.status!=='submitting')return view(previous);
  }
  const pi=await reconciliation(o);
  const reserved=db.zTransaction(()=>{
   const latest=db.refundById(requestId);
   if(latest){requireSame(latest);return latest;}
   const s=summary(o), amount=requestedMinor??s.refundableCents;
   if(!amount||amount>s.refundableCents)throw err(409,'El monto excede el saldo disponible para reembolso.');
   return db.refundAdd({id:requestId,order_id:o.request_id,requested_minor:requestedMinor,amount_minor:amount,status:'submitting',provider_id:null,created:new Date().toISOString(),event_time:0});
  });
  if(reserved.status!=='submitting')return view(reserved);
  if(Date.now()-Date.parse(reserved.created)>=MAX_RETRY_MS)throw err(409,'Este intento requiere revisión en Stripe. No se enviará de nuevo automáticamente.');
  const data=new URLSearchParams({payment_intent:pi,amount:String(reserved.amount_minor),'metadata[gw_refund_request]':requestId,'metadata[gw_order_folio]':o.folio});
  const r=await req('refunds',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':'gw-refund-'+requestId},body:data},{
   onPermanentRejection:()=>{if(db.refundById(requestId)?.status==='submitting')db.refundSave(requestId,null,'failed',Math.floor(Date.now()/1000));}
  });
  if(r?.metadata?.gw_refund_request!==requestId||r.amount!==reserved.amount_minor)throw err(502,'Stripe devolvió una referencia inesperada. Reintenta con el mismo identificador.');
  const result=syncObject(o,pi,r,Math.floor(Date.now()/1000));
  if(!result)throw err(502,'No se pudo verificar el reembolso de Stripe. Reintenta con el mismo identificador.');
  return result;
 }
 return {summary,notePaid,fromEvent,start,async sync(o){await reconciliation(o);return summary(o);}};
}
