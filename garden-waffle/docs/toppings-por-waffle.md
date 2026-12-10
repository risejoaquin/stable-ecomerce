# Recetas y toppings por waffle

En el menú, **Elegir toppings** muestra solo los extras compatibles con el waffle. Los precios se suman por pieza. Caja, Cocina y la comanda conservan los extras del renglón correspondiente. El servidor valida la misma compatibilidad y vuelve a calcular el total antes de abrir Stripe. Los waffles se pueden comprar sin extras.

| Waffle | Receta sugerida por pieza | Toppings opcionales |
|---|---|---|
| Fresa y crema | 100 g de mezcla, 60 g de fresa, 35 g de crema | Fresa extra, chocolate |
| Chicken Waffle Spicy Honey | 100 g de mezcla, 100 g de pollo crujiente, 20 ml de miel picante | Miel picante extra, pollo extra |
| Pollo BBQ | 100 g de mezcla, 100 g de pollo crujiente, 20 ml de BBQ | BBQ extra, pollo extra |
| Jamón y queso | 100 g de mezcla, 45 g de jamón, 35 g de queso | Queso extra, jamón extra |
| Plátano con chocolate | 100 g de mezcla, 60 g de plátano, 20 g de chocolate | Plátano extra, chocolate extra |
| Azúcar y canela | 100 g de mezcla, 12 g de azúcar con canela | Crema extra, azúcar con canela extra |

Los extras nuevos no se venden sueltos. Chocolate de $12 conserva su compra individual y su modalidad de recogida; cuando se agrega como topping también requiere recogida. Los demás extras admiten ambas modalidades. Caja → Menú permite cambiar los precios y pausar extras.

## Venta de mostrador

En **Caja**, selecciona un waffle desde el acceso rápido o el selector de varias piezas. Puedes elegir sus toppings, agregarlo sin extras o editar la combinación antes de registrar la venta. El total, el cambio y el ticket toman los extras de cada renglón. El Chocolate de $12 también se puede vender suelto en mostrador.

## Activar descuentos de inventario

1. En **Caja → Inventario**, elige un waffle o topping y pulsa **Cargar receta sugerida**.
2. Revisa los gramajes. Si ya llevas un insumo equivalente con otra clave, cámbialo en el borrador por el insumo existente y conserva una sola clave para ese ingrediente.
3. Guarda la receta cuando esté revisada. El sistema avisa si el stock no alcanza para preparar una pieza. Los insumos nuevos se registran en cero, no como entradas ficticias. Registra las existencias contadas.
4. Repite para los extras que quieras descontar. La receta activa base y las recetas activas de los extras se suman por pieza. Las recetas sugeridas solas no descuentan inventario ni sustituyen recetas existentes.

Las medidas se proponen para iniciar y son editables. Este cambio no toca los pedidos existentes ni modifica existencias de producción. La compatibilidad predeterminada y las plantillas viven en `waffle-recipes.mjs`.
