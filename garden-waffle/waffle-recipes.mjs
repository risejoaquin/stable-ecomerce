// Editable menu defaults; grams and milliliters are proposed portions, not stock.
const ingredients={
 mezcla:['Mezcla para waffle','g'], fresa:['Fresa','g'], crema:['Crema dulce','g'],
 chocolate:['Salsa de chocolate','g'], platano:['Plátano','g'], canela:['Azúcar con canela','g'],
 pollo:['Pollo crujiente','g'], miel:['Miel picante','ml'], bbq:['Salsa BBQ','ml'],
 jamon:['Jamón','g'], queso:['Queso','g']
};
const waffles={
 fresa:{ingredients:{mezcla:100,fresa:60,crema:35},toppings:['extra_fresa','chocolate_recoger']},
 pollo_picante:{ingredients:{mezcla:100,pollo:100,miel:20},toppings:['extra_miel_picante','extra_pollo']},
 pollo_bbq:{ingredients:{mezcla:100,pollo:100,bbq:20},toppings:['extra_bbq','extra_pollo']},
 jamon_queso:{ingredients:{mezcla:100,jamon:45,queso:35},toppings:['extra_queso','extra_jamon']},
 platano_chocolate:{ingredients:{mezcla:100,platano:60,chocolate:20},toppings:['extra_platano','chocolate_recoger']},
 azucar_canela:{ingredients:{mezcla:100,canela:12},toppings:['extra_crema','extra_canela']}
};
const extras={
 extra_fresa:['Fresa extra','fresa',30,1200],
 extra_miel_picante:['Miel picante extra','miel',15,1200],
 extra_pollo:['Pollo extra','pollo',50,2500],
 extra_bbq:['Salsa BBQ extra','bbq',15,1200],
 extra_queso:['Queso extra','queso',25,1200],
 extra_jamon:['Jamón extra','jamon',25,1200],
 extra_platano:['Plátano extra','platano',30,1200],
 extra_crema:['Crema extra','crema',20,1200],
 extra_canela:['Azúcar con canela extra','canela',8,800]
};
export const toppingCatalog=Object.entries(extras).map(([id,[name,,,cents]])=>({
 id,name,title:name,cents,kind:'topping',modifierOnly:true,tag:'Extra',description:'Porción adicional para waffles compatibles.',hidden:false
}));
export function allowedToppings(id){return Object.hasOwn(waffles,id)?[...waffles[id].toppings]:[];}
export function suggestedRecipe(id){
 const parts=Object.hasOwn(waffles,id)?waffles[id].ingredients:id==='chocolate_recoger'?{chocolate:20}:
  Object.hasOwn(extras,id)?{[extras[id][1]]:extras[id][2]}:null;
 return Object.entries(parts??{}).map(([key,quantity])=>{
  const [name,unit]=ingredients[key];
  return {ingredientId:'gw-'+key,name,unit,quantity};
 });
}
