# Stripe real en la tienda pública Garden Waffle
Este cambio no activa cobros con solo desplegarlo. Sin el opt-in explícito, continúa el Stripe de prueba.

## Activar en el servicio Railway existente
1. Conservar la URL pública, volumen/SQLite, catálogo, Caja y conector de impresión del servicio Garden Waffle; respaldar el volumen antes de migrar. En Stripe confirmar que la cuenta SolidBit correcta tiene cargos habilitados.
2. Crear un destino de eventos **de producción** de **Tu cuenta** en `https://<dominio-exacto>/webhooks/stripe`: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed`. No se conmuta ni reutiliza la firma sandbox para eventos reales.
3. Configurar en Railway: `GW_PUBLIC_URL` con el origen HTTPS canónico; `GW_STRIPE_LIVE_KEY` (preferir clave restringida con Checkout Sessions, Refunds y lectura de Account), `GW_STRIPE_LIVE_ACCOUNT_ID` (identificador de cuenta `acct_…`) y `GW_STRIPE_LIVE_WEBHOOK_SECRET`. Conceder solo las operaciones requeridas por Checkout y reembolsos. No pegar secretos en Git, chat ni logs.
4. Dejar `GW_STRIPE_PRIVATE_TRIAL` apagada y confirmar `GW_STRIPE_LIVE=1` al habilitar público. Si falta un valor, la cuenta no coincide o tiene cargos deshabilitados, no se crea ningún Checkout. Una pestaña cargada en sandbox necesita refrescar antes de poder iniciar un pago real. `GW_STRIPE_TEST_KEY` y `GW_STRIPE_WEBHOOK_SECRET` se conservan para una reconfiguración explícita, nunca se usan de respaldo en vivo.

En vivo el checkout admite tarjeta, usa precios del catálogo en MXN y manda a Cocina solo tras validar una sesión pagada. Un folio sandbox antiguo no se vuelve real ni genera trabajo en la operación real; puede consultarse como histórico, nunca reembolsarse con la clave real. El flujo de prueba privada se conserva como opción separada y excluyente, con una DB y autenticación propias.

## Verificación y reversión
- Confirmar cuenta autorizada, modo visible, eventos firmados y no impresión previa al cobro; después de un pago autorizado, comprobar rastreo, inventario, preparación e impresión del folio. Confirmar papel físicamente; el estado Windows solo significa enviado al spooler.
- Si hace falta detener órdenes nuevas, pausar **Pedidos web** en Caja. Conservar temporalmente el modo y webhook reales para terminar de recibir eventos y conciliar pedidos, y solo después volver al modo de prueba. El cambio de modo no reabre ni mueve pedidos al otro entorno.
