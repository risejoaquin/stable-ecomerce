import {DatabaseSync} from 'node:sqlite';
import {dirname} from 'node:path';
import {mkdirSync,openSync,closeSync,fsyncSync,lstatSync,unlinkSync,renameSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createTransferReview,attachTransferReceipt,decideTransferReview,transferReviewSummary} from './transfer-review.mjs';
import {catalog as baseCatalog,quote,validRequestId} from './domain.mjs';
import {kitchenPrintSchema,makeKitchenPrint} from './kitchen-print.mjs';
import {allowedToppings,toppingCatalog,suggestedRecipe} from './waffle-recipes.mjs';
import {inventorySchema,makeInventory} from './inventory.mjs';
import {cashReconciliationSchema,makeCashRegister} from './cash-reconciliation.mjs';
const ordersDefinition=name=>`CREATE TABLE ${name}(
  request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, folio TEXT UNIQUE NOT NULL,
  created TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('web','pos','instagram','whatsapp')),
  payment TEXT NOT NULL CHECK(payment IN ('unpaid','paid','cash')),
  fulfillment TEXT NOT NULL, total_minor INTEGER NOT NULL,
  payload TEXT NOT NULL, stripe_session TEXT UNIQUE,
  stripe_mode TEXT NOT NULL DEFAULT 'test' CHECK(stripe_mode IN ('test','live')),
  stripe_private INTEGER NOT NULL DEFAULT 0 CHECK(stripe_private IN (0,1))
 );`;
