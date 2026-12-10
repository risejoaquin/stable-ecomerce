import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import { makeServer } from '../server.mjs';
import { openStore } from '../store.mjs';
import { quote } from '../domain.mjs';
import { instagramReplyPrefix } from '../instagram.mjs';

const config={accountId:'ig_test',profileId:'ig-profile',allowedSender:'ig-probe',secret:'fixture-only-do-not-use-secret',apiKey:'fixture'};
const proof=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHbcAAAAASUVORK5CYII=','base64');
const site='https://garden.example',key='test-key-for-operator-only',token='c'.repeat(64);
async function setup(t){
 const db=openStore(':memory:'),now=Date.now(),replyPrefix=instagramReplyPrefix(config);
 const app=makeServer({db,site,operatorKey:key,zernio:config,instagramOrderQA:true,instagramPrintQA:true,instagramTransferQA:true,
  printToken:token,transferNow:()=>now+30,printNow:()=>now+30,fetcher:async (url,opts)=>{if(new URL(url).hostname==="fixtures.cdninstagram.com"){assert.equal(opts.headers,undefined);return new Response(proof,{headers:{"content-type":"image/png"}});}return {ok:true,json:async()=>({})};}});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise(done=>app.close(done));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const post=(path,data,headers)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
 const login=await post('/api/operators/login',{key},{origin:site});
 assert.equal(login.status,200);
 const ops={origin:site,cookie:login.headers.get('set-cookie').split(';')[0]};
 const route=o=>'/api/operators/orders/'+o.folio;
 const review=(o,params,headers=ops)=>post(route(o)+'/transfer-review',params,headers);
 const getReceipt=(o,headers=ops)=>fetch(base+route(o)+'/transfer-receipt',{headers});
 const claim=async()=>{const r=await post('/api/print/claim',{},{authorization:'Bearer '+token});assert.equal(r.status,200);return (await r.json()).job;};
 const details={...quote([{id:'fresa',quantity:1}],'pickup'),name:'Nombre de prueba'};
 const register=(scope,requestId=randomUUID())=>db.zTransaction(()=>db.transfer.register({scope,requestId,mode:'pickup',details,now,replyPrefix,account:config.accountId,conversation:'sandbox-test'}));
 const orders=async()=>{const r=await fetch(base+'/api/operators/orders',{headers:ops});assert.equal(r.status,200);return (await r.json()).orders;};
 return {now,db,details,register,claim,review,getReceipt,replyPrefix,post,ops,route,orders};
}

test('pending creates no paper or stock; valid credit without photo releases once and queues one notification',async t=>{
 const h=await setup(t),scope='0'.repeat(64),rid=randomUUID();
 h.db.inventory.setupIngredient({id:'fresa-fixture',name:'Fresa',unit:'g'});
 h.db.inventory.movement({requestId:randomUUID(),ingredientId:'fresa-fixture',kind:'receipt',quantity:100});
 h.db.inventory.setRecipe('fresa',{ingredients:[{ingredientId:'fresa-fixture',quantity:20}]});
 const o=h.register(scope,rid);
 assert.deepEqual(h.register(scope,rid),o);
 assert.equal(h.db.folio(o.folio).payment,'unpaid');
 assert.equal((await h.getReceipt(o)).status,404);
 assert.equal(await h.claim(),null);
 assert.equal((await h.post(h.route(o)+'/fulfillment',{status:'preparing'},h.ops)).status,409);
 const p={requestId:randomUUID(),decision:'approve',creditedAmountCents:9500,creditedReference:'SYNTHETIC-MOVEMENT-A'};
 assert.equal((await h.review(o,p,{})).status,401);
 assert.equal((await h.review(o,{...p,creditedAmountCents:9499})).status,409);
 const wait=await h.review(o,{requestId:randomUUID(),decision:'not_reflected'});
 assert.equal(wait.status,200);
 assert.equal((await wait.json()).order.transferReview.latestDecision,'not_reflected');
 assert.equal(await h.claim(),null);
 assert.equal(h.db.inventory.dto().ingredients[0].quantity,100);
 const notice=h.db.zTake(h.now+30,config.accountId,h.replyPrefix);
 assert.match(notice.reply,/no se ha reflejado/);h.db.zMark(notice.event,'sent');
 const success=await h.review(o,p);
 assert.equal(success.status,200);
 const {order}=await success.json();
 assert.equal(order.payment,'paid');assert.equal(order.fulfillmentStatus,'received');assert.equal(order.inventoryStatus,'deducted');
 assert.equal(order.transferReview.status,'approved');assert.ok(!JSON.stringify(order).includes(p.creditedReference));
 assert.equal((await h.review(o,p)).status,200);
 assert.equal((await h.review(o,{...p,note:'different body'})).status,409);
 assert.equal(h.db.inventory.dto().ingredients[0].quantity,80);
 const ticket=await h.claim();
 assert.match(ticket.lines.join(' '),/Transferencia confirmada/);assert.doesNotMatch(ticket.lines.join(' '),/Efectivo por cobrar|Nombre de prueba|SYNTHETIC/);
 assert.equal(await h.claim(),null);
 const accepted=h.db.zTake(h.now+30,config.accountId,h.replyPrefix);
 assert.match(accepted.reply,/Transferencia verificada/);h.db.zMark(accepted.event,'sent');
 assert.equal(h.db.zTake(h.now+30,config.accountId,h.replyPrefix),undefined);
 const other=h.register('1'.repeat(64));
 assert.equal((await h.review(other,{...p,requestId:randomUUID()})).status,409);
 assert.equal(h.db.folio(other.folio).payment,'unpaid');assert.equal(await h.claim(),null);
});

