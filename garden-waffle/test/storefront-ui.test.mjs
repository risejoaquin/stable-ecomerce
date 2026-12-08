import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
import {catalog} from '../domain.mjs';

class Element {
 constructor(tag){this.tag=tag;this.value='';this.children=[];this.handlers=new Map();this.textContent='';}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 addEventListener(name,fn){this.handlers.set(name,fn);}
 setAttribute(name,value){this[name]=value;}
 removeAttribute(name){delete this[name];}
 focus(){}
 fire(name){return this.handlers.get(name)?.({currentTarget:this,preventDefault(){}});}
}
async function mount({failOnce=false,checkoutOffline=false,persisted=null}={}){
 const [html,script]=await Promise.all(['index.html','app.mjs'].map(p=>readFile(new URL('../public/'+p,import.meta.url),'utf8')));
 const nodes=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>nodes.get(id);
 get('mode').value='pickup';
 const calls=[];let saved=persisted;
 await runInNewContext('(async()=>{"use strict";\n'+script+'\n})()',{
  document:{body:{dataset:{page:'store'}},getElementById:get,createElement:tag=>new Element(tag)},
  window:{addEventListener(){}},location:{search:''},URL,URLSearchParams,TextEncoder,crypto:webcrypto,sessionStorage:{getItem:()=>saved,setItem:(_key,value)=>{saved=value;}},
  fetch:async(path,options)=>{calls.push([path,options.method]);
   if(checkoutOffline&&path==='/api/checkout')throw new TypeError('Failed to fetch');
   assert.equal(path,'/api/catalog');
   if(failOnce&&calls.length===1)throw new TypeError('Network error');
   return {ok:true,json:async()=>({catalog,stripe:true,ordersOpen:true,deliveryFee:4000})};}
 });
 return {get,calls};
}
test('Domicilio cobra envío solo con productos en el carrito, incluso al quitar el último',async()=>{
 const {get,calls}=await mount();
 const check=values=>assert.deepEqual(get('totals').children.map(row=>row.children[1].textContent),values);
 get('mode').value='delivery';
 await get('order').fire('input');
 check(['$0.00','$0.00','$0.00']);
 assert.equal(get('checkout').disabled,true);
 const add=get('products').children[0].children.find(e=>e.tag==='button');
 await add.fire('click');
 check(['$95.00','$40.00','$135.00']);
 assert.equal(get('checkout').disabled,false);
 get('mode').value='pickup';
 await get('order').fire('input');
 check(['$95.00','$0.00','$95.00']);
 get('mode').value='delivery';
 await get('order').fire('input');
 const remove=get('lines').children[0].children.at(-1).children.find(e=>e['aria-label']==='Quitar Fresa y crema');
 await remove.fire('click');
 check(['$0.00','$0.00','$0.00']);
 assert.equal(get('cart-link-total').hidden,true);
 assert.equal(get('checkout').disabled,true);
 assert.equal(calls.filter(([,m])=>m==='POST').length,0);
});

test('El menú permite reintentar una carga fallida sin borrar el carrito ni iniciar un cobro',async()=>{
 const persisted=JSON.stringify({items:[['fresa',1]],mode:'delivery'});
 const {get,calls}=await mount({failOnce:true,persisted});
 assert.equal(get('menu-retry').hidden,false);
 assert.match(get('menu-status').textContent,/No se pudo cargar el menú/);
 assert.equal(get('checkout').disabled,true);
 await get('order').fire('input');
 await get('menu-retry').fire('click');
 assert.equal(get('menu-retry').hidden,true);
 assert.equal(get('mode').value,'delivery');
 assert.equal(get('totals').children.at(-1).children[1].textContent,'$135.00');
 assert.deepEqual(calls,[['/api/catalog','GET'],['/api/catalog','GET']]);
});

test('Si se pierde la conexión al pedir, explica cómo reintentar y conserva el carrito',async()=>{
 const {get,calls}=await mount({checkoutOffline:true});
 await get('products').children[0].children.find(e=>e.tag==='button').fire('click');
 get('customer').value='Cliente QA';
 await get('order').fire('submit');
 assert.match(get('web-message').textContent,/reintenta con los mismos datos/);
 assert.equal(get('totals').children.at(-1).children[1].textContent,'$95.00');
 assert.equal(get('checkout').disabled,false);
 assert.equal(calls.filter(([p])=>p==='/api/checkout').length,1);
});
