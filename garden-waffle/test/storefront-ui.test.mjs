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
 focus(){this.focused=true;}
 showModal(){this.open=true;}
 close(){this.open=false;this.fire('close');}
 fire(name){return (this.handlers.get(name)??this['on'+name])?.({currentTarget:this,preventDefault(){}});}
}
async function mount({failOnce=false,checkoutOffline=false,persisted=null,products=catalog}={}){
 const [html,script]=await Promise.all(['index.html','app.mjs'].map(p=>readFile(new URL('../public/'+p,import.meta.url),'utf8')));
 const nodes=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>nodes.get(id);
 get('mode').value='pickup';
 const calls=[],requests=[];let saved=persisted;
 await runInNewContext('(async()=>{"use strict";\n'+script+'\n})()',{
  document:{body:{dataset:{page:'store'}},getElementById:get,createElement:tag=>new Element(tag)},
  window:{addEventListener(){}},location:{search:''},URL,URLSearchParams,TextEncoder,crypto:webcrypto,sessionStorage:{getItem:()=>saved,setItem:(_key,value)=>{saved=value;}},
  fetch:async(path,options)=>{calls.push([path,options.method]);
   if(path==='/api/checkout'){requests.push(JSON.parse(options.body));if(checkoutOffline)throw new TypeError('Failed to fetch');}
   assert.equal(path,'/api/catalog');
   if(failOnce&&calls.length===1)throw new TypeError('Network error');
   return {ok:true,json:async()=>({catalog:products,stripe:true,ordersOpen:true,deliveryFee:4000})};}
 });
 return {get,calls,requests,persisted:()=>saved};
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


const chocolate={id:'topping_chocolate',name:'Chocolate',cents:1200,kind:'topping',pickupOnly:true,available:2};
const withToppings=(...toppings)=>[...catalog,...toppings];
const addFirst=get=>get('products').children[0].children.find(n=>n.tag==='button').fire('click');
const chooseFirst=get=>{const checkbox=get('topping-options').children[0].children[0];checkbox.checked=true;return checkbox.fire('change');};
const total=get=>get('totals').children.at(-1).children[1].textContent;
test('Toppings elegibles: pieza de $107 con chocolate, pieza básica de $95, sin perder datos al cambiar entrega',async()=>{
 const {get,requests,persisted}=await mount({products:withToppings(chocolate),checkoutOffline:true});
 await addFirst(get);
 assert.equal(get('topping-dialog').open,true);
 assert.equal(get('topping-total').textContent,'$95.00');
 await chooseFirst(get);
 assert.equal(get('topping-total').textContent,'$107.00');
 await get('topping-save').fire('click');
 assert.equal(total(get),'$107.00');
 assert.equal(get('topping-dialog').open,false);
 await addFirst(get);
 await get('topping-save').fire('click');
 assert.deepEqual(get('lines').children.map(line=>line.children[1].textContent).sort(),['$107.00','$95.00']);
 assert.equal(get('lines').children.filter(line=>line.children[0].children.some(n=>n.textContent==='Chocolate')).length,1);
 get('mode').value='delivery';
 await get('order').fire('input');
 assert.match(get('web-message').textContent,/solo para recoger/);
 assert.equal(get('checkout').disabled,true);
 await get('order').fire('submit');
 assert.equal(requests.length,0);
 get('mode').value='pickup';
 await get('order').fire('input');
 assert.equal(total(get),'$202.00');
 await get('order').fire('submit');
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].expectedUnits,{fresa:9500,topping_chocolate:1200});
 assert.ok(requests[0].items.some(l=>l.toppings?.[0]==='topping_chocolate'&&l.quantity===1));
 assert.ok(requests[0].items.some(l=>!l.toppings&&l.quantity===1));
 const reload=await mount({products:withToppings(chocolate),persisted:persisted()});
 assert.equal(total(reload.get),'$202.00');
});

test('Editar toppings combina líneas y conserva su cantidad; el tope de stock cuenta todas las líneas',async()=>{
 const {get}=await mount({products:withToppings({...chocolate,available:1})});
 await addFirst(get);await chooseFirst(get);await get('topping-save').fire('click');
 const configured=get('lines').children[0];
 assert.equal(configured.children[2].children[1].disabled,true);
 await addFirst(get);await chooseFirst(get);
 assert.equal(get('topping-save').disabled,true);
 await get('topping-cancel').fire('click');
 await addFirst(get);await get('topping-save').fire('click');
 const edit=get('lines').children.find(line=>line.children[1].textContent==='$107.00').children[0].children.at(-1);
 await edit.fire('click');
 const checkbox=get('topping-options').children[0].children[0];
 assert.equal(checkbox.checked,true);
 checkbox.checked=false;await checkbox.fire('change');
 await get('topping-save').fire('click');
 assert.equal(get('lines').children.length,1);
 assert.equal(total(get),'$190.00');
});
