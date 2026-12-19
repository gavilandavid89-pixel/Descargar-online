# Investigación específica de extractores no-YouTube

Última revisión: 2026-12-18

Este documento separa antecedentes externos reproducibles de las observaciones propias del proyecto. Un issue upstream describe una muestra y una versión concretas: no demuestra que todo el dominio sea incompatible. Tampoco se intentan eludir restricciones de acceso, autenticación, edad, región, privacidad o anti-bot.

## Douyin

**Antecedente:** yt-dlp issue [#9667](https://github.com/yt-dlp/yt-dlp/issues/9667). En octubre de 2026, usuarios documentaron que el error "Fresh cookies" puede ser engañoso: el endpoint web de detalle exige parámetros de firma como `uifid` y `x-secsdk-web-signature`; una petición incompleta puede ser rechazada antes de validar cookies. El hilo enlaza el trabajo de corrección [PR #17826](https://github.com/yt-dlp/yt-dlp/pull/17826), todavía separado de la versión instalada hasta comprobar su estado de integración.

**Relación con nuestra evidencia:** nuestra ejecución recibió `Fresh cookies (not necessarily logged in) are needed`; el sondeo independiente de GenDownload agotó 60 s sin cabeceras HTTP. Eso no prueba incompatibilidad de ninguno de los dos.

**Medida:** registrar versión exacta de yt-dlp; comparar el estado del PR upstream y una versión/nightly oficial que incluya la corrección si ya fue integrada; repetir varias URLs públicas. No implementar firmas privadas ni reproducir peticiones autenticadas.

## SpankBang

**Antecedente:** yt-dlp issue [#17354](https://github.com/yt-dlp/yt-dlp/issues/17354), abierto el 3 de agosto de 2026. El autor reportó 403 en varias URLs, verificó que los videos eran reproducibles desde el mismo IP y señaló que `--impersonate` tampoco resolvió el rechazo. El reporte menciona restricciones más fuertes del sitio y relaciona el caso con issues anteriores [#14129](https://github.com/yt-dlp/yt-dlp/issues/14129) y [#6545](https://github.com/yt-dlp/yt-dlp/issues/6545).

**Relación con nuestra evidencia:** nuestra URL de prueba recibió HTTP 403 en yt-dlp; GenDownload agotó 60 s sin respuesta HTTP. El 403 es una restricción de esa solicitud, no una prueba de incompatibilidad de todo el sitio.

**Medida:** no probar cabeceras/impersonación como mecanismo para superar el bloqueo. Repetir únicamente con contenido público accesible y documentar si el sitio continúa rechazando el acceso. Mantener el fallback de producción detenido ante una restricción explícita.

## Reddit

**Antecedente:** yt-dlp issue [#15520](https://github.com/yt-dlp/yt-dlp/issues/15520). Usuarios documentaron que Reddit puede devolver `Your IP address is unable to access the Reddit API` incluso cuando el navegador reproduce el video y se proporcionan cookies. En el mismo hilo hay diferencias entre navegadores y sesiones; no existe una solución universal basada solo en cookies.

**Código upstream:** el extractor actual de Reddit distingue entre error de API por IP y autenticación requerida: [reddit.py](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/reddit.py).

**Medida:** clasificar por separado `LOGIN_REQUIRED` y bloqueo de API/IP; probar solo URLs públicas no restringidas y comparar ejecución desde otra red autorizada. No reutilizar cookies de usuarios ni cambiar de proveedor para eludir un bloqueo.

## YouPorn

**Antecedente:** el historial del extractor incluye correcciones de extracción antiguas, pero no deben confundirse con el 404 observado en nuestra descarga. El código actual del extractor aplica una cookie de verificación de edad antes de leer la página: [youporn.py](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youporn.py).

**Relación con nuestra evidencia:** GenDownload sí devolvió formatos para la muestra, pero su URL de stream terminó en HTTP 404. Es un fallo posterior a la extracción: puede ser enlace temporal vencido, token/stream endpoint, formato o respuesta del CDN. No es evidencia de que yt-dlp no pueda extraer YouPorn.

**Medida:** capturar sin secretos el tiempo entre extracción y uso del enlace, host/ruta del stream, status HTTP, tipo de contenido y fase del error. Comparar inmediatamente el enlace recién emitido y no persistir URLs firmadas. Mantener extracción y descarga como métricas separadas.

## Tube8

**Antecedente:** yt-dlp issue [#17291](https://github.com/yt-dlp/yt-dlp/issues/17291), abierto el 23 de julio de 2026 y cerrado como duplicado de [#12294](https://github.com/yt-dlp/yt-dlp/issues/12294). El reporte describe un caso donde el extractor genérico seleccionó un SVG de avatar como si fuera el video, aunque el usuario observó un manifiesto HLS en el navegador.

**Relación con nuestra evidencia:** nuestra muestra anterior no devolvió formatos de video válidos. El antecedente justifica revisar selección de formato y falsos positivos de imagen, pero no demuestra que el manifiesto observado por otro usuario esté disponible para nuestra URL.

**Medida:** el arnés debe exigir un stream de video verificable mediante ffprobe; registrar tipos MIME y número de formatos, no marcar como descarga exitosa un SVG/HTML. No copiar manifiestos firmados ni tokens de sesión de terceros.

## Eporner

**Antecedente:** yt-dlp issue [#16277](https://github.com/yt-dlp/yt-dlp/issues/16277), abierto el 19 de marzo de 2026. Reporta `Unable to extract hash`, está etiquetado como geoblocked y patch-available; comentarios describen resultados diferentes por región y una URL embed que funcionó en un caso. Es evidencia de variabilidad regional y cambios del extractor, no una garantía de solución.

**Relación con nuestra evidencia:** nuestra prueba de descarga terminó en timeout de CDN; el issue documenta otro fallo, anterior a la descarga. Son capas distintas.

**Medida:** registrar el extractor y fase exacta; repetir URLs públicas válidas y comparar la URL normal con una embed solo si ambas son accesibles sin superar controles regionales. No usar VPN/proxy para evadir geobloqueos.

## GenDownload: separar salud, extracción y stream

Documentación oficial: [API docs](https://gendownload.com/api-docs). El proyecto ya comprobó que `GET /api/health` responde, mientras varios `POST /api/extract` quedaron esperando antes de recibir cabeceras desde GitHub Actions.

**Medidas:**
- Repetir el mismo sondeo desde dos tipos de runner independientes (Linux y Windows) para detectar si el timeout depende del entorno de salida de GitHub Actions.
- Guardar fase (`waiting_for_headers` o `reading_body`), status HTTP, latencia a cabeceras, latencia total, content-type y resumen de formatos; nunca guardar URLs firmadas ni credenciales.
- Mantener la prueba de extracción separada de la descarga del stream y de ffprobe.
- Un health check HTTP 200 no se considerará prueba de que la cola de extracción esté operativa.

## Criterio de decisión

Cada plataforma termina en una de estas categorías: `conservar`, `corregir_integracion`, `reintentar_transitorio`, `bloqueo_explicito` o `incompatibilidad_confirmada`.

No se retira una plataforma por una sola muestra, 403 aislado, 422, timeout, error de CDN ni por un issue upstream. Para considerar retirada se requieren varias URLs públicas válidas, resultados repetidos en más de una ejecución y evidencia de que no existe una ruta pública/autorizada soportada.

## Fuentes primarias

- Douyin: https://github.com/yt-dlp/yt-dlp/issues/9667
- Douyin patch discussion: https://github.com/yt-dlp/yt-dlp/pull/17826
- SpankBang: https://github.com/yt-dlp/yt-dlp/issues/17354
- Reddit: https://github.com/yt-dlp/yt-dlp/issues/15520
- Tube8: https://github.com/yt-dlp/yt-dlp/issues/17291
- Eporner: https://github.com/yt-dlp/yt-dlp/issues/16277
- GenDownload: https://gendownload.com/api-docs
