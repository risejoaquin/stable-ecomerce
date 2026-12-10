# Despliegue de Garden Waffle

- Rama de entrega: `feat/garden-waffle`. El servicio existente de Railway usa `/garden-waffle` como raíz.
- GitHub Actions valida JavaScript, ejecuta `npm test` y construye la imagen Docker antes del despliegue. Mantén **Wait for CI** activado en Railway.
- Confirma que el SHA del despliegue activo coincida con la ejecución exitosa y luego comprueba `GET /healthz`. No hace falta cobrar ni registrar una venta para verificar el despliegue.
- Si Railway omite la publicación aunque Actions esté en verde, compara el SHA exacto, revisa la conclusión de todas las ejecuciones para ese commit y comprueba si la integración de Railway tiene permisos pendientes en GitHub. No desactives la espera de CI para publicar.

- Si Railway pide aprobar un commit externo, valida primero que el SHA coincide con el cambio esperado y que su ejecución de Actions terminó correctamente. La aprobación es para ese despliegue; conserva la protección de CI y el servicio existente.

- Para un despliegue automático, el autor del push debe tener su cuenta de GitHub vinculada a Railway o el servicio puede pedir una aprobación puntual.
