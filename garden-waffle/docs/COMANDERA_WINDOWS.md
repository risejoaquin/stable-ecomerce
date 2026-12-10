# Comandera automática en Windows

El conector envía dos tipos de papel: un **ticket de mostrador** al registrar la venta, y una **comanda de cocina** al cobrar un pedido web. Los dos tienen respaldo manual. Stripe sigue en modo de pruebas; por eso la comanda web dice «COMANDA SIMULADA / NO PREPARAR». No se cambia el controlador de Windows ni se usa la impresora predeterminada.

## Preparación y prueba física

1. En el equipo conectado por USB, conserva la cola **POS-58** y el formato de **58 mm** que ya imprimieron el ticket manual. Ejecuta la calibración sin venta, desde Windows PowerShell 5.1 en el directorio del script:

   ```powershell
   .\garden-waffles-print.ps1 -Site 'https://outstanding-strength-production-a9205eae.up.railway.app' -Printer 'POS-58' -Calibration
   ```

   Si no toma el papel correcto, selecciona el tamaño de 58 mm en las preferencias de esa sola cola o usa `-PaperForm` con el nombre exacto. Verifica que salgan título, folio, modalidad y producto sin cortes. No cambies la política de ejecución del equipo; usa los mecanismos de ejecución autorizados.

2. Un administrador crea un secreto aleatorio de 32 bytes, representado por 64 caracteres hexadecimales, y lo configura **solo** en la variable `GW_KITCHEN_PRINT_TOKEN` del servicio correcto. No usar la contraseña de Caja ni guardar el secreto en GitHub o en el script. Por ejemplo, para crearlo localmente en una consola privada de PowerShell:

   ```powershell
   $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
   $bytes = New-Object byte[] 32
   try { $rng.GetBytes($bytes); ([BitConverter]::ToString($bytes)).Replace('-','').ToLowerInvariant() }
   finally { $rng.Dispose() }
   ```

3. En Windows, inicia el conector sin `-Calibration` y escribe el mismo secreto cuando te lo pida. Solo se mantiene en memoria durante la sesión. Deja abierta esa consola. No necesita abrir Caja ni recibir tráfico entrante. `Ctrl+C` detiene el conector; la opción manual sigue en Caja.
4. En Caja comprueba que diga **Conector de Windows conectado**. Registra una venta ficticia en el entorno de pruebas: dos Fresa y crema y dos Chicken Waffle Spicy Honey según el menú actual ($400), con $500 de efectivo. Sin tocar Imprimir, confirma un solo ticket, cambio de $100 y folio correcto. No hace falta volver a registrar una venta que ya quedó guardada.
5. Desde la tienda, crea un pedido ficticio y confirma la tarjeta de prueba de Stripe. Sin pulsar Imprimir, verifica que salga **una** comanda, que el folio coincida y que tenga modalidad, productos y cantidades. En Caja → Cocina confirma «Enviada a Windows». Eso significa que Windows aceptó el trabajo, no que confirmó papel físicamente.
6. Con el conector apagado, paga otro pedido ficticio. En Cocina elige la impresión manual; al reconectar, ese folio no debe volver a salir. Si ya se estaba enviando o se perdió su confirmación, revisa Windows y el papel antes de reimprimir. Para desactivar la función y dejar de crear nuevos trabajos, retira la variable de impresión del servicio y vuelve a desplegar. No hace falta cambiar el controlador.

El servidor encola solo ventas de mostrador nuevas y pedidos web con pago confirmado nuevo, no carga ventas históricas. Los trabajos esperando más de 30 minutos y los envíos sin respuesta después de dos minutos pasan a revisión; no se reimprimen solos. La llave del conector solo da acceso a la comanda, sin domicilio, nombre, credenciales ni datos de tarjeta; el ticket de mostrador sí lleva total, efectivo y cambio. No la compartas con clientes.
