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
| Cocina y pausa | Muestra solo pedidos pagados: por preparar, listos/en reparto y retenidos. La pausa impide iniciar pedidos web nuevos, sin cancelar los anteriores ni bloquear mostrador | HTTP local y simulación de UI |
| Arqueo histórico | Fuera del alcance de la sucursal con una operadora; oculto en el panel, sin borrar historial | Pruebas internas preservadas |
| Recuperación de datos | Respaldar SQLite con WAL activo y cargar la copia conserva venta, precio, receta, stock y corte; el reintento conserva folio | Ensayo local con datos ficticios; no verifica respaldos ni recuperación del volumen de Railway |
| Impresión | Calibración sin una venta; reimpresión conserva folio; comanda para pedidos pagados | Automatización del diálogo; comprobar papel de 58 mm, caracteres y márgenes con el equipo |
| Instagram y Zernio | Configuración aislada; menú/cotización y confirmación sin cobrar | Adaptador local simulado; falta conectar cuenta profesional y probar DM real |
| Ficha pública de Google | El mapa en tienda no equivale a la ficha ni a su verificación | Ficha pendiente; no se inventó fecha de apertura |


## Comprobación presencial: POS-58

1. En Windows, abre la cola POS-58 y verifica que no esté pausada. Si hay trabajos atorados, anota el estado antes de cambiar nada.
2. Abre /caja, inicia sesión y, en la pestaña «Caja», pulsa «Imprimir prueba POS-58». En Chrome o Edge selecciona la impresora física POS-58, papel de 58 mm, escala 100 %, sin márgenes ni encabezados/pies. No registres una venta para calibrar.
3. En papel, comprueba que se vea la barra vertical de ambos extremos, que se lea «Canción · Café», que el nombre largo no tape el importe y que aparezcan completos «$210.50» y «FIN DE PRUEBA». Si no imprime, distingue «no llegó a la cola», «quedó atorado» y «salió con defecto».
4. Abre una venta de prueba existente y selecciona «Reimprimir copia». Verifica el mismo folio, total y cambio; no debe aparecer una venta adicional. Una impresión manual aprobada no acredita la impresión automática.
5. Registra fecha, versión desplegada, impresora, resultado y foto de la hoja de calibración. Para evidencia compartida usa la calibración ficticia, no tickets con datos personales.

## Cotejo de Railway sin registrar ventas

Desde la carpeta `garden-waffle` del **mismo commit anunciado por Railway**, ejecuta:

```bash
node scripts/check-pilot.mjs https://TU-DOMINIO-DE-PRUEBA
```

Solo hace consultas de lectura: confirma salud, presencia de Caja, catálogo y que datos del operador no se sirvan sin sesión; coteja los bytes de JavaScript y CSS. En el resultado, `stripeTestReady`, `pickupConfigured` y `mapConfigured` describen la configuración, sin certificar pagos, operación o impresión. Si los archivos no coinciden, revisa qué commit está activo en Railway; no fuerces la publicación ni retoques el volumen para corregirlo.

## Regresión de impresión y operación web

- Un pedido de Stripe sin pago confirmado no puede encolar ni reservar impresión manual.
- Domicilio por Stripe Sandbox: una Fresa y crema ($95), más $40 de envío, debe generar una comanda física con el mismo folio al aprobarse el pago. La prueba automatizada usa Stripe y conector simulados; falta observar el papel en sitio.
- Caja → Menú: crear, editar, agotar u ocultar un waffle o extra. Los extras son por pedido, requieren al menos un waffle y pueden tener su propia receta. Los cambios no alteran los folios históricos.
- Caja → Inventario: el mínimo de insumo se configura en unidades base; al alcanzar ese valor aparece el aviso y al reponer se quita. El mínimo no cambia las porciones disponibles.
- El efectivo web está apagado salvo configuración explícita `GW_WEB_CASH=1`. En una instancia QA aislada, el pedido se sigue por folio, cocina ve cuánto cobrar, y Caja debe registrar el importe completo al entregar antes de marcarlo completado. No toca Stripe. No habilitar en la tienda sin acordar cómo manejar pedidos de efectivo no recogidos o rechazados. El total diario de mostrador solo refleja ventas de Caja.
- La revisión en iPhone, un DM desde la cuenta profesional vinculada y la verificación de la ficha del negocio son pruebas externas. La integración de Instagram sigue limitada al remitente de prueba configurado.
