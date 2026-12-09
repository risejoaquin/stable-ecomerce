import {DatabaseSync} from 'node:sqlite';
import {dirname} from 'node:path';
import {mkdirSync,openSync,closeSync,fsyncSync,lstatSync,unlinkSync,renameSync} from 'node:fs';
import {catalog as baseCatalog} from './domain.mjs';
import {kitchenPrintSchema,makeKitchenPrint} from './kitchen-print.mjs';
import {inventorySchema,makeInventory} from './inventory.mjs';
import {cashReconciliationSchema,makeCashRegister} from './cash-reconciliation.mjs';
const ordersDefinition=name=>`CREATE TABLE ${name}(
  request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, folio TEXT UNIQUE NOT NULL,
  created TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('web','pos','instagram','whatsapp')),
  payment TEXT NOT NULL CHECK(payment IN ('unpaid','paid','cash')),
  fulfillment TEXT NOT NULL, total_minor INTEGER NOT NULL,
  payload TEXT NOT NULL, stripe_session TEXT UNIQUE
 );`;
function fsyncPath(path){
 const fd=openSync(path,'r');try{fsyncSync(fd);}finally{closeSync(fd);}
}
function backupBeforeWhatsAppMigration(db){
 const live=db.location();
 if(!live)return; // In-memory test databases have no file to preserve.
 const backup=live+'.pre-wa-v1.sqlite',pending=backup+'.part';
 let ownsPending=false;
 try{
  const leftover=lstatSync(pending,{throwIfNoEntry:false});
  if(leftover){
   if(!leftover.isFile()||leftover.isSymbolicLink())throw Error('El destino temporal de la copia no es un archivo normal.');
   unlinkSync(pending);
  }
  const fd=openSync(pending,'wx',0o600);ownsPending=true;closeSync(fd);
  db.prepare('VACUUM INTO ?').run(pending);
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
  throw new Error('No se pudo asegurar la copia SQLite previa a WhatsApp. La migración no se inició.',{cause});
 }
}
function migrateWhatsAppSource(db){
 const old=db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='gw_orders'").get();
 if(!old||old.sql.includes("'whatsapp'"))return;
 backupBeforeWhatsAppMigration(db);
 // Rebuild only the parent table; existing references continue to point at gw_orders.
 db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
 try {
  db.exec(ordersDefinition('gw_orders_wa_next')+`
   INSERT INTO gw_orders_wa_next (request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload,stripe_session)
   SELECT request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload,stripe_session FROM gw_orders;
   DROP TABLE gw_orders;
   ALTER TABLE gw_orders_wa_next RENAME TO gw_orders;
  `);
  if(db.prepare('PRAGMA foreign_key_check').get())throw new Error('No se pudo verificar la migración de pedidos.');
  db.exec('COMMIT');
 } catch(error){db.exec('ROLLBACK');throw error;}
 finally{db.exec('PRAGMA foreign_keys=ON');}
}
export function openStore(path){
 if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
 const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
 try{migrateWhatsAppSource(db);}catch(error){db.close();throw error;}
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
  for(const row of detailRows.all()){
   const {sku:id,title,description,tag,kind,hidden}=row;
   catalog.set(id,{...catalog.get(id),id,name:title,title,description,tag,kind,hidden:!!hidden,color:catalog.get(id)?.color??'berry'});
  }
  return [...catalog.values()];
 };
 const inventory=makeInventory(db,allProducts);
 const catalog=()=>allProducts().map(p=>{
  const row=options.get(p.id),stock=inventory.availability(p.id),paused=row?.paused===1;
  return {...p,cents:row?.cents??p.cents,paused,available:paused||p.hidden?0:stock,revision:row?.revision??0};
 });
 return {
  inventory,catalog,print:makeKitchenPrint(db),cashRegister:makeCashRegister(db),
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
  put(input){insert.run(input.request_id,input.fingerprint,input.folio,input.created,input.source,input.payment,input.fulfillment,input.total_minor,JSON.stringify(input.details));return map(get.get(input.request_id));},
  get:id=>map(get.get(id)),folio:folio=>map(byFolio.get(folio)),
  list:()=>db.prepare(orderSelect+' ORDER BY created DESC LIMIT 100').all().map(map),
  ordersOpen:()=>db.prepare("SELECT val FROM gw_pilot_settings WHERE name='web_open'").get()?.val!==0,
  setOrdersOpen(open){db.prepare("INSERT INTO gw_pilot_settings(name,val) VALUES('web_open',?) ON CONFLICT(name) DO UPDATE SET val=excluded.val").run(open?1:0);},
  cashSalesRange(start,end){return db.prepare("SELECT count(*) AS sales,coalesce(sum(total_minor),0) AS totalCents FROM gw_orders WHERE source='pos' AND payment='cash' AND created>=? AND created<?").get(start,end);},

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
