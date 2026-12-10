# Toppings por waffle

1. En la tienda, abre un waffle y elige los toppings disponibles antes de agregarlo. Puedes dejarlo sin extras.
2. El precio del extra se suma por pieza. Si dos waffles iguales llevan opciones diferentes, aparecen en renglones separados en el carrito y en el pedido.
3. El servidor vuelve a calcular el importe con el menú vigente. Un topping agotado, un precio desactualizado o una combinación que no admite entrega no se cobra.
4. La selección queda guardada con el pedido. Caja, Cocina y la comanda indican el topping junto al waffle correspondiente.

## Recetas de inventario

En **Caja → Inventario**, se configura por separado la receta del waffle y la receta de cada topping. Para probar el flujo en una base de pruebas, por ejemplo:

- Fresa y crema: 100 g de mezcla por pieza.
- Chocolate: 20 g de chocolate por porción.
- Pedido de dos waffles con Chocolate y uno sin topping: 300 g de mezcla y 40 g de chocolate.

El ejemplo no fija porciones de venta ni existencias reales. La cocina define sus cantidades en gramos, mililitros o piezas. Si no hay una receta registrada, ese producto no descuenta un insumo supuesto.

## Criterios de prueba

- Waffle sin topping y el mismo waffle con topping no se mezclan.
- El precio del topping se suma por unidad seleccionada, no una sola vez por pedido.
- La cantidad y la receta se aplican tanto si el topping es independiente como si viene con el waffle.
- Un aviso de pago no confirmado no imprime ni descuenta; repetir el aviso válido no duplica ninguno de los dos.
- Los productos totalmente independientes y los pedidos anteriores se conservan.
