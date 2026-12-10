import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {kitchenPrintSchema} from '../kitchen-print.mjs';

const suffix='.pre-stripe-mode-v1.sqlite';
const cols=db=>db.prepare('PRAGMA table_info(gw_orders)').all().map(c=>c.name);
function legacy(t,{partial=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'gw-stripe-migrate-')),path=join(dir,'garden.sqlite'),requestId=randomUUID(),folio=randomUUID();
 const db=new DatabaseSync(path),created=new Date().toISOString(),session=partial?'cs_live_private_legacy':'cs_test_legacy';
 db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
  CREATE TABLE gw_orders(
   request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, folio TEXT UNIQUE NOT NULL,
   created TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('web','pos','instagram','whatsapp')),
   payment TEXT NOT NULL CHECK(payment IN ('unpaid','paid','cash')),
   fulfillment TEXT NOT NULL,total_minor INTEGER NOT NULL,payload TEXT NOT NULL,stripe_session TEXT UNIQUE
   ${partial?",stripe_mode TEXT NOT NULL DEFAULT 'test'":''});
  CREATE TABLE gw_fulfillment(order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),stage TEXT NOT NULL,changed TEXT NOT NULL);
  ${kitchenPrintSchema}`);
 db.prepare('INSERT INTO gw_orders VALUES(?,?,?,?,?,?,?,?,?,?'+(partial?',?':'')+')').run(
  requestId,'legacy',folio,created,'web','paid','pickup',9500,'{"lines":[]}',session,...(partial?['live']:[]));
 db.prepare("INSERT INTO gw_fulfillment VALUES(?,'preparing',?)").run(requestId,created);
 db.prepare("INSERT INTO gw_kitchen_print_jobs(order_id,state,created) VALUES(?,'spooled',?)").run(requestId,Date.now());
 // Keep the legacy connection open so the migration must capture committed data from the WAL, not just the DB file.
 t.after(()=>{try{db.close();}finally{rmSync(dir,{recursive:true,force:true});}});
 return {path,requestId,folio,session};
}

test('SQLite Stripe migra en disco con copia previa verificada, historial y arranque idempotente',t=>{
 const f=legacy(t);
 const migrated=openStore(f.path);
 try{
  const order=migrated.folio(f.folio);
  assert.equal(order.stripe_mode,'test');assert.equal(order.stripe_private,0);assert.equal(order.stripe_session,f.session);
  assert.equal(order.fulfillment_stage,'preparing');assert.equal(order.total_minor,9500);
  assert.equal(migrated.print.state(f.requestId,Date.now()),'spooled');
  migrated.put({request_id:randomUUID(),folio:randomUUID(),fingerprint:'new',source:'web',payment:'unpaid',created:new Date().toISOString(),
   fulfillment:'pickup',total_minor:9500,details:{lines:[]},stripe_mode:'live'});
 }finally{migrated.close();}
 const reopened=openStore(f.path);
 try{assert.equal(reopened.list().length,2);}finally{reopened.close();}
 const backup=new DatabaseSync(f.path+suffix,{readOnly:true});
 try{
  assert.equal(backup.prepare('PRAGMA quick_check').get().quick_check,'ok');
  assert.equal(backup.prepare('SELECT count(*) n FROM gw_orders').get().n,1);
  assert.equal(backup.prepare('SELECT stripe_session FROM gw_orders').get().stripe_session,f.session);
  assert.ok(!cols(backup).includes('stripe_mode')&&!cols(backup).includes('stripe_private'));
  assert.equal(backup.prepare('SELECT state FROM gw_kitchen_print_jobs').get().state,'spooled');
 }finally{backup.close();}
 assert.equal(existsSync(f.path+suffix+'.part'),false);
});

test('SQLite Stripe aborta si no puede publicar copia: ambas columnas y pedidos permanecen intactos',t=>{
 const f=legacy(t);
 mkdirSync(f.path+suffix);
 assert.throws(()=>openStore(f.path),/previa a los entornos Stripe.*La migración no se inició/);
 assert.equal(existsSync(f.path+suffix+'.part'),false);
 const db=new DatabaseSync(f.path,{readOnly:true});
 try{
  assert.ok(!cols(db).includes('stripe_mode')&&!cols(db).includes('stripe_private'));
  assert.equal(db.prepare('SELECT total_minor FROM gw_orders').get().total_minor,9500);
  assert.equal(db.prepare('SELECT stripe_session FROM gw_orders').get().stripe_session,f.session);
 }finally{db.close();}
});

test('SQLite Stripe conserva como privado el live antiguo de un esquema parcial',t=>{
 const f=legacy(t,{partial:true}),db=openStore(f.path);
 try{assert.equal(db.folio(f.folio).stripe_mode,'live');assert.equal(db.folio(f.folio).stripe_private,1);}
 finally{db.close();}
 const backup=new DatabaseSync(f.path+suffix,{readOnly:true});
 try{assert.ok(cols(backup).includes('stripe_mode'));assert.ok(!cols(backup).includes('stripe_private'));}
 finally{backup.close();}
});

test('SQLite Stripe revierte el primer ALTER si el segundo falla después de respaldar',t=>{
 const f=legacy(t),fixture=new DatabaseSync(f.path);
 // Inject a case-variant invalid legacy schema to make SQLite reject the second ALTER.
 try{fixture.exec('ALTER TABLE gw_orders ADD COLUMN STRIPE_PRIVATE TEXT');}
 finally{fixture.close();}
 assert.throws(()=>openStore(f.path),/duplicate column name: stripe_private/i);
 const db=new DatabaseSync(f.path,{readOnly:true});
 try{
  assert.ok(!cols(db).includes('stripe_mode'));
  assert.ok(cols(db).includes('STRIPE_PRIVATE'));
  assert.equal(db.prepare('SELECT stripe_session FROM gw_orders').get().stripe_session,f.session);
 }finally{db.close();}
 assert.equal(existsSync(f.path+suffix),true);
});
