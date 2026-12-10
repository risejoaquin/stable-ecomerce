import {catalog,validRequestId,confirmedTransfer} from './domain.mjs';

export const inventorySchema=`
 CREATE TABLE IF NOT EXISTS gw_inventory_ingredients(
  id TEXT PRIMARY KEY,name TEXT NOT NULL,unit TEXT NOT NULL CHECK(unit IN ('g','ml','pz')),
  quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity BETWEEN 0 AND 1000000000)
 );
 CREATE TABLE IF NOT EXISTS gw_inventory_minima(
  ingredient_id TEXT PRIMARY KEY REFERENCES gw_inventory_ingredients(id),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 0 AND 1000000000)
 );
 CREATE TABLE IF NOT EXISTS gw_inventory_bom(
  product_id TEXT NOT NULL,ingredient_id TEXT NOT NULL REFERENCES gw_inventory_ingredients(id),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 1000000),
  PRIMARY KEY(product_id,ingredient_id)
 );
 CREATE TABLE IF NOT EXISTS gw_inventory_plans(
  order_id TEXT PRIMARY KEY REFERENCES gw_orders(request_id),
  requirements TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('open','hold','deducted'))
 );
 CREATE TABLE IF NOT EXISTS gw_inventory_moves(
  id TEXT PRIMARY KEY,ingredient_id TEXT NOT NULL REFERENCES gw_inventory_ingredients(id),
  delta INTEGER NOT NULL CHECK(delta<>0),kind TEXT NOT NULL CHECK(kind IN ('receipt','adjustment','sale')),
  note TEXT NOT NULL,created TEXT NOT NULL,order_id TEXT REFERENCES gw_orders(request_id)
 );
 CREATE INDEX IF NOT EXISTS gw_inventory_moves_created ON gw_inventory_moves(created);
`;

const MAX_STOCK=1_000_000_000,MAX_BOM=1_000_000;
const ingredientId=id=>typeof id==='string'&&/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id);
const formatText=(x,max)=>typeof x==='string'?x.trim().replace(/\s+/g,' ').slice(0,max):'';
const fail=(status,message,code)=>Object.assign(new Error(message),{status,code});