test('receipt is confined to correct pending chat and authenticated no-cache operator view',async t=>{
 const h=await setup(t),scope='2'.repeat(64),o=h.register(scope),params={receiptBytes:proof,contentType:'image/png',now:h.now+2};
 assert.equal(h.db.zTransaction(()=>h.db.transfer.attach({...params,scope:'3'.repeat(64)})),null);
 assert.throws(()=>h.db.zTransaction(()=>h.db.transfer.attach({...params,scope,contentType:'text/html'})),/imagen JPG o PNG/);
 h.db.zTransaction(()=>h.db.transfer.attach({...params,scope}));
 const response=await h.getReceipt(o);
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.deepEqual(Buffer.from(await response.arrayBuffer()),proof);
 assert.equal((await h.getReceipt(o,{})).status,401);
 assert.equal(h.db.folio(o.folio).payment,'unpaid');assert.equal(await h.claim(),null);
}); 

test('signed Instagram transfer request reaches Caja as unpaid, rejects a forged signature, and prints only after approval',async t=>{
 const h=await setup(t);
 const text='Hola, buenas tardes, quiero un chicken waffle para recoger. Pago con transferencia.';
 const event={id:randomUUID(),event:'message.received',account:{profileId:config.profileId,accountId:config.accountId},
  message:{platform:'instagram',direction:'incoming',sender:{id:config.allowedSender,username:'tester'},
   sentAt:new Date(h.now).toISOString(),conversationId:'sandbox-test',text,attachments:[]}};
 const headers={'x-zernio-event':event.event,'x-zernio-event-id':event.id,
  'x-zernio-signature':createHmac('sha256',config.secret).update(JSON.stringify(event)).digest('hex')};
 assert.equal((await h.post('/webhooks/zernio',event,{...headers,'x-zernio-signature':'f'.repeat(64)})).status,401);
 assert.equal(h.db.list().length,0);
 const accepted=await h.post('/webhooks/zernio',event,headers);
 assert.equal(accepted.status,200);
 assert.equal(h.db.list().length,1);
 const [o]=h.db.list();
 assert.equal(o.payment,'unpaid');assert.equal(o.details.paymentMethod,'transfer');assert.equal(await h.claim(),null);
 const phot={...event,id:randomUUID(),message:{...event.message,platformMessageId:'ig-photo-fixture',text:'',attachments:[{type:'image',url:'https://fixtures.cdninstagram.com/fixture'}]}};
 const photHeaders={'x-zernio-event':phot.event,'x-zernio-event-id':phot.id,
  'x-zernio-signature':createHmac('sha256',config.secret).update(JSON.stringify(phot)).digest('hex')};
 assert.equal((await h.post('/webhooks/zernio',phot,photHeaders)).status,200);
 const img=await h.getReceipt(o);
 assert.equal(img.status,200);
 assert.deepEqual(Buffer.from(await img.arrayBuffer()),proof);
 assert.equal(await h.claim(),null);

 const decision={decision:'approve',creditedAmountCents:10500,creditedReference:'QA-MOVEMENT-SIGNED'};
 assert.equal((await h.review(o,{requestId:randomUUID(),...decision})).status,409);
 const receiptVersion=(await h.orders()).find(x=>x.folio===o.folio)?.transferReview?.receiptVersion;
 assert.ok(receiptVersion);
 const res=await h.review(o,{requestId:randomUUID(),receiptVersion,...decision});
 assert.equal(res.status,200);
 assert.equal((await h.claim())?.folio,o.folio);
 assert.equal(await h.claim(),null);
});

test('the same credited reference cannot pay another folio or print its ticket',async t=>{
 const h=await setup(t);
 const first=h.register('1'.repeat(64)),second=h.register('2'.repeat(64));
 const credited={decision:'approve',creditedAmountCents:9500,creditedReference:'QA-DUPLICATE-FOLIO'};
 assert.equal((await h.review(first,{...credited,requestId:randomUUID()})).status,200);
 const denied=await h.review(second,{...credited,requestId:randomUUID()});
 assert.equal(denied.status,409);
 assert.equal((await denied.json()).code,'transfer_credit_used');
 assert.equal(h.db.folio(second.folio).payment,'unpaid');
 assert.equal((await h.claim()).folio,first.folio);
 assert.equal(await h.claim(),null);
 assert.equal((await h.review(second,{...credited,creditedReference:'QA-DISTINCT-FOLIO',requestId:randomUUID()})).status,200);
 assert.equal((await h.claim()).folio,second.folio);
 assert.equal(await h.claim(),null);
});
