# Garden Waffle

Tienda en línea y punto de venta para una dark kitchen. Garden Waffle está en `garden-waffle/` y se ejecuta con su propia base de datos, credenciales y servicio. La aplicación reúne tienda, Caja, pedidos, Cocina e inventario.

**Accesos:** [Tienda desplegada](https://outstanding-strength-production-a9205eae.up.railway.app/) · [Caja](https://outstanding-strength-production-a9205eae.up.railway.app/caja) · [Estado del servicio](https://outstanding-strength-production-a9205eae.up.railway.app/healthz) · [Versión v1.0.0](https://github.com/risejoaquin/stable-ecomerce/releases/tag/v1.0.0)

## Qué incluye

| Área | Funciones |
| --- | --- |
| Tienda | Catálogo, toppings compatibles por waffle, carrito, recogida o entrega y seguimiento por folio. |
| Caja y pedidos | Ventas de mostrador en efectivo, cálculo del cambio, consulta por canal o folio, tickets, reimpresión y cortes de caja. |
| Cocina | Pedidos por preparar, listos para recoger o en reparto, con estado y folio. |
| Menú e inventario | Edición de precios y disponibilidad; recetas por producto, consumo de insumos y ajustes de existencias. |
| Instagram | Consulta de menú, cotización y confirmación de pedidos en la conversación autorizada; comprobantes de transferencia revisados en Caja. |
| Comandera | Impresión manual desde el navegador y cola automática por USB en Windows, si el conector está configurado. |

WhatsApp tiene un adaptador de pruebas separado; **no forma parte de los canales operativos demostrados**.

## Ejecutar en local

Requiere **Node.js 24 o superior**. Este paquete no tiene dependencias externas de npm. Desde la raíz del repositorio:

```sh
cd garden-waffle
npm run build
npm test
npm start
```

Abre [la tienda local](http://localhost:3000/) y [Caja local](http://localhost:3000/caja). El puerto puede cambiarse con `PORT`; SQLite usa `./data/garden.sqlite` por omisión.

| Variable | Para qué sirve |
| --- | --- |
| `GW_OPERATOR_KEY` | Abre el acceso a Caja. Usa una clave aleatoria privada de al menos 20 caracteres. |
| `GW_DB_PATH` | Cambia la ruta del archivo SQLite. |
| `GW_PUBLIC_URL` | Origen público del servicio, sin ruta, para integraciones que lo requieren. |
| `GW_PICKUP_ADDRESS` | Dirección pública de recogida, si se configura. |
| `GW_KITCHEN_PRINT_TOKEN` | Autoriza el conector de impresión. El conector se instala en la PC de la POS-58. |
| `GW_STRIPE_TEST_KEY`, `GW_STRIPE_WEBHOOK_SECRET` | Habilitan Stripe en el entorno de prueba. No uses claves reales en local. |

No subas claves, archivos SQLite, tickets con datos personales ni comprobantes al repositorio.

## Recorridos de demostración

1. **Compra web:** elige un waffle y sus extras, revisa el total del carrito y selecciona recogida o entrega. Para mostrar Stripe sin cobrar dinero real, usa un entorno de prueba. Abrir Checkout no equivale a confirmar un pago.
2. **Mostrador y Cocina:** registra una venta de prueba en Caja, conserva el folio y consulta ese mismo folio en Pedidos. Muestra Cocina con un pedido que esté listo para pasar a preparación. Para recuperar un ticket existente, vuelve a imprimirlo por folio, sin registrar otra venta.
3. **Pedido por Instagram:** desde el remitente autorizado, pide el menú y envía un mensaje como «Quiero un waffle de fresa para recoger; pago en efectivo». Confirma el resumen que responde el bot. El adaptador de pruebas usa Zernio y los ajustes de cuenta, perfil y remitente del entorno.
4. **Transferencia:** el operador compara el comprobante con el abono real. Una imagen por sí sola no confirma el pago. Tras aprobarlo en Caja, el pedido puede pasar a Cocina y a la cola de impresión. Consulta la [guía de cotejo](garden-waffle/docs/TRANSFER_REVIEW.md).
5. **POS-58:** conecta el USB, comprueba que Windows vea la impresora y usa **Calibrar POS-58** para imprimir sin generar una venta. **Comprobar conexión** consulta el estado del puente; **Reconectar en Windows** inicia la tarea local instalada. «Enviado a Windows» confirma la entrega a la cola, no la salida en papel. Consulta la [guía de instalación y recuperación](garden-waffle/docs/COMANDERA_WINDOWS.md).

### Integraciones y alcance

- **Stripe:** [prueba privada](garden-waffle/docs/private-stripe-trial.md) y [operación con cobros reales](garden-waffle/docs/public-stripe-live.md) son configuraciones distintas. La disponibilidad de la tienda no confirma un cargo real.
- **Instagram:** Zernio entrega eventos `message.received` a `POST /webhooks/zernio`. El entorno de pruebas se limita al perfil, la cuenta y el remitente configurados. Las funciones de pedidos, impresión y transferencia se habilitan por separado.
- **Toppings:** el servidor comprueba qué extras corresponden a cada waffle y conserva esa selección en el pedido. Véase [toppings por waffle](garden-waffle/docs/toppings-por-waffle.md).

## Pruebas, despliegue y versiones

- **Validación local:** `npm run build` comprueba la sintaxis y `npm test` ejecuta la suite. Consulta [Pruebas del piloto](garden-waffle/docs/PRUEBAS_PILOTO.md).
- **CI/CD:** [GitHub Actions](https://github.com/risejoaquin/stable-ecomerce/actions/workflows/garden-waffle.yml) valida Garden Waffle. Railway despliega desde **main**, con raíz `/garden-waffle`, un servicio independiente, volumen propio en `/app/data` y healthcheck en `/healthz`. Consulta [Despliegue continuo](garden-waffle/docs/DESPLIEGUE_CONTINUO.md).
- **Versiones:** [v0.1.0](https://github.com/risejoaquin/stable-ecomerce/releases/tag/v0.1.0) conserva el primer piloto como versión de archivo. [v1.0.0](https://github.com/risejoaquin/stable-ecomerce/releases/tag/v1.0.0) es el corte de entrega etiquetado. La etiqueta y el commit desplegado después desde `main` se identifican por separado.
- **Datos:** el piloto utiliza una instancia con SQLite. Conserva el volumen de Garden Waffle separado de otros servicios y realiza copias privadas fuera del volumen antes de actualizaciones relevantes.

Consulta la [guía de entrega del piloto](garden-waffle/docs/ENTREGA_PILOTO.md) para una revisión por recorrido.
