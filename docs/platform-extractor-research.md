# Investigación específica de extractores no-YouTube

Última revisión: 2026-12-18

Este documento separa antecedentes externos reproducibles de las observaciones propias del proyecto. Un issue upstream describe una muestra y una versión concretas: no demuestra que todo el dominio sea incompatible. Tampoco se intentan eludir restricciones de acceso, autenticación, edad, región, privacidad o anti-bot.

## Douyin

**Antecedente:** yt-dlp issue [#9667](https://github.com/yt-dlp/yt-dlp/issues/9667). En octubre de 2026, usuarios documentaron que el error "Fresh cookies" puede ser engañoso: el endpoint web de detalle exige parámetros de firma como `uifid` y `x-secsdk-web-signature`; una petición incompleta puede ser rechazada antes de validar cookies. El hilo enlaza el trabajo de corrección [PR #17826](https://github.com/yt-dlp/yt-dlp/pull/17826), abierto y sin merge en la revisión del 19-12-2026; por eso no forma parte de la release estable usada en nuestra prueba.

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


## Apéndice de revisión profunda (19-12-2026)

### Douyin: el mensaje de cookies no significa necesariamente login

La revisión de todo el PR #17826 confirma que la discusión técnica no se reduce a “poner cookies”. El autor describe una firma nueva del endpoint de detalle, llamada x-secsdk-web-signature, y su dependencia de uifid. Los comentarios añaden que aid es necesario para que el endpoint devuelva todos los tiers hasta 1080p y que algunas URLs de CDN douyinvod.com requieren un Referer de Douyin para que la descarga funcione. El PR sigue abierto y tiene commits de seguimiento; no debe describirse como una solución oficial integrada.

La versión de nuestro arnés reportó literalmente “Fresh cookies (not necessarily logged in) are needed”. Esa frase puede ser la forma genérica en que el extractor reporta una validación incompleta. Se corrigió el clasificador para no etiquetarla como LOGIN_REQUIRED. En el flujo normal, un desafío del extractor puede usar el fallback configurado; una autenticación explícita o una restricción de acceso no.

Como evidencia externa adicional, el changelog de PasteDownload informa una corrección de Douyin el 18-09-2026: sus enlaces habían estado devolviendo archivos muertos y luego volvieron a listar resoluciones hasta 1080p. Es un antecedente de volatilidad del sitio, no una prueba sobre GenDownload.

### SpankBang: el workaround fijado no es una garantía

La lectura completa del issue #17354 muestra un 403 en varias URLs y que el reporte ya tenía curl_cffi/impersonation activado. El comentario fijado recomienda --impersonate chrome, pero el cuerpo y el log del issue no prueban que ese parámetro solucione todos los casos. Otro comentario propone cookies anónimas y proxy; no se adopta esa vía porque sería intentar superar una restricción de acceso.

El changelog independiente de PasteDownload registró dos correcciones de SpankBang en octubre de 2026: primero fallos frecuentes y luego videos que expiraban en timeout antes de empezar. Esto demuestra que otro proveedor tuvo fallos específicos y los corrigió, pero no identifica la causa de nuestro 403 ni el timeout de GenDownload.

### Reddit: no es correcto resumir todo como “IP bloqueada”

El issue #15520 está etiquetado cant-reproduce. Su cuerpo menciona errores desde dos IPs y varias cuentas; los comentarios describen también diferencias entre navegadores y fingerprinting de cabeceras. Un usuario consiguió completar una descarga al hacer coincidir sec-ch-ua con Chrome. Esos comentarios no autorizan a alterar fingerprints para superar un bloqueo; sí demuestran que no hay una causa universal única.

En nuestra ejecución el error fue “Account authentication is required”. El clasificador no detectaba esa frase porque buscaba “authentication required” sin el “is”. El fallback a GenDownload se ejecutó indebidamente y esperó 60 segundos. Se corrigió la expresión y se añadió un test exacto para impedir que vuelva a ocurrir. Ahora se clasifica como LOGIN_REQUIRED y no se llama al segundo proveedor.

### XHamster: KeyError videoModel puede ser intermitente

El issue #8369 registra el KeyError videoModel desde 2023. En un comentario del 12-10-2026 un colaborador dice que el enlace original descarga con yt-dlp 2026.8.19. En cambio, el issue #13801 documenta que el mismo error puede reaparecer en ciertas URLs y entornos, aunque otras publicaciones funcionen. Esto coincide con que un extractor pueda fallar para una publicación sin que todo el dominio sea incompatible.

No debe mezclarse con el issue #15802, que trataba de formatos HLS/URLs no compatibles y sí fue corregido por el PR #15831 en febrero de 2026. Nuestro KeyError no queda resuelto automáticamente por ese PR.

Nuestra muestra actual devolvió KeyError videoModel y GenDownload HTTP 422 después de aproximadamente 54 segundos. Son dos fallos para una sola muestra; no justifican retirar XHamster. La siguiente prueba debe usar otra URL pública actual y mantener separadas las causas.

### YouPorn: el 404 histórico de yt-dlp no es nuestro 404

El issue #7967 documentó un endpoint antiguo de YouPorn que devolvía 404 y fue resuelto por el PR #8827, fusionado en 2024. Nuestro fallo documentado ocurre después de extraer cinco formatos desde GenDownload: el enlace /api/stream devuelve 404. Son capas diferentes. Además, PasteDownload registró correcciones de YouPorn en octubre de 2026, lo que refuerza que los enlaces de descarga pueden fallar después de la extracción.

La investigación debe cronometrar el tiempo entre la respuesta /api/extract y el primer uso del enlace, y registrar status/content-type/fase sin conservar query tokens. No se debe declarar fallida la extracción cuando los formatos sí llegaron.

### Tube8: el reporte de imagen incluye una restricción regional

El issue #12294 describe que yt-dlp guardaba una miniatura JPG en vez del video. El autor indicó expresamente que accedía por VPN porque Tube8 estaba bloqueado en su país. El duplicado #17291 de julio de 2026 describe una selección incorrecta de SVG/avatar aun cuando el usuario veía HLS en el navegador. Ninguno demuestra que ese manifiesto esté accesible públicamente desde nuestra región o para cualquier video.

La comprobación correcta es validar MIME y archivo final con FFprobe. Una imagen o HTML no cuenta como descarga. No se utilizarán VPN ni tokens de sesión para superar bloqueos regionales.

### Eporner: ya usamos la URL embed del antecedente

El issue #16277 reporta Unable to extract hash y está marcado geoblocked/patch-available. Un comentario describe una URL embed que funcionó en un caso, pero el issue no demuestra una solución universal. Nuestra muestra de prueba ya usa la ruta /embed/, así que sugerir “probar el embed” sería repetir la misma ruta. Nuestro timeout de CDN sucede en una etapa distinta del error de hash del issue.

### GenDownload: promesa general frente a soporte confirmado por dominio

La API oficial describe /api/extract, /api/stream y /api/health. Además, la página oficial [Supported sites](https://gendownload.com/supported-sites) publica una lista de 1.607+ sitios y enumera explícitamente Douyin, Eporner, Reddit, SpankBang, XHamster, YouPorn y TNAFlix. Tube8 aparece marcado como CURRENTLY BROKEN al 19-12-2026. La lista confirma el soporte declarado por GenDownload, no una descarga verificada por nosotros.

Nuestro health check anterior respondió HTTP 200 con solo { "ok": true }, aunque la documentación muestra un ejemplo con profundidad de cola. Los POST de Douyin y SpankBang no recibieron cabeceras, mientras TikTok sí respondió. La comparación Linux/Windows puede revelar diferencias entre runners, pero ambos siguen siendo redes de GitHub Actions. Para aislar la red hace falta una prueba desde un entorno independiente, no inferirlo de dos runners alojados en GitHub.

### Arnés: por qué se invalida parte de la evidencia anterior

El primer arnés instalaba yt-dlp por pip sin Deno y omitía --js-runtimes deno. También usaba --extractor-retries 0 y --socket-timeout 30, frente a la configuración de producción con Deno, dos reintentos del extractor y 15 segundos de socket timeout. Eso podía crear falsos negativos en extractores que dependen de JavaScript o de reintentos.

Se alinearon los workflows de metadata, E2E y sondeos independientes con Deno y esos parámetros; ahora se registran las versiones de yt-dlp, FFmpeg, FFprobe y Deno. Los artefactos de ejecuciones previas a esta corrección quedan como indicios históricos, no como veredicto final.


### Detalle adicional: Tube8 y Eporner (lectura de los logs completos de los issues)

En Tube8 #17291, el caso de julio de 2026 es más preciso que “HLS existe”: el extractor genérico eligió el SVG de avatar (610 bytes) para una URL pública de tube8.fr. El usuario encontró en el registro de red del navegador un master.m3u8 firmado y pudo descargarlo directamente con yt-dlp como HLS. Esa URL incluía parámetros de validez y hash temporales; no debe copiarse a nuestros tests ni guardarse en logs. La prueba correcta para nosotros es la página pública y una descarga verificada, nunca reutilizar el token temporal de otra sesión.

En Eporner #16277, el autor reportó Unable to extract hash para la URL normal. Un comentarista probó la ruta embed y logró llegar a la extracción de video JSON y a una opción 720p, pero el archivo no llegó a descargarse porque el entorno Colab devolvía Network is unreachable. Por tanto, ese comentario confirma que el embed puede corregir la etapa de extracción para esa muestra, pero no confirma una descarga completa. Nuestra muestra actual es justamente esa ruta embed; el test de la URL normal añadida sirve para comparar las dos rutas sin dar por exitosa ninguna de antemano.

### Detalle adicional: Reddit y SpankBang

En Reddit #15520, un comentario del 04-06-2026 reporta exactamente el mensaje Account authentication is required para videos que sí se reproducían en navegador sin login. El hilo registra también que, el 08-01-2026, algunos usuarios vieron el problema desaparecer sin cambiar nada. En octubre de 2026 un usuario comparó Firefox y Chrome: Chrome devolvía el JSON, Firefox recibía un bloqueo de API, y yt-dlp funcionó con cookies exportadas de Chrome pero no con las de Firefox. No hay una causa universal, y no usaremos cookies personales como workaround.

En SpankBang #17354, el traceback completo muestra que el extractor ya invocaba curl_cffi con impersonate=True y recibía 403. El comentario fijado --impersonate chrome es una sugerencia posterior, no una prueba de que la muestra original sea recuperable. El propio autor indicó que el problema había aparecido después de que el sitio cambiara sus restricciones. Nuestro test no debe tratar un 403 como una invitación a cambiar fingerprint o proxy.


### Estado oficial por proveedor (19-12-2026)

| Plataforma | GenDownload |
|---|---|
| Douyin | Listada como soportada |
| SpankBang | Listada como soportada |
| Reddit | Listada como soportada |
| XHamster | Listada como soportada |
| YouPorn | Listada como soportada |
| Eporner | Listada como soportada |
| TNAFlix | Listada como soportada |
| Tube8 | **CURRENTLY BROKEN** según la lista oficial |

“Listada como soportada” es una declaración del proveedor, no una descarga verificada por nosotros. Para Tube8 se añadió una excepción en la política local: conserva yt-dlp como primario y no espera el fallback de GenDownload mientras el propio proveedor mantenga la marca CURRENTLY BROKEN. La excepción es reversible cuando GenDownload retire esa marca y las pruebas confirmen que volvió a responder.
