# Garden Waffle · piloto aislado

Este paquete pertenece a la rama Garden Waffle del repositorio Stable E-Commerce. No modifica la app raíz de Selfcare. La demo toma como referencia el flujo Figma del proyecto. Menú, precios, datos y tickets son **de prueba**, no aptos para una venta real. Se adaptó el manejo de centavos y la llave idempotente de la caja de Stable E-Commerce; no se copiaron clientes, sesiones ni secretos.

## Local
Node 24; no requiere instalar dependencias.
```sh
npm test
npm start
```
La aplicación abre en el puerto 3000. Para caja, define `GW_OPERATOR_KEY` con un secreto aleatorio de al menos 20 caracteres; no se incluye en el repo. Para Stripe, solo acepta `GW_STRIPE_TEST_KEY`, `GW_STRIPE_WEBHOOK_SECRET` y `GW_PUBLIC_URL` (origen HTTPS sin ruta). Webhook POST `/webhooks/stripe`: `checkout.session.completed` y `checkout.session.async_payment_succeeded`. Probar con datos ficticios. Sin credenciales, el checkout y la caja se cierran en lugar de simular pagos.

## Railway
Servicio nuevo, rama `feat/garden-waffle`, carpeta raíz `/garden-waffle`. Un único proceso y una única réplica. Para persistir entre despliegues, crear volumen exclusivo y montarlo en `/app/data`; usar `GW_DB_PATH=/app/data/garden.sqlite`. Healthcheck `/healthz`. No montar ningún volumen ni reutilizar variables de Selfcare. SQLite exclusivo es para el piloto de una sola instancia; migrar a Postgres aislado si se necesitan varias réplicas o transacciones concurrentes más complejas.

## Alcance de este corte
Catálogo, carrito, modalidades, Checkout de Stripe test con webhook si se configura, caja con ticket imprimible y lista de pedidos. No habilita pagos vivos, no conecta Zernio/Instagram y no reproduce todo Figma. Antes de uso comercial, agregar catálogo aprobado, inventario/horario según alcance, cuenta y roles por operador, mecanismos de gestión de datos personales, cobertura de entrega, observabilidad y pruebas de los proveedores reales.
