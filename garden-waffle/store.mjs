import {DatabaseSync} from 'node:sqlite';
import {dirname} from 'node:path';
import {mkdirSync} from 'node:fs';
export function openStore(path){
 if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
 const db=new DatabaseSync(path);
 db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS gw_orders(
  request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, folio TEXT UNIQUE NOT NULL,
  created TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('web','pos','instagram')),
  payment TEXT NOT NULL CHECK(payment IN ('unpaid','paid','cash')),
  fulfillment TEXT NOT NULL, total_minor INTEGER NOT NULL,
  payload TEXT NOT NULL, stripe_session TEXT UNIQUE

 );
 CREATE TABLE IF NOT EXISTS gw_ig_seen(event TEXT PRIMARY KEY, observed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS gw_ig_draft(k TEXT PRIMARY KEY,token TEXT NOT NULL,sent INTEGER NOT NULL,expires INTEGER NOT NULL,data TEXT NOT NULL,folio TEXT);
 CREATE TABLE IF NOT EXISTS gw_ig_outbox(event TEXT PRIMARY KEY,account TEXT NOT NULL,conversation TEXT NOT NULL,reply TEXT NOT NULL,expires INTEGER NOT NULL,status TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS gw_ig_outbox_status ON gw_ig_outbox(status,expires);
 `);
 const insert=db.prepare('INSERT OR IGNORE INTO gw_orders (request_id,fingerprint,folio,created,source,payment,fulfillment,total_minor,payload) VALUES(?,?,?,?,?,?,?,?,?)');
 const get=db.prepare('SELECT * FROM gw_orders WHERE request_id=?');
 const byFolio=db.prepare('SELECT * FROM gw_orders WHERE folio=?');
 const map=x=>x&&({...x,details:JSON.parse(x.payload)});
 return {
  put(input){insert.run(input.request_id,input.fingerprint,input.folio,input.created,input.source,input.payment,input.fulfillment,input.total_minor,JSON.stringify(input.details));return map(get.get(input.request_id));},
  get:id=>map(get.get(id)),folio:folio=>map(byFolio.get(folio)),
  list:()=>db.prepare('SELECT * FROM gw_orders ORDER BY created DESC LIMIT 100').all().map(map),
  checkout(id,session){db.prepare('UPDATE gw_orders SET stripe_session=? WHERE request_id=? AND (stripe_session IS NULL OR stripe_session=?)').run(session,id,session);return map(get.get(id));},
  pay(id,session,amount){return db.prepare("UPDATE gw_orders SET payment='paid' WHERE request_id=? AND source='web' AND stripe_session=? AND total_minor=? AND payment='unpaid'").run(id,session,amount).changes;},
  zTransaction(fn){db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x;}catch(e){db.exec('ROLLBACK');throw e;}},
  zRegister(event,observed){return db.prepare('INSERT OR IGNORE INTO gw_ig_seen VALUES(?,?)').run(event,observed).changes>0;},
  zDraft(k){const d=db.prepare('SELECT * FROM gw_ig_draft WHERE k=?').get(k);return d&&({...d,data:JSON.parse(d.data)});},
  zSaveDraft(k,token,sent,expires,data){db.prepare('INSERT INTO gw_ig_draft VALUES(?,?,?,?,?,NULL) ON CONFLICT(k) DO UPDATE SET token=excluded.token,sent=excluded.sent,expires=excluded.expires,data=excluded.data,folio=NULL').run(k,token,sent,expires,JSON.stringify(data));},
  zConfirm(k,folio,sent){db.prepare('UPDATE gw_ig_draft SET folio=?,sent=? WHERE k=?').run(folio,sent,k);},
  zQueue(event,account,conversation,reply,expires){db.prepare("INSERT INTO gw_ig_outbox VALUES(?,?,?,?,?,'pending')").run(event,account,conversation,reply,expires);},
  zTake(now){
   db.prepare("UPDATE gw_ig_outbox SET status='expired',reply='' WHERE status='pending' AND expires<=?").run(now);
   return db.prepare("UPDATE gw_ig_outbox SET status='sending' WHERE event=(SELECT event FROM gw_ig_outbox WHERE status='pending' AND expires>? ORDER BY rowid LIMIT 1) RETURNING event,account,conversation,reply").get(now);
  },
  zMark(event,status){db.prepare("UPDATE gw_ig_outbox SET status=?,reply='' WHERE event=?").run(status,event);},
  ok:()=>db.prepare('SELECT 1 ok').get().ok===1,
  close:()=>db.close()
 };
}
