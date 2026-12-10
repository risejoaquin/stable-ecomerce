# Prueba privada de Stripe en modo real
Use un servicio Railway separado con el directorio `garden-waffle`, un volumen vacío dedicado y una URL HTTPS propia. No reutilice las variables, la base de datos, el conector de la impresora, ni el dominio de la tienda pública.

Variables del servicio privado, nunca en Git ni en mensajes:
- `GW_STRIPE_PRIVATE_TRIAL=1`
- `GW_PUBLIC_URL` y `GW_STRIPE_PRIVATE_ORIGIN`: mismo origen HTTPS exacto, sin ruta ni barra final.
- `GW_DB_PATH=/data/stripe-private.sqlite`: montar volumen propio en `/data`.
- `GW_STRIPE_PRIVATE_OPERATOR_KEY`: secreto exclusivo de esta prueba, 24 caracteres como mínimo.
- `GW_STRIPE_PRIVATE_MAX_CENTS`: límite real por pedido, de 1000 a 100000 centavos MXN; elegir el presupuesto autorizado.
- `GW_STRIPE_LIVE_KEY` y `GW_STRIPE_LIVE_WEBHOOK_SECRET`: restringir privilegios y usar credenciales separadas de sandbox.

El destino Stripe de modo real es `https://<origen privado>/webhooks/stripe`. Suscribir los eventos `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated` y `refund.failed`. La app valida firma, modo, sesión, monto, moneda e identificador de pedido. Checkout solo acepta tarjeta en la prueba.

Iniciar sesión en `/caja` en el propio dominio privado y abrir `/` en el mismo navegador. Sin sesión no se cobra ni se consulta un folio de prueba. El invitado ve el menú y una indicación de acceso privado, no dispone de cobro. El operador debe confirmar el aviso de cargo real antes de abrir Checkout. No se prepara, entrega, descuenta stock ni imprime; queda disponible el reembolso de la prueba desde la sesión privada. La tienda pública conserva sandbox aunque haya credenciales live presentes sin el opt-in/audiencia privada.

Antes de desactivar, revisar en Stripe si queda alguna sesión abierta, pago o reembolso pendiente. No borrar los registros ni quitar credenciales antes de conciliar. La protección de folios privados y el bloqueo operativo persisten para pedidos etiquetados live; el endpoint del modo simulado no completa webhooks reales.