export function makeInventory(db,products=()=>catalog,suggest=()=>[]){
 const ingredientById=db.prepare('SELECT * FROM gw_inventory_ingredients WHERE id=?');
 const bom=db.prepare('SELECT ingredient_id AS ingredientId,quantity FROM gw_inventory_bom WHERE product_id=? ORDER BY ingredient_id');
 const change=db.prepare('UPDATE gw_inventory_ingredients SET quantity=quantity+? WHERE id=? AND quantity+? BETWEEN 0 AND ?');
 const addMove=db.prepare('INSERT INTO gw_inventory_moves VALUES(?,?,?,?,?,?,?)');
 const findMove=db.prepare('SELECT * FROM gw_inventory_moves WHERE id=?');
 const planById=db.prepare('SELECT * FROM gw_inventory_plans WHERE order_id=?');
 const stamp=()=>new Date().toISOString();
 const recipe=id=>bom.all(id);
 function shortages(parts){return parts.filter(p=>(ingredientById.get(p.ingredientId)?.quantity??0)<p.quantity);}
 function availability(id){
  const parts=recipe(id);
  return parts.length?Math.min(...parts.map(p=>Math.floor((ingredientById.get(p.ingredientId)?.quantity??0)/p.quantity))):null;
 }
 function setupIngredient(body){
  const id=body?.id,name=formatText(body?.name,80),unit=body?.unit;
  if(!ingredientId(id)||!name||!['g','ml','pz'].includes(unit))throw fail(400,'Ingrediente no válido: usa clave, nombre y unidad base g, ml o pz.');
  const current=ingredientById.get(id);
  if(current){
   if(current.name!==name||current.unit!==unit)throw fail(409,'La clave ya pertenece a otro ingrediente.');
   return;
  }
  db.prepare('INSERT INTO gw_inventory_ingredients (id,name,unit) VALUES(?,?,?)').run(id,name,unit);
 }
 const ingredientStocks=db.prepare(`SELECT i.id,i.name,i.unit,i.quantity,m.quantity AS minimum
   FROM gw_inventory_ingredients i LEFT JOIN gw_inventory_minima m ON m.ingredient_id=i.id ORDER BY i.name,i.id`);
 function setMinimum(body){
  const id=body?.ingredientId,min=body?.minimum;
  if(!ingredientId(id)||(min!==null&&(!Number.isSafeInteger(min)||min<0||min>MAX_STOCK)))throw fail(400,'Usa un mínimo entero en la unidad del insumo, o déjalo vacío.');
  if(!ingredientById.get(id))throw fail(404,'Insumo no localizado.');
  if(min===null)db.prepare('DELETE FROM gw_inventory_minima WHERE ingredient_id=?').run(id);
  else db.prepare(`INSERT INTO gw_inventory_minima VALUES(?,?)
   ON CONFLICT(ingredient_id) DO UPDATE SET quantity=excluded.quantity`).run(id,min);
 }
 const lowStock=()=>ingredientStocks.all().filter(x=>x.minimum!==null&&x.quantity<=x.minimum);
 function movement(body){
  const requestId=body?.requestId,id=body?.ingredientId,kind=body?.kind,delta=body?.quantity,note=formatText(body?.note,160);
  if(!validRequestId(requestId)||!ingredientId(id)||!['receipt','adjustment'].includes(kind)||!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>MAX_STOCK||(kind==='receipt'&&delta<0)||(kind==='adjustment'&&!note)){
   throw fail(400,'Movimiento inválido. Usa unidades base enteras e indica el motivo del ajuste.');
  }
  const movementId=requestId.toLowerCase();
  const prior=findMove.get(movementId);
  if(prior){
   if(prior.ingredient_id!==id||prior.delta!==delta||prior.kind!==kind||prior.note!==note)throw fail(409,'El identificador ya corresponde a otro movimiento.');
   return;
  }
  if(!ingredientById.get(id))throw fail(404,'Ingrediente no localizado.');
  if(change.run(delta,id,delta,MAX_STOCK).changes!==1)throw fail(409,'El movimiento dejaría existencias negativas o superaría el límite.');
  addMove.run(movementId,id,delta,kind,note,stamp(),null);
 }
 function setRecipe(productId,body){
  if(!products().some(p=>p.id===productId))throw fail(404,'Producto no localizado.');
  const parts=body?.ingredients;
  if(!Array.isArray(parts)||parts.length<1||parts.length>30)throw fail(400,'La receta debe tener de 1 a 30 ingredientes.');
  const seen=new Set(),suggestions=new Map(suggest(productId).map(p=>[p.ingredientId,p]));
  for(const p of parts){
   if(!ingredientId(p?.ingredientId)||!Number.isSafeInteger(p?.quantity)||p.quantity<1||p.quantity>MAX_BOM||seen.has(p.ingredientId))throw fail(400,'Ingrediente repetido, no válido o con cantidad fuera de rango.');
   const existing=ingredientById.get(p.ingredientId),preset=suggestions.get(p.ingredientId);
   if(!existing&&(!preset||body.addSuggestedIngredients!==true))throw fail(404,'Ingrediente no localizado.');
   if(!existing)setupIngredient({id:p.ingredientId,name:preset.name,unit:preset.unit});
   seen.add(p.ingredientId);
  }
  db.prepare('DELETE FROM gw_inventory_bom WHERE product_id=?').run(productId);
  const add=db.prepare('INSERT INTO gw_inventory_bom VALUES(?,?,?)');
  for(const p of parts)add.run(productId,p.ingredientId,p.quantity);
 }
 function requirements(lines){
  const needed=new Map();
  for(const line of lines){
   for(const id of [line.id,...(line.toppings??[]).map(t=>t.id)]){
    for(const p of recipe(id))needed.set(p.ingredientId,(needed.get(p.ingredientId)??0)+p.quantity*line.quantity);
   }
  }
  return Array.from(needed,([ingredientId,quantity])=>({ingredientId,quantity})).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId));
 }
 function canCapture(lines){return shortages(requirements(lines)).length===0;}
 function capture(orderId,lines){
  const parts=requirements(lines);
  if(!parts.length)return;
  if(shortages(parts).length)throw fail(409,'No hay existencias suficientes para este carrito. Ajusta las cantidades.', 'inventory_unavailable');
  db.prepare("INSERT INTO gw_inventory_plans VALUES(?,?,'open')").run(orderId,JSON.stringify(parts));
 }
 function settle(order){
  const plan=planById.get(order.request_id);
  if(!plan||plan.state==='deducted')return;
  if(!(order.source==='web'&&['paid','cash'].includes(order.payment)||['pos','whatsapp','instagram'].includes(order.source)&&order.payment==='cash'||confirmedTransfer(order)))return;
  const parts=JSON.parse(plan.requirements);
  if(shortages(parts).length){
   // A paid order remains paid, but the whole stock deduction waits for operator review.
   db.prepare("UPDATE gw_inventory_plans SET state='hold' WHERE order_id=?").run(order.request_id);
   return;
  }
  const created=stamp();
  for(const {ingredientId:id,quantity} of parts){
   if(change.run(-quantity,id,-quantity,MAX_STOCK).changes!==1)throw Error('Stock snapshot changed during deduction');
   addMove.run('sale:'+order.request_id+':'+id,id,-quantity,'sale','Consumo según receta al registrar el pedido.',created,order.request_id);
  }
  db.prepare("UPDATE gw_inventory_plans SET state='deducted' WHERE order_id=?").run(order.request_id);
 }
 const state=id=>planById.get(id)?.state??'untracked';
 function dto(){
  return {
   ingredients:ingredientStocks.all().map(i=>({...i,lowStock:i.minimum!==null&&i.quantity<=i.minimum})),
   products:products().map(({id,name,title})=>({id,name,title,available:availability(id),recipe:recipe(id),suggestedRecipe:suggest(id)})),
   movements:db.prepare(`SELECT m.id,m.ingredient_id AS ingredientId,m.delta,m.kind,m.note,m.created,o.folio AS orderFolio
       FROM gw_inventory_moves AS m LEFT JOIN gw_orders AS o ON o.request_id=m.order_id ORDER BY m.created DESC,m.rowid DESC LIMIT 100`).all()
      .map(m=>{if(m.orderFolio===null)delete m.orderFolio;return m;})
  };
 }
 return {setupIngredient,setMinimum,lowStock,movement,setRecipe,availability,canCapture,capture,settle,state,dto};
}

