# Caducidad de permisos y enlaces de descarga

La aplicación distingue dos expiraciones independientes:

1. **Permiso temporal de selección/descarga:** token opaco emitido por la aplicación y validado en sus endpoints. Ningún permiso temporal interno se emite por menos de cinco minutos. Los plazos mayores se conservan; por ejemplo, la selección de audio sigue teniendo treinta minutos.
2. **URL firmada del proveedor:** caducidad controlada por la plataforma o proveedor externo. La aplicación solo muestra una fecha cuando recibe un campo de expiración explícito y reconocible en los metadatos. No infiere una caducidad a partir de parámetros arbitrarios de URL ni publica la URL firmada.

La API devuelve `permissionExpiresAt` y `providerUrlExpiresAt` (este último puede ser `null`). La interfaz muestra la fecha/hora del permiso y aclara cuando el proveedor no informó su vencimiento. Los enlaces firmados y sus tokens permanecen exclusivamente en el servidor.

El mínimo de cinco minutos no extiende enlaces externos. Si el proveedor entrega un enlace que vence antes, la aplicación no puede alargarlo; debe renovar la fuente con el mismo proveedor cuando el flujo lo permita o informar que no hay una caducidad fiable. La renovación nunca cambia de proveedor por el solo hecho de expirar una URL.

Los TTL de caché de análisis son independientes de los permisos. Esta modificación no cambia el TTL de `infoCache`, no implementa caché persistente y no modifica los flujos independientes de audio, transcripción ni perfiles de creadores.


Cada permiso de selección de vídeo queda asociado al snapshot exacto de análisis que lo creó. Así, el TTL general de análisis (2 minutos) puede vencer sin invalidar antes de tiempo una selección cuyo permiso sigue vigente (mínimo 5 minutos). La descarga resuelve la pista desde ese snapshot, no desde una extracción posterior que podría devolver IDs o URLs firmadas diferentes.
