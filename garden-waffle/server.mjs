import {createServer} from 'node:http';
import {randomUUID,timingSafeEqual,createHash,createHmac} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {catalog,quote,validRequestId} from './domain.mjs';
import {openStore} from './store.mjs';
import {makeStripeRefunds} from './refunds.mjs';
import {makeOperatorAuth} from './operators-auth.mjs';
import {validZernio,processZernio,startZernioOutbox} from './instagram.mjs';
const urls={'/caja':['index.html','text/html; charset=utf-8'],'/':['index.html','text/html; charset=utf-8'],'/app.mjs':['app.mjs','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']};
const clean=(x,max)=>typeof x==='string'?x.trim().replace(/\s+/g,' ').slice(0,max):'';
const err=(status,message)=>Object.assign(new Error(message),{status});
const digest=x=>createHash('sha256').update(x).digest();
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&timingSafeEqual(digest(a),digest(b));
const publicOrder=o=>({folio:o.folio,payment:o.payment,total:o.total_minor,source:o.source,created:o.created});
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
export function makeServer({db,operatorKey='',stripeKey='',webhookSecret='',site='',fetcher=fetch,zernio={}}){
 const canStripe=/^sk_test_/.test(stripeKey)&&/^whsec_/.test(webhookSecret)&&/^https:\/\/[^/]+$/.test(site);
 const igReady=Boolean(zernio.apiKey&&zernio.secret?.length>=20&&zernio.accountId&&(zernio.live||zernio.allowedSender));
 const auth=makeOperatorAuth({operatorKey,site});
 const attempts=new Map();
 const checkOps=req=>auth.check(req);
 const refunds=makeStripeRefunds({db,stripeKey,fetcher});
 const staffOrder=o=>({...publicOrder(o),fulfillment:o.fulfillment,details:o.details,...refunds.summary(o)});
 async function checkout(o){
  const data=new URLSearchParams({mode:'payment',success_url:site+'/?pedido='+o.folio,cancel_url:site+'/?cancelado=1','metadata[request_id]':o.request_id});
  const items=[...o.details.lines,...(o.details.delivery?[{name:'Entrega a domicilio',unit:o.details.delivery,quantity:1}]:[])];
  items.forEach((v,i)=>{const k='line_items['+i+']';data.set(k+'[price_data][currency]','mxn');data.set(k+'[price_data][product_data][name]',v.name);data.set(k+'[price_data][unit_amount]',v.unit);data.set(k+'[quantity]',v.quantity);});
  const res=await fetcher('https://api.stripe.com/v1/checkout/sessions',{method:'POST',headers:{Authorization:'Bearer '+stripeKey,'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':o.request_id},body:data,signal:AbortSignal.timeout(12000)});
  if(!res.ok)throw err(502,'Stripe de prueba no respondió. Puedes volver a intentar el mismo pedido.');
  const s=await res.json(); if(typeof s.id!=='string'||!s.id.startsWith('cs_test_')||typeof s.url!=='string'||new URL(s.url).hostname!=='checkout.stripe.com')throw err(502,'La sesión de prueba no es válida.');
  if(db.checkout(o.request_id,s.id).stripe_session!==s.id)throw err(409,'Referencia de pago diferente.');
  return s.url;
 }
 const app=createServer({requestTimeout:18000,headersTimeout:8000},async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'");
  const respond=(n,v)=>{res.writeHead(n,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(v));};
  try{
   const p=new URL(req.url,'http://localhost').pathname,m=req.method;
   if(p.startsWith('/api/operators/')&&await auth.route({req,res,p,m,respond,jsonBody}))return;
   if(m==='GET'&&p==='/healthz')return respond(db.ok()?200:503,{ok:db.ok()});
   if(m==='GET'&&p==='/api/catalog')return respond(200,{catalog,stripe:canStripe,demo:true});
   if(m==='GET'&&p==='/api/operators/orders'){checkOps(req);return respond(200,{orders:db.list().map(staffOrder)});}
   const refundRoute=p.match(/^\/api\/operators\/orders\/([a-f\d-]{36})\/refunds(\/sync)?$/i);
   if(m==='POST'&&refundRoute){
    checkOps(req);
    if(req.headers['sec-fetch-site']==='cross-site')throw err(403,'Solicitud de otro sitio rechazada.');
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    if(!canStripe)throw err(503,'Stripe de prueba aún no está conectado.');
    const o=db.folio(refundRoute[1]);if(!o)throw err(404,'Pedido no localizado.');
    const {body}=await jsonBody(req);
    if(refundRoute[2]){await refunds.sync(o);return respond(200,{order:staffOrder(o)});}
    if(!body||!validRequestId(body.requestId))throw err(400,'Identificador de reembolso inválido.');
    const amount=Object.hasOwn(body,'amountCents')?body.amountCents:null;
    if(Object.hasOwn(body,'amountCents')&&amount===null)throw err(400,'Monto de reembolso inválido.');
    const refund=await refunds.start(o,body.requestId,amount);
    return respond(200,{refund,order:staffOrder(o)});
   }
   if(m==='GET'&&/^\/api\/status\/[a-f\d-]{36}$/i.test(p)){const o=db.folio(p.split('/').at(-1));if(!o)throw err(404,'Pedido no localizado.');return respond(200,publicOrder(o));}
   if(m==='POST'&&p==='/webhooks/zernio'){
    if(!igReady)throw err(503,'Instagram no configurado.');
    const {body,raw}=await jsonBody(req,128*1024);
    if(!validZernio(raw,req.headers['x-zernio-signature'],zernio.secret))throw err(401,'Firma Zernio no válida.');
    if(body?.id!==req.headers['x-zernio-event-id']||body?.event!==req.headers['x-zernio-event'])throw err(400,'Encabezados Zernio inválidos.');
    return respond(200,{ok:true,...processZernio({db,body,...zernio})});
   }
   if(m==='POST'&&p==='/webhooks/stripe'){
    const {body,raw}=await jsonBody(req,128*1024);
    if(!canStripe||!validStripeSignature(raw,req.headers['stripe-signature'],webhookSecret))throw err(400,'Evento Stripe inválido.');
    const s=body?.data?.object;
    if(body?.livemode===false&&['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(body.type)&&s?.payment_status==='paid'&&s.currency==='mxn'&&validRequestId(s.metadata?.request_id)){
     const o=db.get(s.metadata.request_id);
     // Retry instead of losing a payment if the event arrives before we persist the session.
     if(o?.source==='web'&&!o.stripe_session)throw err(503,'Reintentar evento.');
     if(o?.source==='web'&&typeof s.id==='string'&&s.id.startsWith('cs_test_')&&o.stripe_session===s.id&&o.total_minor===s.amount_total){
      db.zTransaction(()=>{db.pay(o.request_id,s.id,s.amount_total);refunds.notePaid(o,s.payment_intent);});
     }
    }
    if(body?.livemode===false&&['refund.created','refund.updated','refund.failed'].includes(body.type))refunds.fromEvent(s,body.created);
    return respond(200,{ok:true});
   }
   if(m==='POST'&&['/api/checkout','/api/operators/sales'].includes(p)){
    if(req.headers['sec-fetch-site']==='cross-site')throw err(403,'Solicitud de otro sitio rechazada.');
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw err(415,'Se espera JSON.');
    const now=Date.now(),ip=req.socket.remoteAddress;
    if(attempts.size>1000)for(const [k,v] of attempts)if(v.until<now)attempts.delete(k);
    let a=attempts.get(ip);if(!a||now>a.until){a={until:now+60000,n:0};attempts.set(ip,a);}
    if(++a.n>90)throw err(429,'Intenta de nuevo en un minuto.');
    const pos=p.endsWith('/sales');if(pos)checkOps(req);
    if(!pos&&!canStripe)throw err(503,'Stripe de prueba aún no está conectado.');
    const {body}=await jsonBody(req);
    if(!body||!validRequestId(body.requestId))throw err(400,'Identificador de pedido inválido.');
    const mode=pos?'pickup':body.mode;
    let q;try{q=quote(body.items,mode);}catch(e){throw err(400,e.message);}
    const name=pos?'Mostrador':clean(body.name,80),address=mode==='delivery'?clean(body.address,170):'';
    if(!name||(mode==='delivery'&&!address))throw err(400,'Completa los datos de prueba.');
    const cash=pos?body.cash:null;
    if(pos&&(!Number.isSafeInteger(cash)||cash<q.total||cash>10000000))throw err(400,'El efectivo debe cubrir el total.');
    const source=pos?'pos':'web',details={...q,name,address,cash,change:pos?cash-q.total:null};
    const fingerprint=digest(JSON.stringify([source,mode,details])).toString('hex');
    const o=db.put({request_id:body.requestId,folio:randomUUID(),fingerprint,source,payment:pos?'cash':'unpaid',created:new Date().toISOString(),fulfillment:mode,total_minor:q.total,details});
    if(o.fingerprint!==fingerprint)throw err(409,'Este identificador ya pertenece a otro intento.');
    return respond(200,pos?staffOrder(o):{...publicOrder(o),url:await checkout(o)});
   }
   if(m==='GET'&&urls[p]){const [f,mime]=urls[p];const buf=await readFile(new URL('./public/'+f,import.meta.url));res.writeHead(200,{'Content-Type':mime,'Cache-Control':f==='index.html'?'no-store':'no-cache'});res.end(p==='/caja'?buf.toString('utf8').replace('data-page="store"','data-page="pos"'):buf);return;}
   return respond(404,{error:'Ruta no encontrada.'});
  }catch(e){return respond(e.status??500,{error:e.status?e.message:'No se pudo completar la solicitud.'});}
 });
 const stop=igReady?startZernioOutbox({db,apiKey:zernio.apiKey,fetcher}):()=>{};
 app.once('close',stop);return app;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const db=openStore(process.env.GW_DB_PATH||'./data/garden.sqlite');
 const app=makeServer({db,operatorKey:process.env.GW_OPERATOR_KEY,stripeKey:process.env.GW_STRIPE_TEST_KEY,webhookSecret:process.env.GW_STRIPE_WEBHOOK_SECRET,site:process.env.GW_PUBLIC_URL,zernio:{secret:process.env.GW_ZERNIO_WEBHOOK_SECRET,apiKey:process.env.GW_ZERNIO_API_KEY,accountId:process.env.GW_ZERNIO_ACCOUNT_ID,allowedSender:process.env.GW_ZERNIO_TEST_SENDER_ID,live:process.env.GW_ZERNIO_LIVE==='true'}});
 app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Garden Waffle listo'));
 process.once('SIGTERM',()=>app.close(()=>{db.close();process.exit(0);}));
}
