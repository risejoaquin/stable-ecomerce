import {test} from 'node:test';
import assert from 'node:assert/strict';
import {quote} from '../domain.mjs';
import {openStore} from '../store.mjs';

test('Seis recetas editables no dan de alta existencias ni bloquean la venta sin activarlas',()=>{
 const db=openStore(':memory:',{pickupChocolateCents:1200,curatedRecipes:true});
 try{
  const current=db.inventory.dto();
  const expected={fresa:['gw-mezcla','gw-fresa','gw-crema'],pollo_picante:['gw-mezcla','gw-pollo','gw-miel'],pollo_bbq:['gw-mezcla','gw-pollo','gw-bbq'],jamon_queso:['gw-mezcla','gw-jamon','gw-queso'],platano_chocolate:['gw-mezcla','gw-platano','gw-chocolate'],azucar_canela:['gw-mezcla','gw-canela']};
  assert.deepEqual(current.ingredients,[]);
  for(const [id,ingredientIds] of Object.entries(expected)){
   const p=current.products.find(p=>p.id===id);
   assert.deepEqual(p.suggestedRecipe.map(i=>i.ingredientId),ingredientIds);
   assert.deepEqual(p.recipe,[]);assert.equal(p.available,null);
  }
  const suggested=current.products.find(p=>p.id==='fresa').suggestedRecipe;
  const save=ingredients=>db.zTransaction(()=>db.inventory.setRecipe('fresa',{ingredients,addSuggestedIngredients:true}));
  assert.throws(()=>save([...suggested,{ingredientId:'arbitrario',quantity:4}]),/no localizado/i);
  assert.deepEqual(db.inventory.dto().ingredients,[]);
  save(suggested.map(p=>p.ingredientId==='gw-fresa'?{...p,quantity:55}:p));
  assert.equal(db.inventory.dto().products.find(p=>p.id==='fresa').recipe.find(i=>i.ingredientId==='gw-fresa').quantity,55);
  assert.equal(db.inventory.dto().ingredients.every(i=>i.quantity===0),true);
  assert.equal(db.inventory.availability('fresa'),0);
 }finally{db.close();}
});

test('Compatibilidad se aplica también a cotizaciones directas; chocolate individual conserva recoger',()=>{
 const db=openStore(':memory:',{pickupChocolateCents:1200,curatedRecipes:true});
 try{
  const products=db.catalog();
  const single=(id,mode,toppings)=>quote([{id,quantity:1,toppings}],mode,{products}).total;
  assert.throws(()=>single('fresa','pickup',['extra_bbq']),{code:'topping_incompatible'});
  assert.throws(()=>single('extra_fresa','pickup'),/junto con un waffle/);
  assert.equal(single('pollo_picante','delivery',['extra_miel_picante']),15700);
  assert.equal(single('chocolate_recoger','pickup'),1200);
  assert.throws(()=>single('chocolate_recoger','delivery'),/solo está disponible para recoger/);
 }finally{db.close();}
});
