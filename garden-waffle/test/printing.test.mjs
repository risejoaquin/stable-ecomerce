import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {catalog} from '../domain.mjs';

class Element {
 constructor(tag='div'){this.tagName=tag;this.children=[];this.handlers=new Map();this.value='';this.textContent='';}
 append(...nodes){this.children.push(...nodes);if(this.tagName==='select'&&!this.value)this.value=nodes.find(n=>n.tagName==='option')?.value??'';}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}
 cloneNode(deep){const clone=new Element(this.tagName);clone.textContent=this.textContent;if(deep)clone.children=this.children.map(node=>node.cloneNode(true));return clone;}
 addEventListener(type,handler){this.handlers.set(type,handler);}
 setAttribute(name,value){this[name]=value;}
 focus(){}
 async fire(type){return this.handlers.get(type)?.({currentTarget:this,submitter:this,preventDefault(){}});}
 text(){return [this.textContent,...this.children.flatMap(node=>node.text())].filter(Boolean);}
 find(predicate){return predicate(this)?this:this.children.map(node=>node.find(predicate)).find(Boolean);}
}

test('POS: calibración y reimpresión solo abren el diálogo y conservan folio y totales',async()=>{
 const [html,js,css]=await Promise.all(['index.html','app.mjs','style.css'].map(name=>readFile(new URL('../public/'+name,import.meta.url),'utf8')));
 assert.match(css,/@media print\{[\s\S]*?body>#print-receipt:not\(\[hidden\]\)\{display:block!important;width:48mm/);
 const tree=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
 const get=id=>tree.get(id);
 const document={body:{dataset:{page:'pos'}},getElementById:get,createElement:tag=>new Element(tag)};
 const folio='0ca84395-2222-4000-8888-0123456789ab',orders=[],requests=[],sheets=[],events=new Map();
 const window={addEventListener:(type,handler)=>events.set(type,handler),print(){
  const receipt=get('print-receipt');
  assert.equal(receipt.hidden,false);
  sheets.push(receipt.text());
  events.get('afterprint')?.();
 }};
 const fetch=async(path,options)=>{
  requests.push([path,options.method]);
  let data={authenticated:true};
  if(path==='/api/catalog')data={catalog,stripe:false};
  else if(path==='/api/operators/orders')data={orders};
  else if(path==='/api/operators/sales'){
   const sale=JSON.parse(options.body);
   assert.equal(sale.items[0].id,'fresa');assert.equal(sale.cash,10000);
   data={folio,source:'pos',payment:'cash',fulfillment:'pickup',created:'2026-12-07T08:00:00Z',total:9500,details:{lines:[{name:'Fresa y crema',quantity:1,unit:9500}],cash:10000,change:500}};
   orders.push(data);
  }
  return {ok:true,json:async()=>data};
 };
 const turn=()=>new Promise(setImmediate);
 await runInNewContext('(async()=>{"use strict";\n'+js+'\n})()',{
  document,window,fetch,location:{search:''},URLSearchParams,crypto:{randomUUID}
 },{filename:'public/app.mjs'});
 await turn();
 assert.equal(get('operator-panel').hidden,false);

 await get('print-calibration').fire('click');
 assert.match(sheets[0].join(' '),/SIN VENTA/);
 assert.equal(requests.filter(([,m])=>m==='POST').length,0);
 assert.equal(get('print-receipt').hidden,true);
 assert.equal(get('print-receipt').children.length,0);

 get('pos-item').value='fresa';get('pos-qty').value='1';await get('add-pos').fire('click');
 get('cash').value='100';await get('cash').fire('input');
 await get('cashier').fire('submit');await turn();
 const salePrint=get('ticket').find(n=>n.textContent==='Imprimir ticket');
 await salePrint.fire('click');
 assert.match(sheets[1].join(' '),/Folio: 0CA84395/);
 await get('orders').find(n=>n['aria-label']==='Ver pedido 0CA84395').fire('click');
 await get('order-detail').find(n=>n.textContent==='Ver ticket de esta venta').fire('click');
 await get('ticket').find(n=>n.textContent==='Reimprimir copia').fire('click');
 assert.match(sheets[2].join(' '),/TICKET DE PRUEBA · COPIA/);
 assert.deepEqual(sheets[2].slice(2),sheets[1].slice(2));
 assert.equal(requests.filter(([path,m])=>path==='/api/operators/sales'&&m==='POST').length,1);
});
