const MAX_RECEIPT=4*1024*1024;
const IMG=new Set(['image/jpeg','image/png']);
const CDN=['cdninstagram.com','fbcdn.net','fbsbx.com'];
const mime=s=>String(s??'').split(';',1)[0].trim().toLowerCase();
function mediaURL(s){
 try{
  const u=new URL(s);
  if(u.protocol!=='https:'||u.port||u.username||u.password||!CDN.some(h=>u.hostname===h||u.hostname.endsWith('.'+h)))return null;
  return u;
 }catch{return null;}
}
const idOK=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n&&!/[\u0000-\u001f\u007f]/.test(s);
function magic(buf,type){
 if(type==='image/png')return buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(type==='image/jpeg')return buf.length>=3&&buf[0]===255&&buf[1]===216&&buf[2]===255;
 return buf.length>=12&&buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP';
}
// The caller must already have authenticated Zernio's signature and matched the
// allowlisted Instagram account and chat. Never pass a key to a media host.
export async function resolveTransferReceipt({body,apiKey,accountId,conversationId,fetcher=fetch}={}){
 const m=body?.message;
 if(body?.event!=='message.received'||body.test===true||body.metadata?.standby||
    body?.account?.accountId!==accountId||m?.conversationId!==conversationId||
    m?.platform!=='instagram'||m?.direction!=='incoming'||
    !idOK(body.id,180)||!idOK(accountId,180)||!idOK(conversationId,180)||
    !idOK(m.platformMessageId,1600)||!Array.isArray(m.attachments)||m.attachments.length!==1||
    m.attachments[0]?.type!=='image'||typeof apiKey!=='string'||!apiKey)return null;
 const attachment=m.attachments[0];const signal=AbortSignal.timeout(2800);
 let where=mediaURL(attachment.url),r;
 try{
  const get=(u,params)=>fetcher(u,{signal,redirect:'manual',...params});
  // Prefer the URL in the authenticated event. Re-mint it through Zernio if the
  // CDN link expired or the delivery did not carry a usable CDN URL.
  if(where)r=await get(where);
  if(!r?.ok){
   try{await r?.body?.cancel();}catch{}
   const resolve=new URL('https://zernio.com/api/v1/inbox/conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(m.platformMessageId)+'/attachments/0');
   resolve.searchParams.set('accountId',accountId);
   const z=await get(resolve,{headers:{authorization:'Bearer '+apiKey}}); 
   const location=z.status===302?mediaURL(z.headers.get('location')):null;
   try{await z.body?.cancel();}catch{}
   if(!location)return null;
   r=await get(location);
  }
  const type=mime(r.headers.get('content-type')),size=Number(r.headers.get('content-length')??0);
  if(!r.ok||!IMG.has(type)||size>MAX_RECEIPT||!r.body){try{await r.body?.cancel();}catch{}return null;}
  const reader=r.body.getReader(); const chunks=[];let total=0;
  try{for(;;){const q=await reader.read();if(q.done)break;total+=q.value.byteLength;if(total>MAX_RECEIPT){await reader.cancel();return null;}chunks.push(Buffer.from(q.value));}}finally{reader.releaseLock();}
  const bytes=Buffer.concat(chunks);
  return magic(bytes,type)?{event:body.id,receiptBytes:bytes,contentType:type}:null;
 }catch{return null;}
}
