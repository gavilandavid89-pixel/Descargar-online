# Hoja de ruta: recepción compartida, cookies locales y extracción en el dispositivo

Última actualización: 2026-12-19

## Objetivo

Priorizar mejoras que podamos controlar en el cliente mientras los timeouts sin respuesta de GenDownload sigan dependiendo de un servicio externo. No atribuir esos timeouts a una rama concreta ni asumir que podemos corregir el comportamiento interno de GenDownload desde nuestra aplicación.

Los proveedores existentes conservan sus propias capacidades y contratos. Un futuro extractor local será una ruta independiente, no una capa que obligue a GenDownload y yt-dlp a comportarse igual.

## Prioridad 1 — Compartir enlaces directamente con la web (PWA / Android)

**Estado:** implementación inicial en PR #70 (feature/android-share-target); falta validación manual en un Android real.

### Trabajo pendiente

- Instalar la PWA en Android y comprobar que MediaGrab aparece en el menú nativo **Compartir** de otras aplicaciones.
- Probar enlaces compartidos desde YouTube, TikTok, Instagram, Facebook, navegador y aplicaciones que envían url, text o title de formas distintas.
- Verificar que se elige correctamente la URL HTTP(S), se eliminan parámetros de seguimiento/privados cuando corresponda y no se altera la URL necesaria para identificar el contenido.
- Confirmar que el formulario se rellena y el análisis se inicia una sola vez.
- Comprobar recarga, navegación atrás/adelante, pestaña ya abierta y PWA cerrada/abierta.
- Revisar mensajes para entradas vacías, varias URLs, texto sin URL y esquemas no HTTP(S).
- Mantener diagnóstico del payload limitado a campos saneados (url, text, title); nunca registrar cookies, tokens ni URLs firmadas completas.

### Criterio de aceptación

La PWA recibe una URL compartida desde aplicaciones reales en Android, la presenta correctamente y dispara un único análisis sin duplicados ni pérdida del enlace.

## Prioridad 2 — Investigar cookies locales del navegador

**Estado:** investigación pendiente; no implementar lectura ni exportación de cookies todavía.

### Preguntas que hay que resolver

1. Qué puede leer una PWA/web normal desde su propio origen y qué queda aislado por la política de mismo origen.
2. Qué restricciones aplican a cookies HttpOnly, Secure, SameSite y cookies particionadas.
3. Qué capacidades adicionales exigiría una extensión de navegador y cómo varían entre Chrome Android, Firefox Android y navegadores de escritorio.
4. Si los extractores locales pueden aprovechar una sesión que el usuario ya tenga abierta sin copiar cookies a nuestro servidor.
5. Qué plataformas realmente requieren sesión para contenido al que el usuario ya tiene acceso, distinguiéndolo de contenido privado o de restricciones explícitas.
6. Qué impacto tienen los cambios de navegador, perfiles, WebView y el aislamiento de cookies de terceros.

### Principios de privacidad y seguridad

- No intentar leer cookies de otros dominios desde la web: el navegador lo impide deliberadamente.
- No solicitar, registrar, sincronizar ni enviar cookies, cabeceras de autorización o tokens de sesión a Render.
- No extraer cookies HttpOnly mediante técnicas indirectas ni eludir controles de acceso.
- Cualquier integración futura con extensión/permisos deberá ser explícita, mínima, revocable y explicada al usuario.
- La presencia de cookies no debe convertir contenido privado, restringido por edad/región o protegido en contenido descargable.
- Separar el uso de una sesión local autorizada de la evasión de bloqueos, desafíos anti-bot o restricciones del sitio.

### Resultado esperado de la investigación

Una matriz por navegador y plataforma que indique: acceso técnicamente permitido, permisos necesarios, tipos de cookie implicados, compatibilidad móvil, riesgos y si existe una alternativa sin leer ni exportar cookies.

## Prioridad 3 — Prototipo de extractor local en el dispositivo

**Estado:** idea aprobada para investigación; no iniciar implementación hasta completar las prioridades 1 y 2.

### Hipótesis

Ejecutar extracción en CPU y memoria del dispositivo del usuario, dejando a nuestro backend como puente mínimo cuando sea necesario. El navegador debería descargar directamente desde el origen siempre que el sitio, el formato y CORS lo permitan. El backend no debería recibir ni almacenar el archivo multimedia.

### Arquitectura a estudiar

- Motor WebAssembly / Web Workers, evaluando proyectos existentes como yt-dlp-wasm, AnyDownload y dlPro antes de escribir un extractor desde cero.
- Adaptadores específicos por plataforma; no asumir que un único mecanismo sirve para todos los sitios.
- Mensajes de extracción normalizados hacia la interfaz actual, sin homogeneizar las capacidades internas de los proveedores.
- Puente limitado a solicitudes/respuestas de extracción cuando CORS lo requiera. Evitar que se convierta en proxy de transferencia de video.
- Descarga directa del navegador cuando sea viable.
- Streaming y almacenamiento temporal local (por ejemplo OPFS) para no cargar videos completos en RAM.
- Límites de concurrencia, memoria, CPU, tiempo y cancelación para teléfonos Android modestos.
- Tratamiento de pestañas suspendidas, pérdida de conexión, cierre de PWA y reanudación.
- Actualización segura de motores y adaptadores.

### Prueba de viabilidad

Probar primero metadatos y catálogo de formatos en YouTube, TikTok e Instagram desde Android. Medir por separado:

- tasa de extracción correcta;
- tiempo hasta metadatos y formatos;
- RAM máxima y uso de CPU;
- bytes enviados al puente y bytes multimedia transferidos por nuestro backend (objetivo: cero);
- posibilidad de descarga directa y soporte de Range;
- estabilidad al pasar la PWA a segundo plano.

No considerar viable una plataforma solo porque devuelve metadatos: verificar que el navegador pueda utilizar el formato y completar una descarga autorizada.

## Prioridad 4 — Mantener observabilidad de proveedores externos

Mientras GenDownload siga presentando solicitudes que no devuelven cabeceras/respuesta, conservar los diagnósticos por fase y los límites de timeout ya definidos. Separar salud del servicio, extracción, obtención de formatos y transferencia del archivo.

- No cambiar el comportamiento de proveedores por una suposición.
- No atribuir logs de Render a una rama que no esté identificada como desplegada.
- No modificar ni desplegar producción como parte de esta hoja de ruta.
- No esperar a resolver GenDownload para avanzar con Share Target y la investigación del navegador.

## Orden de ejecución

1. Validar Share Target en Android real y cerrar sus casos de prueba.
2. Investigar cookies locales y capacidades reales de PWA frente a extensiones, sin recolectar credenciales.
3. Documentar la matriz de compatibilidad por navegador/plataforma.
4. Construir una prueba de concepto local pequeña con un motor existente.
5. Medir rendimiento y descarga directa antes de decidir si se integra como proveedor independiente.

## Fuera de alcance por ahora

- Reemplazar GenDownload o yt-dlp.
- Obligar a los proveedores a devolver los mismos campos o formatos.
- Enviar cookies del usuario a nuestro backend.
- Hacer que Render descargue o almacene los archivos del extractor local.
- Fusionar ramas o desplegar cambios de producción sin revisión y aprobación explícitas.
