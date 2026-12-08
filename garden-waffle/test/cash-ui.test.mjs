import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {catalog} from '../domain.mjs';

class Element {
 constructor(tag='div'){this.tagName=tag;this.handlers=new Map();this.children=[];this.value='';this.textContent='';this.hidden=false;}
 append(...nodes){this.children.push(...nodes);if(this.tagName==='select'&&!this.value)this.value=nodes.find(n=>n.tagName==='option')?.value??'';}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}
 addEventListener(type,handler){this.handlers.set(type,handler);}
 setAttribute(name,value){this[name]=value;}
 removeAttribute(name){delete this[name];}
 focus(){this.focused=true;}
 async fire(type){return this.handlers.get(type)?.({currentTarget:this,preventDefault(){}});}
 text(){return [this.textContent,...this.children.flatMap(node=>node.text())].filter(Boolean).join(' ').split(' ');}
}
const date='2026-12-07';
const openedAt='2026-12-07T12:00:00.000Z',closedAt='2026-12-07T16:00:00.000Z';
const active=(id,openingCents,salesCents)=>({id,date,openedAt,openingCents,salesCents,expectedCents:openingCents+salesCents});
const snapshot=(active,history=[])=>({date,timezone:'America/Hermosillo',active,history});
const closed=(shift,countedCents,note)=>({...shift,closedAt,countedCents,differenceCents:countedCents-shift.expectedCents,note});
const turn=()=>new Promise(setImmediate);
async function setup(read){
 const [html,js]=await Promise.all(['index.html','app.mjs'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id),calls=[];
 const document={body:{dataset:{page:'pos'}},getElementById:get,createElement:tag=>new Element(tag)};
 const fetch=async(path,options)=>{
  const payload=options.body?JSON.parse(options.body):null;
  calls.push({path,method:options.method,payload});
  const data=path==='/api/catalog'?{catalog,stripe:true}:
   path==='/api/operators/session'?{authenticated:true}:
   path==='/api/operators/orders'?{orders:[]}:
   path==='/api/operators/cash-summary'?{totalCents:12000,sales:2}:
   path==='/api/operators/shop'?{ordersOpen:true}:
   path==='/api/operators/logout'?{ok:true}:
   await read(path,payload);
  if(data?.failure)return {ok:false,status:data.failure,json:async()=>({error:data.error,code:data.code})};
  return {ok:true,json:async()=>data};
 };
 await runInNewContext('(async()=>{"use strict";\n'+js+'\n})()',{document,window:{addEventListener(){}},fetch,location:{search:''},URL,URLSearchParams,crypto:{randomUUID}},{filename:'public/app.mjs'});
 await turn();
 async function enter(){await get('view-cash-register').fire('click');await turn();}
 async function type(id,value){get(id).value=value;await get(id).fire('input');}
 return {get,calls,enter,type};
}

test('Corte de caja abre un turno, muestra efectivo esperado y registra faltante con nota sin tocar el total de hoy',async()=>{
 let current=snapshot(null);
 const id=randomUUID();
 const ui=await setup((path,p)=>{
  if(path==='/api/operators/cash-register')return current;
  if(path.endsWith('/open')){
   assert.match(p.requestId,/^[a-f0-9-]{36}$/);assert.equal(p.openingCents,10000);
   return current=snapshot(active(id,p.openingCents,9500));
  }
  if(path.endsWith('/close')){
   assert.equal(p.shiftId,id);assert.equal(p.expectedCents,19500);assert.equal(p.countedCents,18025);assert.equal(p.note,'Faltaron monedas.');
   return current=snapshot(null,[closed(current.active,p.countedCents,p.note)]);
  }
  throw Error('Ruta inesperada: '+path);
 });
 assert.match(ui.get('cash-today').textContent,/\$120\.00 · 2 ventas/);
 assert.equal(ui.get('panel-pos').hidden,false);
 await ui.enter();
 assert.equal(ui.get('view-cash-register')['aria-pressed'],'true');
 assert.equal(ui.get('panel-pos').hidden,true);assert.equal(ui.get('cash-register').hidden,false);
 assert.equal(ui.get('cash-open-form').hidden,false);assert.equal(ui.get('cash-open-submit').disabled,true);
 await ui.type('cash-opening','100.001');assert.equal(ui.get('cash-open-submit').disabled,true);
 await ui.type('cash-opening','100.00');assert.equal(ui.get('cash-open-submit').disabled,false);
 await ui.get('cash-open-form').fire('submit');
 assert.equal(ui.get('cash-register-message').textContent,'Turno abierto.');
 assert.match(ui.get('cash-active-metrics').text().join(' '),/Fondo inicial \$100\.00 Ventas en efectivo \$95\.00 Efectivo esperado \$195\.00/);
 assert.equal(ui.get('cash-counted').focused,true);
 await ui.type('cash-counted','195');assert.match(ui.get('cash-difference').textContent,/Sin diferencia/);
 await ui.type('cash-counted','200');assert.match(ui.get('cash-difference').textContent,/Sobrante.*\+\$5\.00/);
 await ui.type('cash-counted','180.25');assert.match(ui.get('cash-difference').textContent,/Faltante.*−\$14\.75/);
 ui.get('cash-close-note').value=' Faltaron monedas. ';
 await ui.get('cash-close-form').fire('submit');
 assert.equal(ui.get('cash-register-message').textContent,'Corte guardado y turno cerrado.');
 assert.equal(ui.get('cash-open-form').hidden,false);assert.equal(ui.get('cash-active').hidden,true);
 assert.match(ui.get('cash-register-history').text().join(' '),/Contado \$180\.25.*Nota: Faltaron monedas/);
 assert.equal(ui.calls.filter(x=>x.path==='/api/operators/sales'&&x.method==='POST').length,0);
 await ui.get('view-pos').fire('click');
 assert.equal(ui.get('panel-pos').hidden,false);assert.match(ui.get('cash-today').textContent,/\$120\.00/);
 await ui.get('sign-out').fire('click');
 assert.equal(ui.get('cash-register-history').children.length,0);
});

test('Corte conserva el conteo si entraron nuevas ventas; reintenta solo después de actualizar el esperado',async()=>{
 const id=randomUUID();
 let current=snapshot(active(id,10000,9500)),attempts=[];
 const ui=await setup((path,p)=>{
  if(path==='/api/operators/cash-register')return current;
  if(path.endsWith('/close')){
   attempts.push(p);
   if(attempts.length===1){
    current=snapshot(active(id,10000,11000));
    return {failure:409,code:'cash_changed',error:'Cambió el efectivo esperado. Revisa la diferencia y vuelve a cerrar.'};
   }
   return current=snapshot(null,[closed(current.active,p.countedCents,p.note)]);
  }
 });
 await ui.enter();await ui.type('cash-counted','195');await ui.get('cash-close-form').fire('submit');await turn();
 assert.match(ui.get('cash-register-message').textContent,/Cambió el efectivo esperado/);
 assert.equal(ui.get('cash-counted').value,'195');
 assert.match(ui.get('cash-difference').textContent,/Faltante.*−\$15\.00/);
 assert.equal(attempts.length,1);
 await ui.get('cash-close-form').fire('submit');
 assert.equal(attempts[0].expectedCents,19500);assert.equal(attempts[1].expectedCents,21000);
 assert.notEqual(attempts[0].requestId,attempts[1].requestId);
 assert.match(ui.get('cash-register-history').text().join(' '),/Faltante.*\$15\.00/);
});

test('Una respuesta incierta conserva la misma llave de corte y bloquea editar el monto hasta aclararla',async()=>{
 const id=randomUUID(),attempts=[];
 let current=snapshot(active(id,10000,9500));
 const ui=await setup((path,p)=>{
  if(path==='/api/operators/cash-register')return current;
  if(path.endsWith('/close')){
   attempts.push(p);
   if(attempts.length===1)return {failure:502,error:'Sin confirmación'};
   return current=snapshot(null,[closed(current.active,p.countedCents,p.note)]);
  }
 });
 await ui.enter();await ui.type('cash-counted','195');await ui.get('cash-close-form').fire('submit');
 assert.match(ui.get('cash-register-message').textContent,/No se confirmó el movimiento/);
 assert.equal(ui.get('cash-counted').disabled,true);
 assert.equal(ui.get('cash-close-submit').textContent,'Reintentar el mismo corte');
 await ui.get('cash-close-form').fire('submit');
 assert.deepEqual(attempts[0],attempts[1]);assert.equal(ui.get('cash-active').hidden,true);
 assert.match(ui.get('cash-register-history').text().join(' '),/Sin diferencia/);
});

test('Una consulta posterior puede recuperar un corte guardado aunque la respuesta de cierre se haya perdido',async()=>{
 const id=randomUUID();
 let current=snapshot(active(id,10000,9500)),posts=0;
 const ui=await setup((path,p)=>{
  if(path==='/api/operators/cash-register')return current;
  if(path.endsWith('/close')){
   ++posts;current=snapshot(null,[closed(current.active,p.countedCents,p.note)]);
   return {failure:502,error:'Respuesta no disponible'};
  }
 });
 await ui.enter();await ui.type('cash-counted','195');await ui.get('cash-close-form').fire('submit');
 assert.equal(ui.get('cash-close-submit').textContent,'Reintentar el mismo corte');
 await ui.get('cash-register-refresh').fire('click');
 assert.match(ui.get('cash-register-message').textContent,/El turno ya aparece actualizado/);
 assert.equal(ui.get('cash-active').hidden,true);assert.equal(posts,1);
});

test('Un producto oculto se conserva para edición pero desaparece de venta rápida en Caja',async()=>{
 const ui=await setup(path=>{
  if(path==='/api/operators/menu')return {catalog:catalog.map(p=>({...p,hidden:p.id==='fresa'}))};
  if(path==='/api/operators/printing')return {connection:'offline'};
  throw Error('Ruta inesperada: '+path);
 });
 const hasFresa=()=>ui.get('pos-quick').children.some(b=>b['aria-label']==='Agregar una pieza de Fresa y crema');
 assert.equal(hasFresa(),true);
 await ui.get('view-menu').fire('click');await turn();
 await ui.get('view-pos').fire('click');await turn();
 assert.equal(hasFresa(),false);
 assert.equal(ui.get('operator-menu-list').children.length,catalog.length);
});
