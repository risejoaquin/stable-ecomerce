import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../store.mjs';
import {makeServer} from '../server.mjs';
import {makeOperatorAuth} from '../operators-auth.mjs';

const key='testing-operator-key-qa-long',origin='https://garden.example';
let app,db,url;
const post=(path,body,headers={})=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
before(async()=>{
 db=openStore(':memory:');
 app=makeServer({db,operatorKey:key,site:origin});
 await new Promise(done=>app.listen(0,'127.0.0.1',done));url='http://127.0.0.1:'+app.address().port;
});
after(async()=>{await new Promise(done=>app.close(done));db.close();});
test('login rechaza origen ajeno y credencial incorrecta',async()=>{
 assert.equal((await post('/api/operators/login',{key},{origin:'https://unrelated.example'})).status,403);
 assert.equal((await post('/api/operators/login',{key:'wrong'})).status,401);
 assert.equal((await fetch(url+'/api/operators/session')).status,401);
});
test('login protege caja y CRM con cookie segura; salir revoca sesión',async()=>{
 const login=await post('/api/operators/login',{key},{origin});
 assert.equal(login.status,200);
 const header=login.headers.get('set-cookie');
 assert.match(header,/^__Host-gw_operator=[A-Za-z\d_-]{43}; Path=\/; Max-Age=28800; HttpOnly; Secure; SameSite=Strict$/);
 const cookie=header.split(';')[0],headers={cookie};
 assert.equal((await fetch(url+'/api/operators/session',{headers})).status,200);
 assert.equal((await fetch(url+'/api/operators/orders',{headers:{...headers,'sec-fetch-site':'same-site'}})).status,403);
 assert.equal((await fetch(url+'/api/operators/orders',{headers:{cookie:cookie+'; '+cookie}})).status,401);
 const sale=await post('/api/operators/sales',{
  requestId:randomUUID(),items:[{id:'fresa',quantity:1},{id:'chocolate',quantity:1}],cash:25000
 },headers);
 assert.equal(sale.status,200);
 const order=await sale.json();
 assert.equal(order.total,20000);
 assert.equal(order.details.change,5000);
 const list=await fetch(url+'/api/operators/orders',{headers});
 assert.equal((await list.json()).orders[0].folio,order.folio);
 const logout=await post('/api/operators/logout',{},headers);
 assert.equal(logout.status,200);
 assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);
 assert.equal((await fetch(url+'/api/operators/orders',{headers})).status,401);
});
test('el login limita intentos y las sesiones caducan',async()=>{
 let now=1;const auth=makeOperatorAuth({operatorKey:key,site:origin,now:()=>now});
 const req={headers:{'content-type':'application/json',origin},socket:{remoteAddress:'127.0.0.2'}};
 let cookie;
 const res={setHeader(_,value){cookie=value.split(';')[0];}};
 const args={req,res,p:'/api/operators/login',m:'POST',respond(){},jsonBody:async()=>({body:{key:'wrong'}})};
 for(let n=0;n<12;n++)await assert.rejects(auth.route(args),{status:401});
 await assert.rejects(auth.route(args),{status:429});
 now+=60_001;
 assert.equal(await auth.route({...args,jsonBody:async()=>({body:{key}})}),true);
 assert.equal(auth.check({headers:{cookie}}),true);
 now+=8*3600*1000;
 assert.throws(()=>auth.check({headers:{cookie}}),{status:401});
});
