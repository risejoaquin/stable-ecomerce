# Garden Waffle · piloto aislado

Este paquete pertenece a la rama Garden Waffle del repositorio Stable E-Commerce. No modifica la app raíz de Selfcare. La demo toma como referencia el flujo Figma del proyecto. Menú, precios, datos y tickets son **de prueba**, no aptos para una venta real. Se adaptó el manejo de centavos y la llave idempotente de la caja de Stable E-Commerce; no se copiaron clientes, sesiones ni secretos.

## Local
Node 24; no requiere instalar dependencias.
```sh
npm test
npm start
```
La aplicación abre en el puerto 3000. Caja y reimpresión: abre `/caja`. Para caja, define `GW_OPERATOR_KEY` con un secreto aleatorio de al menos 20 caracteres; no se incluye en el repo. Para Stripe, solo acepta `GW_STRIPE_TEST_KEY`, `GW_STRIPE_WEBHOOK_SECRET` y `GW_PUBLIC_URL` (origen HTTPS sin ruta). Webhook POST `/webhooks/stripe`: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated` y `refund.failed`. Probar con datos ficticios. Sin credenciales, el checkout y la caja se cierran en lugar de simular pagos.

## Railway
Servicio nuevo, rama `feat/garden-waffle`, carpeta raíz `/garden-waffle`. Un único proceso y una única réplica. Para persistir entre despliegues, crear volumen exclusivo y montarlo en `/app/data`; usar `GW_DB_PATH=/app/data/garden.sqlite`. Healthcheck `/healthz`. Al actualizar una base anterior que aún no admite el canal WhatsApp, se escribe una copia verificada antes de modificar el esquema, junto al SQLite: con la ruta habitual será `/app/data/garden.sqlite.pre-wa-v1.sqlite`. Hace falta espacio libre para esa copia; si no se confirma, no se inicia la migración. Se reutiliza un solo nombre; no vuelve a copiar después de migrar. Mantenerla privada: contiene los registros previos. No equivale a una copia fuera del volumen. No montar ningún volumen ni reutilizar variables de Selfcare. SQLite exclusivo es para el piloto de una sola instancia; migrar a Postgres aislado si se necesitan varias réplicas o transacciones concurrentes más complejas.

## Alcance de este corte
Catálogo, carrito, modalidades, Checkout de Stripe test con webhook si se configura, caja con ticket imprimible y lista de pedidos. No habilita pagos vivos ni reproduce todo Figma. El adaptador de Instagram permanece apagado hasta configurar sus variables en el entorno de prueba. Antes de uso comercial, agregar catálogo aprobado, horario según alcance, cuenta y roles por operador, mecanismos de gestión de datos personales, cobertura de entrega, observabilidad y pruebas de los proveedores reales.


## Instagram en modo de pruebas
- Suscribir `message.received` en Zernio al endpoint `POST /webhooks/zernio`. Usa `GW_ZERNIO_WEBHOOK_SECRET` (mínimo 20 caracteres), `GW_ZERNIO_API_KEY`, `GW_ZERNIO_PROFILE_ID`, `GW_ZERNIO_ACCOUNT_ID` y `GW_ZERNIO_TEST_SENDER_ID`; limitar el webhook de Zernio al mismo perfil y cuenta.
- Sin un DM de la cuenta, perfil y remitente permitidos, no se envía ni se registra nada. Usa el ID de `message.sender.id` de la cuenta de QA autorizada, no un @usuario ni una credencial. No hay forma de saltarse la restricción del remitente.
- Contrato: firma HMAC sobre el cuerpo, deduplicación, y salida por el endpoint oficial de Inbox como { accountId, message }. Los eventos de prueba del panel se reconocen sin responder.
- Con las variables configuradas y sin `GW_ZERNIO_IG_ORDER_QA=1`, Instagram solo muestra `MENÚ`; no cotiza ni confirma pedidos. El evento de diagnóstico del proveedor se ignora sin respuesta.
- Con `GW_ZERNIO_IG_ORDER_QA=1`, desde el remitente permitido: `PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: recoger; Nombre: QA; Pago: efectivo`, luego `CONFIRMO <código>`. Para domicilio agrega `Dirección: Calle ficticia`; el servidor suma $40. El CRM sigue el pedido de prueba como Instagram y **efectivo por cobrar**; no inicia Stripe ni contacto saliente fuera de la conversación. La pausa de nuevos pedidos lo detiene, y no confirma si cambió el precio o se agotó.
- El pedido, consumo de receta configurada y alta única de comanda usan la misma transacción. Para QA, prueba solo con insumos ficticios o un producto de prueba sin receta real. Si el token del puente de impresión está configurado, se encola una sola comanda. La cola se puede acreditar sin papel: la reclamación en Windows o reserva manual de Instagram exige además `GW_ZERNIO_IG_PRINT_QA=1`. Antes de activar impresión real, acuerda la prueba física y revisa estado, folio y papel. La comanda sale como **COMANDA PRUEBA · INSTAGRAM · NO PREPARAR**, sin datos de cliente.
- Las órdenes antiguas de Instagram y sus saldos se conservan. No se convierte una cotización previa en pedido de efectivo, ni se envían respuestas antiguas o para otro remitente de QA. No configurar `GW_ZERNIO_WA_*` para una prueba que sea solo Instagram.
- Envío incierto queda registrado como `unknown` sin reintento automático ni mensajes duplicados intencionales. No se guardan textos de conversación ni URLs de adjuntos; se conservan datos del borrador/pedido de prueba. Antes de producción definir caducidad, borrado de datos y monitor de fallos.
- Referencias: https://docs.zernio.com/webhooks y https://docs.zernio.com/webhooks/inbox/message-received.

## Impresión de prueba
El ticket imprime solo su contenido en un ancho útil de 42 mm para papel POS-58. En el diálogo del navegador elige la impresora física, papel térmico vertical y quita encabezados/pies si el controlador los agrega. El navegador no garantiza impresión silenciosa ni corrige la cola de Windows. Imprimir prueba POS-58 no registra ninguna venta. Reimprimir un ticket existente no crea otra venta.

### Acceso, caja, CRM y reembolsos
- En `/caja`, el operador inicia sesión con la credencial de piloto configurada en Railway. La sesión usa una cookie segura y caduca tras 8 horas o al reiniciar el servicio; se puede cerrar manualmente. No se aceptan llaves como token de acceso a las operaciones de caja.
- La caja registra ventas de efectivo, calcula el cambio y permite imprimir o reimprimir un ticket de 58 mm. El CRM consulta pedidos Web, Mostrador e Instagram; filtra por canal, pago, folio o nombre.
- En pedidos Web pagados con Stripe de prueba, el operador puede reembolsar una parte o el remanente. Conciliar consulta el estado registrado en Stripe, incluidos reembolsos autorizados desde Workbench. Cuando se active la conciliación por eventos, conserva los dos eventos Checkout y añade `refund.created`, `refund.updated` y `refund.failed` al mismo destino dedicado de prueba.
- Nunca usar claves live en este piloto. Antes de entregarlo, prueba un ticket en la POS-58 local y una conversación real con el Instagram profesional de Garden Waffle.

### Operación piloto de recogida y domicilio
- Configurar `GW_PICKUP_ADDRESS` con la dirección pública aprobada antes del piloto. El sitio la muestra junto al enlace de indicaciones; no solicita la ubicación del cliente.
- Catálogo listo para revisión (MXN): Fresa y crema $95; Chicken Waffle Spicy Honey $105; Pollo BBQ $105; Jamón y queso $89; Plátano con chocolate $99; Azúcar y canela $79. Domicilio añade 4000; recogida no añade cargos de envío. Los pedidos antiguos conservan sus productos y totales originales.
- El pedido web avanza desde Recibido a En preparación solo después del pago confirmado por Stripe Test. Después sigue Listo para recoger o En camino, y finalmente Entregado. El seguimiento público no muestra datos privados ni identificadores del proveedor.
- Los tickets imprimen en 42 mm de ancho de contenido dentro del papel de 58 mm. La calibración no crea un pedido. Una nueva prueba en papel sigue siendo necesaria para verificar el ajuste y distinguir un artefacto del navegador de uno del controlador de Windows.

### Caja, cocina e inventario del piloto
- En Caja se muestra **Efectivo registrado hoy** en horario de Sonora: número de ventas de mostrador y total neto de cambio, no saldo físico ni corte contable. No incluye Stripe.
- El operador puede pausar los pedidos **web nuevos**. El carrito sigue consultable, caja no se bloquea y Stripe puede finalizar pedidos ya iniciados. Esto no abre ni cierra la operación real.
- **Inventario:** registra insumos en gramos (`g`), mililitros (`ml`) o piezas (`pz`), entradas y ajustes con motivo. No se cargan existencias ficticias.
- **Recetas BOM:** asigna consumo por waffle. Sin receta, el producto de piloto sigue visible y no descuenta stock. Con receta configurada, el stock determina cuántas porciones quedan. Se conserva la receta calculada de cada pedido al iniciar el cobro.
- Caja en efectivo y Stripe de prueba pagado descuentan una vez. Si otro pedido consume el último stock entre el inicio del cobro y la confirmación, el pedido que ya pagó queda retenido en inventario sin perder el pago; repón insumos y reintenta el descuento desde el pedido. Los reembolsos no reponen ingredientes automáticamente.
- Cocina muestra pedidos pagados por preparar, para recoger o en reparto; la comanda térmica requiere el diálogo del navegador. La impresión automática y el resultado en papel siguen siendo verificaciones separadas.
- En **Caja → Menú** cambia el precio en MXN o marca un waffle como agotado manualmente. Una receta sin insumos sigue agotada aunque se quite la pausa manual. El cambio no modifica ventas previas ni sesiones de Stripe ya iniciadas. Si un cliente confirma con un precio anterior, la web actualiza el carrito y solicita otra confirmación; Instagram indica cómo volver a cotizar.
- En **Caja → Corte de caja**, abre un turno con el fondo físico inicial. El esperado suma exclusivamente ventas de mostrador cobradas en efectivo y registradas después de abrir; no incorpora Stripe, Instagram ni ventas anteriores sin turno. Introduce el efectivo contado y guarda la nota si hay una diferencia. Si entra una venta antes del cierre, refresca el esperado y revisa la diferencia antes de confirmar. Los cierres ya registrados aparecen en el historial y no se sobrescriben.

### Comandera automática por USB en Windows
Consulta [Comandera automática en Windows](docs/COMANDERA_WINDOWS.md). La impresión manual de Caja no requiere esa configuración.

### WhatsApp de Zernio: pedido y comanda en el piloto

- Vincula únicamente un número de **Garden Waffle** en un perfil de Zernio autorizado, con su ID de cuenta real en Zernio. No uses un número, perfil de cuenta conectado, secreto ni suscripción de otra marca. El sandbox compartido de Zernio sin `account.profileId` no cumple el filtro del piloto.
- Configura una suscripción autenticada de Zernio a `message.received` en `POST /webhooks/zernio/whatsapp`, con `profileIds` y `accountIds` restringidos a esa conexión. Variables del servidor exclusivas del canal: `GW_ZERNIO_WA_PROFILE_ID`, `GW_ZERNIO_WA_ACCOUNT_ID`, `GW_ZERNIO_WA_TEST_SENDER_ID` (exactamente `message.sender.id` del tester), `GW_ZERNIO_WA_WEBHOOK_SECRET` (mínimo 20 caracteres) y `GW_ZERNIO_WA_API_KEY` de permisos mínimos a ese perfil. Sin los cinco valores no se activa. El webhook de Instagram mantiene sus propias variables y URL.
- El remitente de pruebas inicia el DM; escribe `MENU` y luego `PEDIDO; Producto: fresa; Cantidad: 1; Modalidad: entrega; Nombre: QA; Dirección: Calle ficticia; Pago: efectivo`. La cotización toma menú activo, stock y tarifa del negocio en el servidor. `CONFIRMO <código>` crea una sola orden de prueba en Caja/CRM, canal **WhatsApp**, **efectivo por cobrar**, nunca “pagado” hasta que el operador registre lo que recibió. La pausa de pedidos web también detiene nuevas confirmaciones WhatsApp. Si el precio cambió o se agotó el producto, no confirma.
- Mientras se tenga habilitada la cola, la confirmación guarda pedido, inventario y una sola comanda en la misma transacción. Un evento repetido o confirmar el mismo código no duplica el pedido, consumo ni comanda. La cola de WhatsApp imprime **COMANDA PRUEBA — NO PREPARAR**, sin teléfono, dirección ni nombre, solo con conector autorizado y el ticket aún elegible. No conectes una impresora real para una certificación simulada salvo que se haya acordado la prueba física. Solo se responde a DMs recientes del remitente permitido; no se inicia contacto, ni se envían plantillas, ni se cobra por Stripe o por transferencia en este flujo.
- `npm test` usa webhooks firmados de prueba, respuestas Zernio simuladas y reclama la cola desde un conector ficticio; no representa un mensaje real ni que salió papel. Antes de activar: confirma acceso a un número Garden Waffle, alcances de webhook, facturación, etiqueta de prueba y evidencia individual de DM, folio, cola y POS-58.

Para revisión visual del nuevo menú, las fotos solo se anuncian en `/api/catalog` si están presentes en `public/brand/`: `fresa-y-crema.webp`, `chicken-spicy-honey.webp`, `pollo-bbq.webp`, `jamon-y-queso.webp`, `platano-chocolate.webp` y `azucar-canela.webp`. Si falta alguna, el sitio usa su ilustración local sin enlazar un archivo inexistente. El menú web y `MENÚ` de Zernio leen el mismo nombre y precio vigente; editar precios en el panel conserva la prioridad sobre los defaults y no cambia las órdenes históricas. Las cuatro altas aparecen por el catálogo base, sin modificar ni inventar insumos o recetas. Preparado para revisión, no autoriza publicación de estos productos ni ventas en un canal real por sí solo.
