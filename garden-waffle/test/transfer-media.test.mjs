import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveTransferReceipt} from '../transfer-media.mjs';
const png=Buffer.from([137,80,78,71,13,10,26,10,0,0,0]);
const fixture={id:'evt-trf-photo',event:'message.received',account:{accountId:'acc1'},
 message:{conversationId:'conv1',direction:'incoming',platform:'instagram',platformMessageId:'provider:photo',attachments:[{type:'image',url:'https://img.cdninstagram.com/sample'}]}};
const job={apiKey:'sample-no-real-key',accountId:'acc1',conversationId:'conv1'};
const jpeg=()=>new Response(png,{headers:{'content-type':'image/png'}});
test('valid Meta receipt returns bounded bytes, with no key at CDN',async()=>{
 const res=await resolveTransferReceipt({body:fixture,...job,fetcher:async(u,opt)=>{ assert.equal(u.hostname,'img.cdninstagram.com');assert.equal(opt.headers,undefined);assert.equal(opt.redirect,'manual');return jpeg();}});
 assert.deepEqual(res,{event:fixture.id,receiptBytes:png,contentType:'image/png'});
});
test('standby, wrong chat, unsupported attachments and oversize do not produce media',async()=>{
 const bad=[{...fixture,metadata:{standby:true}},{...fixture,message:{...fixture.message,conversationId:'other'}},{...fixture,message:{...fixture.message,attachments:[{type:'share'}]}}];
 for(const body of bad)assert.equal(await resolveTransferReceipt({body,...job,fetcher:()=>assert.fail('no provider call')}),null);
 assert.equal(await resolveTransferReceipt({body:fixture,...job,fetcher:()=>new Response(png,{headers:{'content-type':'image/png','content-length':5_000_000}})}),null);
 assert.equal(await resolveTransferReceipt({body:fixture,...job,fetcher:()=>new Response('invalid',{headers:{'content-type':'image/png'}})}),null);
});
test('refresh goes to the provider and only follows the approved CDN Location without auth',async()=>{
 const calls=[];const res=await resolveTransferReceipt({body:fixture,...job,fetcher:async(u,p)=>{calls.push([u.hostname,p.headers?.authorization]);if(calls.length===1)return new Response(null,{status:404});if(calls.length===2){assert.match(u.pathname,/attachments\/0$/);assert.equal(u.searchParams.get('accountId'),'acc1');return new Response(null,{status:302,headers:{location:'https://img.fbcdn.net/refreshed'}});}return jpeg();}});
 assert.ok(res);assert.deepEqual(calls,[['img.cdninstagram.com',undefined],['zernio.com','Bearer '+job.apiKey],['img.fbcdn.net',undefined]]);
});
