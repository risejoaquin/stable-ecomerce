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
 );`);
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
  ok:()=>db.prepare('SELECT 1 ok').get().ok===1,
  close:()=>db.close()
 };
}
