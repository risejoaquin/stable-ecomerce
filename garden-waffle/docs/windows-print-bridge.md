# Comandera automática en Windows

Arranca el puente en la computadora que tiene conectada la comandera y bajo el usuario de Windows que ve la cola. Usa Windows PowerShell 5.1. En la carpeta de Garden Waffles:

```powershell
.\scripts\garden-waffles-print.ps1 -Site "https://outstanding-strength-production-a9205eae.up.railway.app/" -Printer "POS-58"
```

Pega el token cuando lo solicite el programa; no lo pongas en el comando ni lo compartas en capturas. Si el rollo de 58 mm tiene un nombre distinto, pasa `-PaperForm` con el nombre exacto del formulario de Windows. `-Calibration` imprime una muestra **local** sin token ni venta. Evita abrir dos conectores para la misma estación. Mantén el equipo, la impresora y esta ventana encendidos durante la operación.

| Aviso | Qué ocurre y qué hacer |
|---|---|
| Cola de Windows detenida, fuera de servicio, papel o trabajo bloqueado | No se toman comandas nuevas de la cola del sitio. Se reporta el estado a Caja si hay red y se reintenta cada 12 segundos. En Windows, abre la cola POS-58 y revisa el trabajo detenido, la conexión y el papel. No vuelvas a imprimir un folio hasta corroborar si ya salió. |
| No se pudo conectar al sitio | Revisa internet y la dirección HTTPS. El puente espera y reintenta sin repetir lo que mandó a Windows. |
| HTTP con el sitio | La conexión respondió, pero la solicitud no fue aceptada. El código aparece en la consola sin exponer el token. Los errores temporales se reintentan. |
| Token rechazado | El conector se detiene. Verifica que el token corresponda al sitio y vuelve a iniciar la sesión. |
| Sitio y cola de Windows disponibles | El envío automático se reanudó. |
| Enviado a Windows | La aplicación entregó la comanda a la cola de Windows; no es confirmación de que salió el papel. |
| Comanda requiere revisión | Caja debe verificar si hubo impresión antes de solicitar una copia. Si se perdió la red tras el envío, el puente solo reintenta el acuse al sitio. |

El puente no reinicia servicios, elimina trabajos ni cambia controladores. Windows no siempre reporta atascos o papel agotado; si la comanda no sale, revisa el equipo físico y la cola antes de reimprimir.
