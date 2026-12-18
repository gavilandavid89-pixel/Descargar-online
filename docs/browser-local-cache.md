# Caché local del navegador

MediaGrab Pro mantiene una caché persistente por navegador mediante IndexedDB y un App Shell atendido por Service Worker.

## Qué se conserva

- Título, autor/canal, duración, visualizaciones y likes.
- Miniatura HTTPS sin parámetros de consulta ni fragmentos.
- Plataforma y tipo de medio.
- Descripción técnica de formatos: dimensiones, resolución, códecs, FPS, tamaño y bitrate cuando existen, junto con el estado de calidad verificada/no verificada.

La caché tiene un límite de 120 elementos y 30 días de antigüedad. Al superar cualquiera de esos límites, los registros más antiguos se eliminan.

## Qué nunca se conserva

- URLs directas o firmadas de proveedores.
- IDs internos de formato.
- Permisos, tokens de selección o credenciales.
- Recursos de audio, enlaces de descarga o respuestas de endpoints /api/.

Por ese motivo, una ficha recuperada de la caché es informativa. Los botones de descarga y transcripción permanecen deshabilitados hasta volver a analizar el enlace con el servicio y obtener permisos vigentes.

## Funcionamiento sin el servidor

Después de una primera visita correcta, el Service Worker conserva el App Shell local (/, CSS y scripts propios). Si Render está dormido o no hay conexión, el navegador puede abrir la interfaz guardada y consultar las fichas de IndexedDB sin esperar al backend.

La caché no puede producir un archivo nuevo ni renovar enlaces de proveedores mientras el backend está inaccesible. Cuando el servicio vuelve a estar disponible, el análisis remoto actualiza la ficha y renueva los permisos.

La caché pertenece al perfil/navegador del dispositivo; no se sincroniza entre dispositivos ni se comparte entre usuarios. Borrar los datos del sitio desde el navegador elimina esta caché.
