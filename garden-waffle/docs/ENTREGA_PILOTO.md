# Garden Waffle · Verificación para entrega

Este corte distingue el piloto alojado, la rama de pruebas y lo que hay que observar físicamente. Ninguna prueba local equivale a un cobro real ni a una aceptación del negocio.

## Estado comprobado

| Bloque | Evidencia | Límite |
|---|---|---|
| Railway | Corte `e2dc3e5` verificado el 7 de diciembre de 2026: logo, fotos, mapa y textos actualizados. | Stripe no acepta cobros reales. |
| Tienda | En Chrome se comprobó sumar, restar y quitar la última pieza, y abrir el mapa. | Falta comprobar Safari en iPhone físico. |
| Recoger y domicilio | Pruebas automáticas del flujo confirmado y preparado, pedido completado, y envío de $40 solo en domicilio. Hay pruebas previas en Stripe sandbox con ambos recorridos. | La suite actual simula a Stripe; no se ejecutó un pago vivo. |
| Caja e inventario | Pruebas de venta de mostrador, cambio, receta, descuento único, historial y arqueo. En ensayos locales, restaurar la copia SQLite conserva ventas, recetas y turno. | Falta verificación con sesión de operador en el piloto. El ensayo no se hizo sobre el volumen alojado. |
| Recuperación | Publicados en `e2dc3e5`: reconfirmación por precio cambiado, reintentos, actualización de Cocina y verificación reproducible. 77 pruebas del corte publicado. | No equivale a certificación con equipo físico o terceros. |
| Impresión | Joaquín confirmó la página de Windows y un ticket físico de una versión previa. El candidato prueba apertura de diálogo y conservación de folio sin otra venta. | Falta papel tras el ajuste final de 42 mm. Cola de Cocina que se actualiza no significa impresión automática. |
| Instagram y Google | Adaptador de Zernio probado con eventos simulados y un perfil separado. Mapa visible en tienda con punto de recogida. | Falta cuenta profesional vinculada, DM real y ficha verificada. |

## Siguiente ronda de aceptación

1. **iPhone:** abre la tienda, agrega los dos waffles, cambia una cantidad, quita una pieza y verifica que no se desplace la página lateralmente; cambia de Recoger a Domicilio y de regreso. Comprueba que solo Domicilio añade $40 y requiere dirección. No necesitas pagar.
2. **Caja:** con sesión de operador, empieza por revisar Menú, Inventario y Cocina sin modificar datos. El alcance de una operadora no incluye arqueo. En un entorno separado, prueba una venta de $95, efectivo de $100, cambio de $5 y un folio único. En Cocina revisa que el pedido pagado muestre sus piezas y estado. Pausa la web y verifica que la venta de Caja y los pedidos ya recibidos sigan activos.
3. **POS-58:** en Caja pulsa «Calibrar POS-58». Comprueba márgenes, texto completo y decimales. Reimprime una venta ficticia existente y compara folio, total y cambio. Sigue [la guía física](PRUEBAS_PILOTO.md#comprobación-presencial-pos-58). Distingue salida en papel de envío a cola.
4. **Instagram:** cuando la titular conecte la cuenta profesional de Garden Waffle al perfil correcto, autoriza un remitente de prueba. Desde él valida `menú → cotización → confirmar → registro único en Cocina/Pedidos` según el estado del pago. No suplas la prueba real con una captura simulada.
5. **Liberación:** compara el commit esperado con Railway, ejecuta el cotejo de solo lectura y registra fecha, versión, caso, resultado y evidencia. No publiques el candidato encima de una sesión de pruebas ajena, ni habilites cobros reales como parte de la verificación.

## Evidencias

- [Piloto: tienda](https://outstanding-strength-production-a9205eae.up.railway.app/)
- [Piloto: Caja](https://outstanding-strength-production-a9205eae.up.railway.app/caja)
- [Versión publicada e2dc3e5](https://github.com/risejoaquin/stable-ecomerce/commit/e2dc3e58b470e8777fdc37fed561248f0214f646)
- [Capturas disponibles](https://docs.google.com/document/d/1hSjVg3kfwoZbq4exgPwjg_j5b3YfPy-FlB2WL66vkQs/edit?tab=t.0), conservadas en el Drive original.

El aviso de stock bajo es un cambio de la rama de revisión, no del despliegue descrito arriba. La regla es «existencia igual o menor al mínimo» en g, ml o piezas; no descuenta inventario ni modifica recetas.
