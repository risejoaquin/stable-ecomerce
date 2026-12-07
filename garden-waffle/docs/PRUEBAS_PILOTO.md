# Garden Waffle · Matriz de pruebas del piloto

Ejecución reproducible: Node 24, `npm run build && npm test`. Las pruebas locales usan bases SQLite desechables y datos ficticios. Cuando interviene Stripe, las solicitudes y eventos llevan identificadores de prueba y el proveedor está simulado en esta suite: no se cargan tarjetas ni se contacta a Stripe en esas pruebas. Un caso aprobado localmente no acredita por sí mismo que funcione la integración real.

| Caso | Evidencia / criterio | Ámbito |
| --- | --- | --- |
| Agregar, reducir y quitar la última pieza | Iconos oscuros; + pasa a 2 piezas y MXN 190; − pasa a 1 y a 0 | Chrome en tienda publicada desde `afbd6ac`, más automatización; iPhone físico pendiente |
| Punto de recogida | Dirección aprobada, mapa embebido y enlace «Cómo llegar» | Visualizado en la tienda publicada |
| Menú editable | Acceso de operador, precio nuevo, producto agotado/reanudado, edición simultánea protegida y reinicio persistente | HTTP local y simulación de UI; no se modificó el catálogo publicado durante el cotejo |
| Carrito obsoleto | No inicia un cobro nuevo al cambiar el precio; un intento ya abierto mantiene el monto original | HTTP local, Stripe simulado |
| Recoger y entregar | Al cobrar quedan en Cocina; estados correctos, MXN 40 solo en domicilio; seguimiento sin datos privados | Flujos completos HTTP con Stripe simulado; pagos sandbox previos documentados en evidencias visuales |
| Mostrador y caja | Total, cambio, folio único y venta en efectivo diferenciada de Stripe | Flujo completo HTTP local |
| Recetas e inventario | Ajustes, porciones, ningún doble descuento con reintento; pedido pagado retenido si faltan insumos | HTTP local con stock ficticio; sin alterar existencias del piloto alojado |
| Arqueo | Fondo + ventas desde apertura = esperado; el conteo muestra sobrante/faltante; cierre no duplicable e historial | HTTP local con SQLite y simulación de UI; no se registraron cortes falsos alojados |
| Recuperación de datos | Respaldar SQLite con WAL activo y cargar la copia conserva venta, precio, receta, stock y corte; el reintento conserva folio | Ensayo local con datos ficticios; no verifica respaldos ni recuperación del volumen de Railway |
| Impresión | Calibración sin una venta; reimpresión conserva folio; comanda para pedidos pagados | Automatización del diálogo; comprobar papel de 58 mm, caracteres y márgenes con el equipo |
| Instagram y Zernio | Configuración aislada; menú/cotización y confirmación sin cobrar | Adaptador local simulado; falta conectar cuenta profesional y probar DM real |
| Ficha pública de Google | El mapa en tienda no equivale a la ficha ni a su verificación | Ficha pendiente; no se inventó fecha de apertura |
