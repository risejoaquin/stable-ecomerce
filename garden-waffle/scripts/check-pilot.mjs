import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

export async function checkPilot(raw){
 const url=new URL(raw);
 const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
 if(!(url.protocol==='https:'||(local&&url.protocol==='http:'))||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Indica solo el origen HTTPS del piloto, sin ruta ni credenciales.');
 const get=async(path,status=200)=>{
  const response=await fetch(new URL(path,url),{method:'GET',redirect:'error',signal:AbortSignal.timeout(15000)});
  if(response.status!==status)throw Error(path+': se esperaba HTTP '+status+', se recibió '+response.status+'.');
  return response;
 };
 const [health,catalog,caja]=await Promise.all([get('/healthz').then(r=>r.json()),get('/api/catalog').then(r=>r.json()),get('/caja').then(r=>r.text())]);
 if(health.ok!==true)throw Error('La base de datos no reportó disponibilidad.');
 if(catalog.demo!==true||!Array.isArray(catalog.catalog)||!catalog.catalog.length)throw Error('No se reconoció el catálogo del piloto.');
 if(!['data-page="pos"','id="view-menu"','id="view-cash-register"','id="print-calibration"'].every(s=>caja.includes(s)))throw Error('Caja no incluye los controles esperados.');
 let protectedViews=0;
 for(const p of ['/api/operators/session','/api/operators/orders','/api/operators/cash-register']){
  const response=await get(p,401);await response.body?.cancel();protectedViews++;
 }
 for(const file of ['app.mjs','style.css']){
  const [expected,actual]=await Promise.all([readFile(new URL('../public/'+file,import.meta.url)),get('/'+file).then(async r=>Buffer.from(await r.arrayBuffer()))]);
  if(!actual.equals(expected))throw Error(file+' no coincide con los archivos de este checkout.');
 }
 return {ok:true,products:catalog.catalog.length,ordersOpen:catalog.ordersOpen===true,stripeTestReady:catalog.stripe===true,pickupConfigured:Boolean(catalog.pickupAddress),mapConfigured:Boolean(catalog.pickupMapEmbed),protectedViews,matchingAssets:2};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(JSON.stringify(await checkPilot(process.argv[2]),null,2));}
 catch(error){console.error('Comprobación fallida: '+error.message);process.exitCode=1;}
}
