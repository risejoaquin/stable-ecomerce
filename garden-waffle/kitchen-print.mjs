import {randomUUID} from 'node:crypto';

export const kitchenPrintSchema = `
 CREATE TABLE IF NOT EXISTS gw_kitchen_print_jobs(
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
  state TEXT NOT NULL CHECK(state IN ('queued','sending','spooled','review','manual')),
  created INTEGER NOT NULL,
  lease TEXT, deadline INTEGER
 );
 CREATE INDEX IF NOT EXISTS gw_kitchen_print_pending ON gw_kitchen_print_jobs(state,created);
`;
const leaseMs=120_000;
const freshMs=30*60_000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function display(value,max=120){
 return String(value??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,max);
}

const ticketItem=line=>[line.quantity+' x '+display(line.name),...(line.toppings??[]).map(t=>'  + '+display(t.name))];

export function makeKitchenPrint(db){
 const orderStatus=db.prepare('SELECT state,created,deadline FROM gw_kitchen_print_jobs WHERE order_id=?');
 const readState=(id,now)=>{
  const row=orderStatus.get(id);
  if(!row)return null;
  if(row.state==='queued'&&row.created<=now-freshMs||row.state==='sending'&&row.deadline<=now)return 'review';
  return row.state;
 };
 const monitorRows=db.prepare(`SELECT j.state,j.created,j.deadline FROM gw_kitchen_print_jobs j
   JOIN gw_orders o ON o.request_id=j.order_id
   LEFT JOIN gw_fulfillment f ON f.order_id=o.request_id
   WHERE j.state IN ('queued','sending','review') AND o.stripe_private=0
    AND (f.stage IS NULL OR f.stage<>'completed') AND (?=1 OR o.source<>'instagram')
    AND (o.source<>'web' OR o.payment='cash' OR o.stripe_mode=?)`);
 const mark=db.prepare('UPDATE gw_kitchen_print_jobs SET state=? WHERE order_id=?');
 return {
  enqueue(id,now){db.prepare("INSERT OR IGNORE INTO gw_kitchen_print_jobs(order_id,state,created) VALUES(?,'queued',?)").run(id,now);},
  state:readState,
  monitor(now,{allowInstagram=false,stripeMode='test'}={}){
   let pending=0,review=0;
   for(const job of monitorRows.all(Number(allowInstagram),stripeMode)){
    if(job.state==='review'||job.state==='queued'&&job.created<=now-freshMs||job.state==='sending'&&job.deadline<=now)review++;
    else pending++;
   }
   return {pending,review};
  },
  reserveManual(id,now){
   const state=readState(id,now);
   if(state==='sending')return {blocked:true,state};
   if(state==='queued'||state==='review')mark.run('manual',id);
   return {blocked:false,state};
  },
  claim(now,eligible,{allowInstagram=true}={}){
   db.prepare(`UPDATE gw_kitchen_print_jobs SET state='review'
    WHERE (state='sending' AND deadline<=?) OR (state='queued' AND created<=?)`).run(now,now-freshMs);
   const next=db.prepare(`SELECT j.order_id,o.folio,o.fulfillment,o.source,o.payment,o.total_minor,o.payload,o.stripe_mode,o.stripe_private
    FROM gw_kitchen_print_jobs j JOIN gw_orders o ON o.request_id=j.order_id
    WHERE j.state='queued' AND (?=1 OR o.source<>'instagram') ORDER BY j.created,j.rowid LIMIT 50`).all(allowInstagram?1:0);
   for(const row of next){
    const lease=randomUUID();
    if(!eligible(row.order_id)){mark.run('review',row.order_id);continue;}
    const data=JSON.parse(row.payload);
    db.prepare("UPDATE gw_kitchen_print_jobs SET state='sending',lease=?,deadline=? WHERE order_id=?").run(lease,now+leaseMs,row.order_id);
    const folio='Folio: '+row.folio.slice(0,8).toUpperCase();
    const money=cents=>'$'+(cents/100).toFixed(2);
    const lines=row.source==='pos'?[
     'Garden Waffles','TICKET DE MOSTRADOR','SIN VALIDEZ FISCAL',folio,
     ...data.lines.flatMap(l=>[...ticketItem(l),money(l.unit*l.quantity)]),
     'Total: '+money(row.total_minor),'Efectivo: '+money(data.cash),'Cambio: '+money(data.change)
    ]:[
     'Garden Waffles',...(['whatsapp','instagram'].includes(row.source)?['COMANDA PRUEBA · '+row.source.toUpperCase(),'NO PREPARAR',row.payment==='paid'&&data.paymentMethod==='transfer'?'Transferencia confirmada: '+money(row.total_minor):'Efectivo por cobrar: '+money(row.total_minor)]:row.payment==='cash'?['COMANDA · PAGO EN EFECTIVO','Cobrar: '+money(row.total_minor)]:row.stripe_mode==='live'&&row.stripe_private===0&&row.payment==='paid'?['COMANDA · PAGO CONFIRMADO','Stripe: '+money(row.total_minor)]:['COMANDA SIMULADA','NO PREPARAR']),folio,
     row.fulfillment==='delivery'?'ENTREGA A DOMICILIO':'RECOGER',
     ...data.lines.flatMap(ticketItem)
    ];
    return {folio:row.folio,lease,lines};
   }
   return null;
  },
  finish(folio,lease,result,now){
   if(!uuid.test(folio)||!uuid.test(lease)||!['spooled','review'].includes(result))return false;
   const row=db.prepare(`SELECT j.* FROM gw_kitchen_print_jobs j JOIN gw_orders o ON o.request_id=j.order_id
    WHERE o.folio=? AND j.lease=?`).get(folio,lease);
   if(!row)return false;
   if(row.state===result)return true;
   // A late spooler response after a manual fallback cannot overwrite that decision.
   if((row.state==='sending'||row.state==='review')&&result==='spooled'){
    mark.run('spooled',row.order_id);return true;
   }
   if(row.state==='sending'){mark.run(row.deadline<=now?'review':result,row.order_id);return true;}
   return false;
  }
 };
}

