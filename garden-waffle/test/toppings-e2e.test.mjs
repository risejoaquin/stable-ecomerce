import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createHmac,randomUUID,webcrypto} from 'node:crypto';
import {makeServer} from '../server.mjs';
import {openStore} from '../store.mjs';

class Node {
 constructor(tag='div'){this.tag=tag;this.tagName=tag;this.value='';this.children=[];this.handlers=new Map();this.textContent='';this.dataset={};this.checked=false;}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}
 addEventListener(name,fn){this.handlers.set(name,fn);}
 setAttribute(name,value){this[name]=value;}
 getAttribute(name){return this[name]??null;}
 removeAttribute(name){delete this[name];}
 focus(){}
 showModal(){this.open=true;this.hidden=false;}
 close(){this.open=false;}
 contains(node){return node===this||this.children.some(child=>child.contains?.(node));}
 fire(name){return (this.handlers.get(name)??this['on'+name])?.({currentTarget:this,target:this,preventDefault(){}});}
 flat(){return [this,...this.children.flatMap(n=>n.flat?.()??[])];}
 text(){return this.flat().map(x=>x.textContent).filter(Boolean).join(' ');}
}
test('web con toppings: selección real de la app, checkout, webhook, receta agregada y comanda única',async t=>{
 const site='https://garden.example',account='acct_toppings_fixture',secret='whsec_toppings_fixture',token='d'.repeat(64);
 const db=openStore(':memory:',{pickupChocolateCents:1200});let session;let postCount=0;
 for(const [id,name,quantity] of [['mix','Mezcla de prueba',400],['cocoa','Chocolate de prueba',100]]){
  db.inventory.setupIngredient({id,name,unit:'g'});
  db.inventory.movement({requestId:randomUUID(),ingredientId:id,kind:'receipt',quantity});
 }
 db.inventory.setRecipe('fresa',{ingredients:[{ingredientId:'mix',quantity:100}]});
 db.inventory.setRecipe('chocolate_recoger',{ingredients:[{ingredientId:'cocoa',quantity:20}]});
 const server=makeServer({db,site,liveStripe:true,liveAccountId:account,liveStripeKey:'rk_live_fixture_not_real',liveWebhookSecret:secret,printToken:token,fetcher:async(url,init)=>{
  const path=new URL(url).pathname;
  if(path==='/v1/account')return Response.json({object:'account',id:account,charges_enabled:true});
  if(path==='/v1/checkout/sessions'&&init.method==='POST'){
   postCount++;
   const b=new URLSearchParams(init.body);
   const prices=[...b].filter(([k])=>/unit_amount/.test(k)).map(([,v])=>Number(v)).sort((a,b)=>a-b);
   assert.deepEqual(prices,[9500,10700]);
   const id='cs_live_fixture_toppings';
   session={object:'checkout.session',id,livemode:true,currency:'mxn',status:'open',payment_status:'unpaid',amount_total:20200,payment_intent:'pi_fixture_toppings',metadata:{request_id:b.get('metadata[request_id]'),gw_stripe_mode:'live'},url:'https://checkout.stripe.com/pay/'+id};
   return Response.json(session);
  }
  throw Error('Unexpected fake Stripe path '+path);
 }});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));t.after(async()=>{await new Promise(done=>server.close(done));db.close();});
 const base='http://127.0.0.1:'+server.address().port;
 const req=(path,options={})=>fetch(base+path,{...options,headers:{origin:site,...options.headers}});
 const post=(path,body,headers={})=>req(path,{method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json',...headers}});
 const [html,script]=await Promise.all(['index.html','app.mjs'].map(p=>readFile(new URL('../public/'+p,import.meta.url),'utf8')));
 const nodes=new Map([...html.matchAll(/<(\w+)[^<>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Node(tag)]));const get=id=>nodes.get(id);
 get('mode').value='pickup';
 let saved;const requests=[],location={search:'',assign(url){this.destination=url;}};
 await runInNewContext('(async()=>{"use strict";\n'+script+'\n})()',{
  document:{body:{dataset:{page:'store'}},getElementById:get,createElement:tag=>new Node(tag)},
  window:{addEventListener(){},confirm:()=>true},location,URL,URLSearchParams,TextEncoder,crypto:webcrypto,
  sessionStorage:{getItem:()=>saved,setItem:(_k,v)=>{saved=v;}},
  fetch:(path,options)=>{if(path==='/api/checkout')requests.push(JSON.parse(options.body));return req(path,options);}
 });
 // Storefront selectors below exercise the same events the buyer uses.
 const selectFresa=()=>get('products').flat().find(x=>x['aria-label']==='Elegir toppings para Fresa y crema');
 await selectFresa().fire('click');
 assert.equal(get('topping-dialog').open,true);
 const ch=get('topping-options').flat().find(x=>x.tag==='input'&&x.value==='chocolate_recoger');
 assert.ok(ch);ch.checked=true;await ch.fire('change');
 assert.equal(get('topping-total').textContent,'$107.00');
 await get('topping-save').fire('click');
 await selectFresa().fire('click');
 assert.equal(get('topping-total').textContent,'$95.00');
 await get('topping-save').fire('click');
 assert.equal(get('lines').flat().filter(x=>x.className==='cart-modifiers').length,1);
 assert.equal(get('totals').children.at(-1).children[1].textContent,'$202.00');
 get('customer').value='Prueba cerrada';await get('order').fire('submit');
 assert.equal(postCount,1);assert.equal(requests.length,1);
 assert.deepEqual(requests[0].expectedUnits,{fresa:9500,chocolate_recoger:1200});
 assert.equal(requests[0].items.length,2);
 assert.ok(requests[0].items.some(l=>l.id==='fresa'&&l.toppings?.join(',')==='chocolate_recoger'));
 assert.equal(location.destination,session.url);
 const order=db.get(session.metadata.request_id);
 assert.equal(order.payment,'unpaid');
 assert.equal(db.inventory.dto().ingredients.find(x=>x.id==='cocoa').quantity,100);
 const claim=async()=>{const r=await post('/api/print/claim',{},{authorization:'Bearer '+token});assert.equal(r.status,200);return (await r.json()).job;};
 assert.equal(await claim(),null);
 const created=Math.floor(Date.now()/1000),event={created,livemode:true,account,type:'checkout.session.completed',data:{object:{...session,status:'complete',payment_status:'paid'}}};
 const sig='t='+created+',v1='+createHmac('sha256',secret).update(created+'.'+JSON.stringify(event)).digest('hex');
 for(let i=0;i<2;i++)assert.equal((await post('/webhooks/stripe',event,{'stripe-signature':sig})).status,200);
 const status=await (await req('/api/status/'+order.folio)).json();
 assert.equal(status.payment,'paid');assert.equal(status.fulfillmentStatus,'received');assert.equal(status.total,20200);
 const stock=db.inventory.dto().ingredients;
 assert.equal(stock.find(x=>x.id==='cocoa').quantity,80);assert.equal(stock.find(x=>x.id==='mix').quantity,200);
 const job=await claim();assert.equal(job.folio,order.folio);
 assert.equal(job.lines.filter(x=>x==='1 x Fresa y crema').length,2);
 assert.equal(job.lines.filter(x=>x.trim()==='+ Chocolate').length,1);
 assert.equal(await claim(),null);
});
