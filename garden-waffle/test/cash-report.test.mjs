import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sonoraCashDay} from '../cash-report.mjs';
import {openStore} from '../store.mjs';
test('efectivo del día usa medianoche de Sonora y no la del servidor',()=>{
 assert.deepEqual(sonoraCashDay('2026-12-07T06:59:59Z'),{date:'2026-12-06',timezone:'America/Hermosillo',start:'2026-12-06T07:00:00.000Z',end:'2026-12-07T07:00:00.000Z'});
 assert.equal(sonoraCashDay('2026-12-07T07:00:00Z').date,'2026-12-07');
});
test('efectivo del día suma solo mostrador, no Stripe ni efectivo entregado como cambio',()=>{
 const db=openStore(':memory:');
 try{
  const add=(n,source,payment,created)=>db.put({request_id:'id'+n,folio:'folio'+n,fingerprint:'test',source,payment,created,fulfillment:'pickup',total_minor:9500,details:{cash:20000,change:10500}});
  add(1,'pos','cash','2026-12-07T06:59:59.999Z');
  add(2,'pos','cash','2026-12-07T07:00:00.000Z');
  add(3,'web','paid','2026-12-07T18:00:00.000Z');
  add(4,'pos','cash','2026-12-08T06:59:59.999Z');
  add(5,'pos','cash','2026-12-08T07:00:00.000Z');
  const {start,end}=sonoraCashDay('2026-12-07T14:00:00Z');
  const row=db.cashSalesRange(start,end);
  assert.equal(row.sales,2);assert.equal(row.totalCents,19000);
 }finally{db.close();}
});