function fsyncPath(path){
 const fd=openSync(path,'r');try{fsyncSync(fd);}finally{closeSync(fd);}
}
function backupBeforeMigration(db,suffix,description,{locked=false}={}){
 const live=db.location();
 if(!live)return; // In-memory test databases have no file to preserve.
 const backup=live+suffix,pending=backup+'.part';
 let ownsPending=false;
 try{
  const leftover=lstatSync(pending,{throwIfNoEntry:false});
  if(leftover){
   if(!leftover.isFile()||leftover.isSymbolicLink())throw Error('El destino temporal de la copia no es un archivo normal.');
   unlinkSync(pending);
  }
  const fd=openSync(pending,'wx',0o600);ownsPending=true;closeSync(fd);
  // VACUUM INTO cannot run on the migration connection inside BEGIN IMMEDIATE.
  // A read-only connection sees the same committed WAL image while writers are excluded.
  const source=locked?new DatabaseSync(live,{readOnly:true}):db;
  try{source.prepare('VACUUM INTO ?').run(pending);}
  finally{if(locked)source.close();}
  const snapshot=new DatabaseSync(pending,{readOnly:true});
  try{
   if(snapshot.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||
      snapshot.prepare('SELECT count(*) n FROM gw_orders').get().n!==db.prepare('SELECT count(*) n FROM gw_orders').get().n)
    throw Error('No se pudo verificar la copia previa de pedidos.');
  }finally{snapshot.close();}
  fsyncPath(pending);
  renameSync(pending,backup);
  ownsPending=false;
  // Railway is Linux; the rename must also survive interruption before schema changes.
  if(process.platform!=='win32')fsyncPath(dirname(backup));
 }catch(cause){
  if(ownsPending)try{unlinkSync(pending);}catch{}
  throw new Error('No se pudo asegurar la copia SQLite previa a '+description+'. La migración no se inició.',{cause});
 }
}
function migrateStripeMode(db){
 const columns=()=>new Set(db.prepare('PRAGMA table_info(gw_orders)').all().map(c=>c.name));
 const prior=columns();
 if(!prior.size||prior.has('stripe_mode')&&prior.has('stripe_private'))return;
 db.exec('BEGIN IMMEDIATE');
 try{
  const before=columns();
  if(!before.has('stripe_mode')||!before.has('stripe_private')){
   backupBeforeMigration(db,'.pre-stripe-mode-v1.sqlite','los entornos Stripe',{locked:true});
   if(!before.has('stripe_mode'))db.exec("ALTER TABLE gw_orders ADD COLUMN stripe_mode TEXT NOT NULL DEFAULT 'test' CHECK(stripe_mode IN ('test','live'))");
   if(!before.has('stripe_private')){
    db.exec("ALTER TABLE gw_orders ADD COLUMN stripe_private INTEGER NOT NULL DEFAULT 0 CHECK(stripe_private IN (0,1))");
    // The earlier, partial mode schema was private-only. Never reinterpret its live rows as public.
    if(before.has('stripe_mode'))db.exec("UPDATE gw_orders SET stripe_private=1 WHERE stripe_mode='live'");
   }
  }
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}
function migrateWhatsAppSource(db){
 const old=db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='gw_orders'").get();
 if(!old||old.sql.includes("'whatsapp'"))return;
 backupBeforeMigration(db,'.pre-wa-v1.sqlite','WhatsApp');
 // Rebuild only the parent table; existing references continue to point at gw_orders.
 db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
 try {
  db.exec(ordersDefinition('gw_orders_wa_next')+`
   INSERT INTO gw_orders_wa_next (request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload,stripe_session,stripe_mode,stripe_private)
   SELECT request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload,stripe_session,stripe_mode,stripe_private FROM gw_orders;
   DROP TABLE gw_orders;
   ALTER TABLE gw_orders_wa_next RENAME TO gw_orders;
  `);
  if(db.prepare('PRAGMA foreign_key_check').get())throw new Error('No se pudo verificar la migración de pedidos.');
  db.exec('COMMIT');
 } catch(error){db.exec('ROLLBACK');throw error;}
 finally{db.exec('PRAGMA foreign_keys=ON');}
}
export function openStore(path,{pickupChocolateCents=0,curatedRecipes=false}={}){
 const pickupChocolate=Number.isSafeInteger(pickupChocolateCents)&&pickupChocolateCents>=1000&&pickupChocolateCents<=1000000
  ?{id:'chocolate_recoger',name:'Chocolate',title:'Chocolate',description:'Porción de chocolate. Disponible para recoger.',tag:'Extra',kind:'topping',pickupOnly:true,hidden:false,color:'berry',cents:pickupChocolateCents}:null;
 if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
 const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
 try{migrateStripeMode(db);migrateWhatsAppSource(db);}catch(error){db.close();throw error;}
 db.exec(`
 ${ordersDefinition('IF NOT EXISTS gw_orders')}
 ${inventorySchema}
 ${kitchenPrintSchema}
 ${cashReconciliationSchema}
 CREATE TABLE IF NOT EXISTS gw_menu_options(
  sku TEXT PRIMARY KEY, cents INTEGER NOT NULL CHECK(cents BETWEEN 1 AND 1000000),
  paused INTEGER NOT NULL CHECK(paused IN (0,1)), revision INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS gw_menu_product_details(sku TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,tag TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('waffle','topping')),hidden INTEGER NOT NULL CHECK(hidden IN (0,1)));
 CREATE TABLE IF NOT EXISTS gw_web_cash_receipts(order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),received TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS gw_pilot_settings(name TEXT PRIMARY KEY,val INTEGER NOT NULL CHECK(val IN (0,1)));
 CREATE TABLE IF NOT EXISTS gw_fulfillment (
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
  stage TEXT NOT NULL CHECK (stage IN ('preparing','ready_pickup','out_for_delivery','completed')),
  changed TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS gw_stripe_checkout_states (
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
  status TEXT NOT NULL CHECK (status IN ('processing','failed','expired'))
 );
 CREATE TABLE IF NOT EXISTS gw_public_promos (
  code TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES gw_orders(request_id)
 );
 CREATE TABLE IF NOT EXISTS gw_stripe_payments (
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id), intent TEXT UNIQUE NOT NULL
 );
 CREATE TABLE IF NOT EXISTS gw_stripe_refunds (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES gw_orders(request_id), requested_minor INTEGER,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0), status TEXT NOT NULL,
  provider_id TEXT UNIQUE, created TEXT NOT NULL, event_time INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS gw_stripe_refunds_order ON gw_stripe_refunds(order_id,created);
 CREATE TABLE IF NOT EXISTS gw_ig_seen(event TEXT PRIMARY KEY, observed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS gw_ig_draft(k TEXT PRIMARY KEY,token TEXT NOT NULL,sent INTEGER NOT NULL,expires INTEGER NOT NULL,data TEXT NOT NULL,folio TEXT);
 CREATE TABLE IF NOT EXISTS gw_ig_outbox(event TEXT PRIMARY KEY,account TEXT NOT NULL,conversation TEXT NOT NULL,reply TEXT NOT NULL,expires INTEGER NOT NULL,status TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS gw_ig_outbox_status ON gw_ig_outbox(status,expires);
 CREATE TABLE IF NOT EXISTS gw_transfer_review(
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
  scope TEXT NOT NULL, account TEXT NOT NULL, conversation TEXT NOT NULL, reply_prefix TEXT NOT NULL,
  created_ms INTEGER NOT NULL, buyer_updated_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('needsReceipt','pendingReview','approved')),
  state TEXT NOT NULL
 );
 CREATE UNIQUE INDEX IF NOT EXISTS gw_transfer_open_scope ON gw_transfer_review(scope) WHERE status IN ('needsReceipt','pendingReview');
 CREATE TABLE IF NOT EXISTS gw_transfer_credits(
  fingerprint TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES gw_orders(request_id)
 );
 CREATE TABLE IF NOT EXISTS gw_transfer_receipts(
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id), version TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL, mimetype TEXT NOT NULL CHECK(mimetype IN ('image/jpeg','image/png')), bytes BLOB NOT NULL
 );
 CREATE TABLE IF NOT EXISTS gw_transfer_decisions(
  order_id TEXT NOT NULL REFERENCES gw_orders(request_id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('approve','reject')), observed INTEGER NOT NULL, note TEXT NOT NULL,
  PRIMARY KEY(order_id,request_id)
 );
 
 `);
 const insert=db.prepare('INSERT OR IGNORE INTO gw_orders (request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload) VALUES(?,?,?,?,?,?,?,?,?)');
 const orderSelect=`SELECT gw_orders.*,gw_stripe_checkout_states.status AS checkout_state,
  gw_web_cash_receipts.received AS cash_received,gw_fulfillment.stage AS fulfillment_stage,gw_fulfillment.changed AS fulfillment_changed
  FROM gw_orders
  LEFT JOIN gw_stripe_checkout_states ON gw_orders.request_id=gw_stripe_checkout_states.order_id
  LEFT JOIN gw_web_cash_receipts ON gw_orders.request_id=gw_web_cash_receipts.order_id
  LEFT JOIN gw_fulfillment ON gw_orders.request_id=gw_fulfillment.order_id`;
 const get=db.prepare(orderSelect+' WHERE request_id=?');
 const byFolio=db.prepare(orderSelect+' WHERE folio=?');
 const map=x=>x&&({...x,details:JSON.parse(x.payload)});

 const options=db.prepare('SELECT cents,paused,revision FROM gw_menu_options WHERE sku=?');
 const saveMenu=db.prepare(`INSERT INTO gw_menu_options(sku,cents,paused,revision) VALUES(?,?,?,1)
   ON CONFLICT(sku) DO UPDATE SET cents=excluded.cents,paused=excluded.paused,revision=gw_menu_options.revision+1`);
 const detailRows=db.prepare('SELECT * FROM gw_menu_product_details ORDER BY rowid');
 const saveDetails=db.prepare(`INSERT INTO gw_menu_product_details(sku,title,description,tag,kind,hidden) VALUES(?,?,?,?,?,?)
   ON CONFLICT(sku) DO UPDATE SET title=excluded.title,description=excluded.description,tag=excluded.tag,kind=excluded.kind,hidden=excluded.hidden`);
 const allProducts=()=>{
  const catalog=new Map(baseCatalog.map(p=>[p.id,{...p,kind:'waffle',hidden:false}]));
  if(curatedRecipes)for(const extra of toppingCatalog)catalog.set(extra.id,extra);
  if(pickupChocolate)catalog.set(pickupChocolate.id,pickupChocolate);
  for(const row of detailRows.all()){
   const {sku:id,title,description,tag,kind,hidden}=row;
   catalog.set(id,{...catalog.get(id),id,name:title,title,description,tag,kind,hidden:!!hidden,color:catalog.get(id)?.color??'berry'});
  }
  return [...catalog.values()].map(p=>curatedRecipes&&p.kind==='waffle'?{...p,allowedToppings:allowedToppings(p.id)}:p);
 };
 const inventory=makeInventory(db,allProducts,curatedRecipes?suggestedRecipe:()=>[]);
 const catalog=()=>allProducts().map(p=>{
  const row=options.get(p.id),stock=inventory.availability(p.id),paused=row?.paused===1;
  return {...p,cents:row?.cents??p.cents,paused,available:paused||p.hidden?0:stock,revision:row?.revision??0};
 });
 const print=makeKitchenPrint(db);
 const trError=(status,code,message)=>Object.assign(new Error(message),{status,code});
 const byTransfer=db.prepare("SELECT * FROM gw_transfer_review WHERE order_id=?");
 const byTransferScope=db.prepare("SELECT * FROM gw_transfer_review WHERE scope=? AND status IN ('needsReceipt','pendingReview')");
 const readTransfer=row=>row&&JSON.parse(row.state);
 const findTransfer=scope=>byTransferScope.get(scope);
 const timestamp=now=>Number.isSafeInteger(now)&&now>0;
 const id=value=>typeof value==='string'&&/^[A-Za-z0-9:_-]{1,180}$/.test(value);
 const clean=(value,max)=>typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,max):'';
 const staleMs=24*60*60*1000, recentMs=23*60*60*1000, maxReceipt=2*1024*1024;
 const pendingResult=row=>{
  const o=map(get.get(row.order_id));
  return {folio:o.folio,totalCents:o.total_minor,status:row.status};
 };
 const receiptKind=buf=>{
  if(buf.length>16&&buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&buf.toString('ascii',12,16)==='IHDR'){
   if(buf.length<33)return null;
   const width=buf.readUInt32BE(16),height=buf.readUInt32BE(20);
   return width>0&&height>0&&width*height<=12_000_000?'image/png':null;
  }
  if(buf.length>6&&buf[0]===0xff&&buf[1]===0xd8&&buf[2]===0xff&&buf.at(-2)===0xff&&buf.at(-1)===0xd9)return 'image/jpeg';
  return null;
 };
 const notify=(row,requestId,reply,now)=>{
  if(now<row.buyer_updated_ms||now-row.buyer_updated_ms>=recentMs)return;
  const event=row.reply_prefix+'transfer-'+row.order_id+'-'+requestId;
  db.prepare("INSERT OR IGNORE INTO gw_ig_outbox VALUES(?,?,?,?,?,'pending')")
   .run(event,row.account,row.conversation,reply,row.buyer_updated_ms+recentMs);
 };
 const transfer={
  // Must be called in the existing webhook transaction after authorization and deduplication.
  register({scope,requestId,mode,details,now,account,conversation,replyPrefix}){
   if(typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope)||!validRequestId(requestId)||!timestamp(now)||
    !id(account)||!id(conversation)||typeof replyPrefix!=='string'||!/^instagram-qa:[a-f0-9]{64}:$/.test(replyPrefix))
     throw trError(400,'transfer_invalid_draft','No se pudo validar la solicitud de transferencia.');
   const prior=byTransfer.get(requestId);
   if(prior){
    if(prior.scope!==scope)throw trError(409,'transfer_scope_mismatch','No se puede usar el identificador de otro pedido.');
    return pendingResult(prior);
   }
   if(findTransfer(scope))throw trError(409,'transfer_already_pending','Ya hay una transferencia pendiente para este chat.');
   if(db.prepare("SELECT val FROM gw_pilot_settings WHERE name='web_open'").get()?.val===0)
    throw trError(409,'store_closed','La cocina pausó los pedidos.');
   const choices=catalog().filter(x=>!x.hidden);
   let q;
   try{q=quote(details?.lines,mode,{products:choices});}catch{throw trError(400,'transfer_invalid_draft','El pedido no es válido.');}
   const name=clean(details?.name,80),address=mode==='delivery'?clean(details?.address,170):'';
   if(!name||mode==='delivery'&&!address||q.total!==details?.total||
      q.lines.some(l=>!choices.some(p=>p.id===l.id&&!p.paused&&(!Number.isSafeInteger(p.available)||p.available>=l.quantity))))
    throw trError(409,'transfer_quote_changed','La cotización o la disponibilidad cambiaron.');
   const folio=randomUUID(),state=createTransferReview({folio,expectedAmountCents:q.total,now});
   const saved=insert.run(requestId,'ig-transfer:'+scope,folio,new Date(now).toISOString(),'instagram','unpaid',mode,q.total,
    JSON.stringify({...q,name,address,submission:'pilot',paymentMethod:'transfer'}));
   if(!saved.changes)throw trError(409,'transfer_id_taken','El identificador del pedido ya fue utilizado.');
   db.prepare('INSERT INTO gw_transfer_review VALUES(?,?,?,?,?,?,?,?,?)').run(requestId,scope,account,conversation,replyPrefix,now,now,state.status,JSON.stringify(state));
   return {folio,totalCents:q.total,status:state.status};
  },
  pending(scope){const row=findTransfer(scope);return row?pendingResult(row):null;},
  attach({scope,folio,receiptBytes,contentType,now}){
   const row=findTransfer(scope);
   if(!row||folio!==undefined&&readTransfer(row).folio!==folio||!timestamp(now)||now<row.created_ms||now-row.created_ms>staleMs)return null;
   const size=receiptBytes?.byteLength;
   if(!(receiptBytes instanceof Uint8Array)||!size||size>maxReceipt)
    throw trError(400,'transfer_image_invalid','Solo se admite una imagen JPG o PNG de hasta 2 MB.');
   const bytes=Buffer.from(receiptBytes),mime=receiptKind(bytes);
   if(!mime||mime!==contentType)throw trError(400,'transfer_image_invalid','Solo se admite una imagen JPG o PNG válida.');
   const version=randomUUID(),digest=createHash('sha256').update(bytes).digest('hex');
   const result=attachTransferReceipt(readTransfer(row),{receiptKey:version,receiptVersion:version,contentDigest:digest,now});
   if(!result.duplicate){
    db.prepare(`INSERT INTO gw_transfer_receipts VALUES(?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET version=excluded.version,
     digest=excluded.digest,mimetype=excluded.mimetype,bytes=excluded.bytes`).run(row.order_id,version,digest,mime,bytes);
    db.prepare('UPDATE gw_transfer_review SET state=?,status=?,buyer_updated_ms=? WHERE order_id=?')
     .run(JSON.stringify(result.state),result.state.status,now,row.order_id);
   }
   return {folio:result.state.folio,duplicate:result.duplicate};
  },
  summary(orderId){const row=byTransfer.get(orderId);return row?transferReviewSummary(readTransfer(row)):null;},
  image(orderId){return db.prepare("SELECT mimetype,bytes FROM gw_transfer_receipts WHERE order_id=?").get(orderId);},
  // Caller must run inside one DB transaction: approvals, stock accounting, and both print queues share it.
  review(order,body,{operatorId,now,onApproved}){
   const row=byTransfer.get(order.request_id),state=readTransfer(row);
   if(!state)throw trError(404,'transfer_not_found','No se encontró una transferencia para este pedido.');
   const prior=db.prepare('SELECT * FROM gw_transfer_decisions WHERE order_id=? AND request_id=?')
    .get(order.request_id,typeof body?.requestId==='string'?body.requestId:'');
   // Decide on a copy so old idempotent requests can be compared even after the receipt changes.
   const replayState=prior?{...state,lastDecision:{requestId:body.requestId,fingerprint:prior.fingerprint}}:state;
   let outcome;
   try{outcome=decideTransferReview(replayState,body??{},{operatorId,now});}
   catch(e){
    const code=e?.code;
    if(!code)throw e;
    const msg={TRANSFER_AMOUNT_MISMATCH:'El abono debe coincidir con el total.',INVALID_CREDITED_REFERENCE:'Escribe la referencia bancaria del abono.',STALE_TRANSFER_RECEIPT:'Cambió el comprobante. Actualiza y vuelve a revisar.',INVALID_TRANSFER_NOTE:'Escribe un motivo válido.',INVALID_TRANSFER_DECISION:'Solicitud de revisión inválida.'}[code]??'La revisión no se puede aplicar.';
    throw trError(code.startsWith('INVALID_')?400:409,code,msg);
   }
   if(outcome.duplicate)return map(get.get(order.request_id));
   const next=outcome.state,decision=next.lastDecision;
   if(decision.decision==='approve'){
    if(!db.prepare('INSERT OR IGNORE INTO gw_transfer_credits VALUES(?,?)').run(next.creditFingerprint,order.request_id).changes)
     throw trError(409,'transfer_credit_used','Esa referencia ya se vinculó a otra transferencia.');
    if(!db.prepare("UPDATE gw_orders SET payment='paid' WHERE request_id=? AND source='instagram' AND payment='unpaid' AND stripe_session IS NULL").run(order.request_id).changes)
     throw trError(409,'transfer_not_pending','El pedido no está pendiente de transferencia.');
    const paid=map(get.get(order.request_id));
    inventory.capture(paid.request_id,paid.details.lines);
    inventory.settle(paid);
    if(inventory.state(paid.request_id)==='hold')throw trError(409,'inventory_unavailable','No hay insumos suficientes. Verifica el stock antes de liberar el pedido.');
    onApproved(paid.request_id);
   }
   db.prepare('INSERT INTO gw_transfer_decisions VALUES(?,?,?,?,?,?)')
    .run(order.request_id,decision.requestId,decision.fingerprint,decision.decision,decision.at,decision.note);
   db.prepare('UPDATE gw_transfer_review SET state=?,status=? WHERE order_id=?').run(JSON.stringify(next),next.status,order.request_id);
   const brief=state.folio.slice(0,8).toUpperCase();
   if(decision.decision==='approve')notify(row,decision.requestId,'Transferencia verificada. Confirmamos tu pedido '+brief+'.',now);
   else if (state.lastDecision?.decision!=='reject')notify(row,decision.requestId,'El abono del pedido '+brief+' aún no se ha reflejado. Tu pedido sigue pendiente. Si el pago sí salió, puedes reenviar el comprobante en este chat para que lo revisemos. No hagas otro pago.',now);
   return map(get.get(order.request_id));
  },
 };
 return {
  inventory,catalog,print,transfer,cashRegister:makeCashRegister(db),
  saveMenu(id,input){
   const current=catalog().find(p=>p.id===id);
   if(!current&&!input.create)return null;
   if(input.create&&(current||catalog().length>=60)||current&&current.revision!==input.revision)return false;
   const details=input.details;
   if(details&&current&&details.kind!==current.kind)return false;
   const detailChanged=details&&(!current||['title','description','tag','kind','hidden'].some(k=>current[k]!==details[k]));
   if(detailChanged)saveDetails.run(id,details.title,details.description,details.tag,details.kind,Number(details.hidden));
   if(!current||detailChanged||current.cents!==input.cents||current.paused!==input.paused)saveMenu.run(id,input.cents,input.paused?1:0);
   return catalog();
  },
  acceptCash(id,when){
   db.prepare('INSERT OR IGNORE INTO gw_web_cash_receipts VALUES(?,?)').run(id,when);
   return map(get.get(id));
  },
  put(input){
   if(input.stripe_mode==='live'){
    if(input.source!=='web'||input.payment!=='unpaid')throw new Error('Modo Stripe no válido para este pedido.');
    db.prepare("INSERT OR IGNORE INTO gw_orders (request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload,stripe_mode,stripe_private) VALUES(?,?,?,?,?,?,?,?,?,'live',?)")
     .run(input.request_id,input.fingerprint,input.folio,input.created,input.source,input.payment,input.fulfillment,input.total_minor,JSON.stringify(input.details),Number(input.stripe_private===true));
   }else insert.run(input.request_id,input.fingerprint,input.folio,input.created,input.source,input.payment,input.fulfillment,input.total_minor,JSON.stringify(input.details));
   return map(get.get(input.request_id));
  },
  get:id=>map(get.get(id)),folio:folio=>map(byFolio.get(folio)),
  list:()=>db.prepare(orderSelect+' ORDER BY created DESC LIMIT 100').all().map(map),
  ordersOpen:()=>db.prepare("SELECT val FROM gw_pilot_settings WHERE name='web_open'").get()?.val!==0,
  setOrdersOpen(open){db.prepare("INSERT INTO gw_pilot_settings(name,val) VALUES('web_open',?) ON CONFLICT(name) DO UPDATE SET val=excluded.val").run(open?1:0);},
  cashSalesRange(start,end){return db.prepare("SELECT count(*) AS sales,coalesce(sum(total_minor),0) AS totalCents FROM gw_orders WHERE source='pos' AND payment='cash' AND created>=? AND created<?").get(start,end);},

  promoOrder(code){
   const row=db.prepare('SELECT order_id FROM gw_public_promos WHERE code=?').get(code);
   return row?map(get.get(row.order_id)):null;
  },
  reservePromo(code,id){return db.prepare('INSERT OR IGNORE INTO gw_public_promos VALUES(?,?)').run(code,id).changes===1;},
  releasePromo(code,id){db.prepare('DELETE FROM gw_public_promos WHERE code=? AND order_id=?').run(code,id);},
  checkout(id,session){db.prepare('UPDATE gw_orders SET stripe_session=? WHERE request_id=? AND (stripe_session IS NULL OR stripe_session=?)').run(session,id,session);return map(get.get(id));},
  pay(id,session,amount){return db.prepare("UPDATE gw_orders SET payment='paid' WHERE request_id=? AND source='web' AND stripe_session=? AND total_minor=? AND payment='unpaid'").run(id,session,amount).changes;},
  fulfillmentStage(id,stage,when){db.prepare(`INSERT INTO gw_fulfillment VALUES (?,?,?)
   ON CONFLICT(order_id) DO UPDATE SET stage=excluded.stage,changed=excluded.changed`).run(id,stage,when);},
  checkoutStage(id,status){
   return db.prepare(`INSERT INTO gw_stripe_checkout_states VALUES(?,?)
    ON CONFLICT(order_id) DO UPDATE SET status=excluded.status
    WHERE gw_stripe_checkout_states.status='processing'`).run(id,status).changes;
  },
  bindPaymentIntent(id,intent){db.prepare('INSERT OR IGNORE INTO gw_stripe_payments VALUES(?,?)').run(id,intent);},
  getPaymentIntent(id){return db.prepare('SELECT intent FROM gw_stripe_payments WHERE order_id=?').get(id)?.intent;},
  findByPaymentIntent(intent){return map(db.prepare('SELECT gw_orders.* FROM gw_orders JOIN gw_stripe_payments ON request_id=order_id WHERE intent=?').get(intent));},
  refundRows(id){return db.prepare('SELECT * FROM gw_stripe_refunds WHERE order_id=? ORDER BY created DESC').all(id);},
  refundById(id){return db.prepare('SELECT * FROM gw_stripe_refunds WHERE id=?').get(id);},
  refundByProvider(id){return db.prepare('SELECT * FROM gw_stripe_refunds WHERE provider_id=?').get(id);},
  refundAdd(x){return db.prepare('INSERT INTO gw_stripe_refunds VALUES(?,?,?,?,?,?,?,?) RETURNING *').get(x.id,x.order_id,x.requested_minor,x.amount_minor,x.status,x.provider_id,x.created,x.event_time);},
  refundSave(id,provider,status,at){return db.prepare('UPDATE gw_stripe_refunds SET provider_id=?,status=?,event_time=? WHERE id=? RETURNING *').get(provider,status,at,id);},
  zTransaction(fn){db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x;}catch(e){db.exec('ROLLBACK');throw e;}},
  zRegister(event,observed){return db.prepare('INSERT OR IGNORE INTO gw_ig_seen VALUES(?,?)').run(event,observed).changes>0;},
  zDraft(k){const d=db.prepare('SELECT * FROM gw_ig_draft WHERE k=?').get(k);return d&&({...d,data:JSON.parse(d.data)});},
  zReplyWasSent(event){return typeof event==='string'&&db.prepare("SELECT 1 ok FROM gw_ig_outbox WHERE event=? AND status='sent'").get(event)?.ok===1;},
  zSaveDraft(k,token,sent,expires,data){db.prepare('INSERT INTO gw_ig_draft VALUES(?,?,?,?,?,NULL) ON CONFLICT(k) DO UPDATE SET token=excluded.token,sent=excluded.sent,expires=excluded.expires,data=excluded.data,folio=NULL').run(k,token,sent,expires,JSON.stringify(data));},
  zConfirm(k,folio,sent){db.prepare('UPDATE gw_ig_draft SET folio=?,sent=? WHERE k=?').run(folio,sent,k);},
  zQueue(event,account,conversation,reply,expires){db.prepare("INSERT INTO gw_ig_outbox VALUES(?,?,?,?,?,'pending')").run(event,account,conversation,reply,expires);},
  zTake(now,account=null,eventPrefix=null){
   db.prepare("UPDATE gw_ig_outbox SET status='expired',reply='' WHERE status='pending' AND expires<=?").run(now);
   return db.prepare("UPDATE gw_ig_outbox SET status='sending' WHERE event=(SELECT event FROM gw_ig_outbox WHERE status='pending' AND expires>? AND (? IS NULL OR account=?) AND (? IS NULL OR substr(event,1,length(?))=?) ORDER BY rowid LIMIT 1) RETURNING event,account,conversation,reply").get(now,account,account,eventPrefix,eventPrefix,eventPrefix);
  },
  zMark(event,status){db.prepare("UPDATE gw_ig_outbox SET status=?,reply='' WHERE event=?").run(status,event);},
  ok:()=>db.prepare('SELECT 1 ok').get().ok===1,
  close:()=>db.close()
 };
}

