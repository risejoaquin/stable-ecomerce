import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';
import {checkPilot} from '../scripts/check-pilot.mjs';
import {createServer} from 'node:http';

test('el cotejo de despliegue verifica la app local sin solicitar autenticación ni tocar ventas',async t=>{
 const db=openStore(':memory:'),app=makeServer({db,operatorKey:'fixture-operator-key-for-smoke',pickupAddress:'Punto ficticio'});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>app.close(r));db.close();});
 const result=await checkPilot('http://127.0.0.1:'+app.address().port);
 assert.deepEqual(result,{ok:true,products:2,ordersOpen:true,stripeTestReady:false,pickupConfigured:true,mapConfigured:false,protectedViews:3,matchingAssets:2});
 assert.deepEqual(db.list(),[]);
 await assert.rejects(checkPilot('https://pilot.example/caja'),/sin ruta ni credenciales/);
 await assert.rejects(checkPilot('https://usr:secret@pilot.example/'),/sin ruta ni credenciales/);
});
test('el cotejo rechaza una interfaz obsoleta aunque la salud responda',async t=>{
 const app=createServer((req,res)=>{
  assert.equal(req.method,'GET');
  if(req.url.startsWith('/api/operators/')){res.writeHead(401).end();return;}
  if(req.url==='/healthz'){res.end('{"ok":true}');return;}
  if(req.url==='/api/catalog'){res.end('{"demo":true,"catalog":[{}]}');return;}
  if(req.url==='/caja'){res.end('data-page="pos" id="view-menu" id="view-cash-register" id="print-calibration"');return;}
  res.end('artefacto obsoleto');
 });
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>app.close(r)));
 await assert.rejects(checkPilot('http://127.0.0.1:'+app.address().port),/app\.mjs no coincide/);
});
