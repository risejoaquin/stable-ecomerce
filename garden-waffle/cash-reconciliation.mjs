import { validRequestId } from './domain.mjs';
import { sonoraCashDay } from './cash-report.mjs';

const maxAmount=1_000_000_000;
const historyLimit=50;
const fail=(status,message,code)=>Object.assign(new Error(message),{status,code});
const amount=x=>Number.isSafeInteger(x)&&x>=0&&x<=maxAmount;
const normalizedId=x=>validRequestId(x)?x.toLowerCase():null;

export const cashReconciliationSchema=`
 CREATE TABLE IF NOT EXISTS gw_cash_shifts (
  id TEXT PRIMARY KEY,
  business_date TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  opening_minor INTEGER NOT NULL CHECK(opening_minor BETWEEN 0 AND 1000000000),
  closed_at TEXT,
  close_request TEXT UNIQUE,
  sales_minor INTEGER CHECK(sales_minor>=0),
  counted_minor INTEGER CHECK(counted_minor BETWEEN 0 AND 1000000000),
  note TEXT,
  CHECK(
   (closed_at IS NULL AND close_request IS NULL AND sales_minor IS NULL AND counted_minor IS NULL AND note IS NULL)
   OR
   (closed_at IS NOT NULL AND close_request IS NOT NULL AND sales_minor IS NOT NULL AND counted_minor IS NOT NULL AND note IS NOT NULL)
  )
 );
 CREATE UNIQUE INDEX IF NOT EXISTS gw_cash_shifts_one_open ON gw_cash_shifts((1)) WHERE closed_at IS NULL;
 CREATE TABLE IF NOT EXISTS gw_cash_shift_sales (
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
  shift_id TEXT NOT NULL REFERENCES gw_cash_shifts(id),
  sales_minor INTEGER NOT NULL CHECK(sales_minor>=0)
 );
 CREATE INDEX IF NOT EXISTS gw_cash_shift_sales_lookup ON gw_cash_shift_sales(shift_id);
`;

export function makeCashRegister(db){
 const byId=db.prepare('SELECT rowid,* FROM gw_cash_shifts WHERE id=?');
 const byClose=db.prepare('SELECT * FROM gw_cash_shifts WHERE close_request=?');
 const current=db.prepare('SELECT * FROM gw_cash_shifts WHERE closed_at IS NULL');
 const add=db.prepare('INSERT INTO gw_cash_shifts (id,business_date,opened_at,opening_minor) VALUES(?,?,?,?)');
 const closeShift=db.prepare(`UPDATE gw_cash_shifts SET closed_at=?,close_request=?,sales_minor=?,counted_minor=?,note=?
                             WHERE id=? AND closed_at IS NULL`);
 const range=db.prepare('SELECT * FROM gw_cash_shifts WHERE closed_at IS NOT NULL AND rowid<? ORDER BY rowid DESC LIMIT ?');
 const latest=db.prepare('SELECT * FROM gw_cash_shifts WHERE closed_at IS NOT NULL ORDER BY rowid DESC LIMIT ?');
 const salesTotal=db.prepare('SELECT coalesce(sum(sales_minor),0) AS sales FROM gw_cash_shift_sales WHERE shift_id=?');
 // Called only inside the same write transaction as a new POS sale and inventory settlement.
 // The row-key and source filter prevent recounting retries or including Stripe or Instagram.
 const link=db.prepare(`INSERT INTO gw_cash_shift_sales (order_id,shift_id,sales_minor)
   SELECT o.request_id,s.id,o.total_minor FROM gw_orders o,gw_cash_shifts s
   WHERE o.request_id=? AND o.source='pos' AND o.payment='cash' AND s.closed_at IS NULL
   ON CONFLICT(order_id) DO NOTHING`);
 function view(shift){
  if(!shift)return null;
  const salesCents=shift.sales_minor??salesTotal.get(shift.id).sales;
  const out={id:shift.id,date:shift.business_date,openedAt:shift.opened_at,openingCents:shift.opening_minor,
   salesCents,expectedCents:shift.opening_minor+salesCents};
  if(shift.closed_at!==null){
   Object.assign(out,{closedAt:shift.closed_at,countedCents:shift.counted_minor,
    differenceCents:shift.counted_minor-out.expectedCents,note:shift.note});
  }
  return out;
 }
 function dto(instant=Date.now(),before=null){
  const {date,timezone}=sonoraCashDay(instant);
  let rows;
  if(before!==null){
   const id=normalizedId(before),cursor=id&&byId.get(id);
   if(!cursor||cursor.closed_at===null)throw fail(400,'Cursor del historial de caja no válido.');
   rows=range.all(cursor.rowid,historyLimit+1);
  }else rows=latest.all(historyLimit+1);
  const history=rows.slice(0,historyLimit).map(view);
  return {date,timezone,active:view(current.get()),history,nextCursor:rows.length>historyLimit?history.at(-1).id:null};
 }
 function open({requestId,openingCents}={},instant=Date.now()){
  const id=normalizedId(requestId);
  if(!id||!amount(openingCents))throw fail(400,'Indica un fondo de caja en centavos enteros no negativos.');
  const existing=byId.get(id);
  if(existing){
   if(existing.opening_minor!==openingCents)throw fail(409,'El identificador ya corresponde a otra apertura.','cash_request_conflict');
   return dto(instant);
  }
  if(byClose.get(id))throw fail(409,'El identificador ya corresponde a un cierre.','cash_request_conflict');
  if(current.get())throw fail(409,'Ya hay un corte abierto. Ciérralo antes de iniciar otro.','cash_already_open');
  add.run(id,sonoraCashDay(instant).date,new Date(instant).toISOString(),openingCents);
  return dto(instant);
 }
 function close({requestId,shiftId,countedCents,note='',expectedCents}={},instant=Date.now()){
  const id=normalizedId(requestId),target=normalizedId(shiftId);
  if(!id||!target||!amount(countedCents)||typeof note!=='string'||
     (expectedCents!==undefined&&(!Number.isSafeInteger(expectedCents)||expectedCents<0)))throw fail(400,'Indica el corte y el efectivo contado en centavos enteros no negativos.');
  const reason=note.trim().replace(/\s+/g,' ');
  if(reason.length>160)throw fail(400,'La nota del corte no puede exceder 160 caracteres.');
  const prior=byClose.get(id);
  if(prior){
   if(prior.id!==target||prior.counted_minor!==countedCents||prior.note!==reason)throw fail(409,'El identificador ya corresponde a otro cierre.','cash_request_conflict');
   return dto(instant);
  }
  if(byId.get(id))throw fail(409,'El identificador ya corresponde a una apertura.','cash_request_conflict');
  const shift=current.get();
  if(!shift||shift.id!==target)throw fail(409,'Este corte ya no está abierto. Actualiza la caja.','cash_not_open');
  const sales=salesTotal.get(shift.id).sales,expected=shift.opening_minor+sales;
  if(expectedCents!==undefined&&expectedCents!==expected)throw fail(409,'Cambió el efectivo esperado. Actualiza el corte antes de guardar.','cash_changed');
  const closedAt=new Date(Math.max(instant,Date.parse(shift.opened_at))).toISOString();
  closeShift.run(closedAt,id,sales,countedCents,reason,shift.id);
  return dto(instant);
 }
 return {dto,open,close,capture:requestId=>link.run(requestId).changes};
}
