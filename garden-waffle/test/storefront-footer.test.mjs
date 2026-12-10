import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';

test('el pie de tienda lleva al menú, mapa, ayuda y privacidad; favicon servido en los tres formatos',async t=>{
 const db=openStore(':memory:');
 const app=makeServer({db,pickupAddress:'Punto ficticio de recogida, Empalme'});
 await new Promise(ok=>app.listen(0,'127.0.0.1',ok));
 t.after(async()=>{await new Promise(ok=>app.close(ok));db.close();});
 const base='http://127.0.0.1:'+app.address().port;
 const get=p=>fetch(base+p);
 const home=await (await get('/')).text();
 const caja=await (await get('/caja')).text();
 assert.match(caja,/<body data-page="pos" id="inicio">/);
 const foot=home.match(/<footer[^>]+id="pie-de-pagina"[\s\S]+?<\/footer>/)?.[0];
 assert.ok(foot);
 for(const href of ['#menu','#carrito','#recoger','https://www.instagram.com/garden_waffles/','/informacion#pedidos','/informacion#ayuda','/informacion#privacidad','#inicio'])
  assert.ok(foot.includes('href="'+href+'"'),href);
 assert.equal(foot.includes('href="/caja"'),false);
 const info=await get('/informacion');
 assert.equal(info.status,200);assert.equal(info.headers.get('cache-control'),'no-store');
 const html=await info.text();
 for(const id of ['pedidos','ayuda','privacidad'])assert.ok(html.includes('id="'+id+'"'));
 for(const [route,type,magic] of [['/brand/favicon.svg','image/svg+xml','<svg'],['/favicon.ico','image/x-icon','000001000300'],['/brand/apple-touch-icon.png','image/png','89504e470d0a1a0a']]){
  const r=await get(route);assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),type);
  const content=Buffer.from(await r.arrayBuffer());
  assert.ok(type.endsWith('svg+xml')?content.toString().startsWith(magic):content.toString('hex').startsWith(magic));
  for(const page of [home,caja,html])assert.ok(page.includes('href="'+route+'"'));
 }
});
