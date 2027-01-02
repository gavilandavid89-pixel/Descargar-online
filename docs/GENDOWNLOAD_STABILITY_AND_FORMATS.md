# GenDownload: estabilidad, inventario y conservación de formatos

## Alcance

Este documento separa tres etapas que no deben confundirse:

1. Extracción de metadatos y enlaces mediante `POST /api/extract`.
2. Normalización y presentación de las entradas de vídeo/audio devueltas.
3. Transferencia del enlace original mediante `/api/stream` o un CDN directo.

Un HTTP 200 en la primera etapa no demuestra que existan formatos descargables; un formato presentado tampoco demuestra que su transferencia vaya a terminar correctamente. Las pruebas deben medir las tres etapas por separado.

## Evidencia de partida

- En pruebas anteriores, la API respondió correctamente a algunas solicitudes, pero otras quedaron esperando cabeceras y terminaron en timeout.
- En registros de producción se observaron respuestas exitosas con latencias muy distintas y respuestas que contenían metadatos incompletos.
- La prueba de salud ejecutada anteriormente recibió únicamente `{"ok":true}`; no incluyó los datos de cola/proxy que la documentación pública muestra como parte del estado de servicio.
- La auditoría de proveedores registró errores HTTP 504 generalizados en muestras de varias plataformas. No es suficiente para declarar que esas plataformas no son compatibles: también hay que separar fallo de extracción, timeout upstream y respuesta no utilizable.

Estas observaciones son muestras históricas, no un benchmark estadístico ni una afirmación de que el proveedor esté actualmente caído.

## Cambios implementados en esta rama

### Estabilidad de extracción

- Se limita a dos las extracciones GenDownload simultáneas por instancia por defecto. Se puede ajustar mediante `MAX_CONCURRENT_GENDOWNLOAD_EXTRACTORS` (1–4).
- Las solicitudes que esperan cupo quedan en una cola local finita (2 por defecto, ajustable mediante `MAX_QUEUED_GENDOWNLOAD_EXTRACTORS`, 0–16). Si está llena, se rechaza temprano con HTTP 503 y el código `GENDOWNLOAD_LOCAL_QUEUE_FULL`.
- `GENDOWNLOAD_QUEUE_TIMEOUT_MS` limita la espera por un cupo (por defecto 90 s); al vencer, se devuelve HTTP 503 con `GENDOWNLOAD_QUEUE_TIMEOUT`. No se consume el presupuesto de extracción mientras se espera en cola.
- `GENDOWNLOAD_TIMEOUT_MS` controla el tiempo de extracción después de obtener cupo (por defecto 120 s).
- `GENDOWNLOAD_YOUTUBE_TIMEOUT_MS` permite un límite específico de extracción para YouTube.
- `GENDOWNLOAD_HEADER_TIMEOUT_MS` limita la espera de cabeceras (por defecto 90 s), iniciándose después de obtener cupo. Así una espera de cola no se etiqueta erróneamente como timeout de cabeceras.
- Se registran espera, profundidad y concurrencia.
- No se agregan reintentos ni reextracciones: se mantiene la regla de una extracción por análisis y el proveedor elegido por el usuario.
- `GET /api/health` muestra los contadores locales no sensibles de GenDownload: activo, en cola y límite.

### Inventario de formatos

Cada respuesta registra por entrada:

- Índice original, tipo declarado y tipo normalizado.
- Claves originales presentes, extensión y presencia de etiqueta/dimensiones/tamaño exacto/tamaño aproximado.
- Host y protocolo de la URL, decisión de la política y motivo de rechazo.
- Conteos de formatos aceptados, rechazados y de tipo no reconocido.

No se registran URLs completas, rutas firmadas, tokens ni parámetros de consulta.

### Auditoría de utilizabilidad

`gendownload-format-audit.js` aplica el mismo clasificador de tipo y la misma allowlist que la aplicación. Cuenta por separado enlaces de vídeo/audio utilizables, tipos desconocidos, URLs ausentes/rechazadas y metadatos faltantes. Un HTTP 200 con formatos que nuestra aplicación no puede clasificar o cuyos hosts no están permitidos no cuenta como compatibilidad confirmada. La auditoría conserva el hostname y el motivo de rechazo, nunca la URL firmada.

### Conservación de opciones

- La Opción 2 no deduplica formatos de vídeo ni audio por igualdad de metadatos. Cada índice original conserva su propia opción/token.
- Una etiqueta ausente ya no elimina una URL de vídeo validada; se presenta como formato del proveedor con calidad no verificada.
- No se fabrica una etiqueta de resolución a partir de una dimensión aislada.
- Un códec `unknown` no se presenta como prueba de que exista audio.
- Los tamaños aproximados se conservan y se muestran con `≈`; si hay tamaño exacto, se muestra el exacto.
- El tipo puede normalizarse desde MIME/códecs/dimensiones/etiqueta o, como último recurso, desde una extensión multimedia explícita. Una URL sin tipo ni extensión sigue sin clasificarse.
- Los formatos MKV, MPEG-TS, AVI, FLV, 3GP, MPEG y OGV se admiten cuando su extensión/MIME corresponde a un contenedor de vídeo compatible. Si la extensión original falta, se deriva de un MIME de vídeo explícito recibido durante la transferencia.

### Redirecciones durante la descarga

- La allowlist HTTPS se aplica también a cada salto de redirección, tanto para vídeo como para audio; no basta con que la URL inicial sea de GenDownload.
- Un host de redirección rechazado se registra por hostname y motivo, sin guardar la URL. No se permite automáticamente por ser un destino público.
- El host CDN final se conserva en los registros de transferencia para poder verificar si falta una familia legítima en la allowlist.
- Cuando el proveedor omite la extensión de audio, se deriva únicamente de un MIME de audio explícito; no se asume MP3/M4A sin evidencia.
- Los códecs declarados como `unknown`, `none` o equivalentes no se presentan como códecs reales.

### Política de hosts

La lista de hosts permitidos sigue siendo estricta. La API documenta que algunos formatos devuelven enlaces CDN directos y otros enlaces de streaming. Por tanto, no se debe asumir que todos los enlaces usan `gendownload.com`, ni permitir cualquier host.

Los diagnósticos ahora muestran el hostname y la razón del rechazo sin revelar el enlace. Solo se debe ampliar la lista tras verificar un hostname real, su pertenencia a un CDN multimedia legítimo y su necesidad para una plataforma concreta.

## Transferencia de pistas multimedia

- El audio usa el mismo enlace y el mismo recurso seleccionado; los reintentos no vuelven a extraer ni cambian de proveedor.
- Cada solicitud de rango de audio tiene un límite de espera de cabeceras de 120 s y la transferencia completa tiene un límite de 4 min. Los logs registran hostname, redirecciones, estado HTTP, tiempo hasta cabeceras, tipo/tamaño/rango de contenido, offset, bytes recibidos y causa del reintento, sin registrar la URL firmada.
- El vídeo registra por separado DNS, TCP, TLS, cabeceras, primer byte y pausas del cuerpo. Los timeouts de transferencia no se confunden con expiración del enlace.
- Los códigos `GENDOWNLOAD_AUDIO_HEADERS_TIMEOUT`, `GENDOWNLOAD_AUDIO_TOTAL_TIMEOUT` y los códigos de fase de vídeo se devuelven como errores de transferencia diferenciados.

## Clasificación de errores expuesta al cliente

- Cola local llena o sin cupo a tiempo: HTTP 503, `GENDOWNLOAD_LOCAL_QUEUE_FULL` o `GENDOWNLOAD_QUEUE_TIMEOUT`.
- Timeout esperando cabeceras o extracción: HTTP 504 con código específico.
- Límite upstream HTTP 429: HTTP 503, `GENDOWNLOAD_RATE_LIMITED`.
- Error upstream 5xx: HTTP 502, `GENDOWNLOAD_UPSTREAM_HTTP_ERROR`; HTTP 504 upstream conserva una clasificación de timeout.
- Rechazo upstream 4xx: HTTP 422, `GENDOWNLOAD_REQUEST_REJECTED`; no se interpreta como prueba de incompatibilidad de la plataforma.
- Respuesta sin enlaces utilizables: HTTP 422, `GENDOWNLOAD_NO_USABLE_FORMATS`.
- Fallo de conexión: HTTP 502, `GENDOWNLOAD_NETWORK_ERROR`.

Los mensajes públicos no incluyen el cuerpo bruto del proveedor ni URLs firmadas. Los registros internos conservan fase, código, estado y causa de red para correlacionar el fallo.

## Diagnóstico upstream ampliado

`scripts/gendownload-diagnostic.js` ahora:

- Consulta `GET /api/health` y conserva todos los campos escalares de cola y pool de proxies disponibles.
- Repite solicitudes iguales de YouTube y TikTok para detectar variación entre intentos.
- Incluye muestras de YouTube, TikTok, Instagram, Facebook y X.
- Permite 90 s por defecto y hasta 120 s por intento, evitando cortar antes de tiempo extracciones que ya se observaron exitosas tras aproximadamente 69 s.
- Registra tiempo hasta cabeceras, lectura del cuerpo, estado HTTP, tipos de formato, campos disponibles, hostname, aceptación por nuestra política y motivos de rechazo.
- Redacta URLs y consultas firmadas.
- Sube un artefacto de diagnóstico con retención de 30 días.

La prueba es secuencial para no generar una ráfaga artificial de solicitudes al proveedor.

## Cómo interpretar los resultados

| Resultado | Interpretación |
|---|---|
| DNS/TCP/TLS lentos | Problema de red o ruta hacia GenDownload |
| TLS rápido y cabeceras lentas | El servidor aceptó la conexión, pero la extracción/proxy/cola no respondió a tiempo |
| HTTP 429 | Límite de frecuencia o protección del proveedor |
| HTTP 5xx | Error upstream; no equivale a plataforma no compatible |
| HTTP 200, cero formatos | Extracción parcial o sin medios publicados |
| HTTP 200, URL rechazada por host | Investigar el CDN observado; no ampliar la allowlist a ciegas |
| HTTP 200, formato aceptado pero sin dimensiones/tamaño | Conservar el enlace; metadatos desconocidos no invalidan el recurso |
| Descarga HTTP 2xx y archivo inválido | Fallo de transferencia o contenido, separado de la extracción |
| Descarga y validación local correctas | Recurso utilizable confirmado |

## Estado de verificación

Los cambios están en la rama del PR #86. No se ha hecho merge ni despliegue. Los workflows que se ejecutaron antes de las últimas correcciones usaron un SHA anterior y fallaron en cuatro aserciones estáticas que esperaban la deduplicación anterior, un timeout hardcodeado y los campos de tamaño antiguos. Esas aserciones se actualizaron; todavía hace falta una ejecución CI nueva sobre el SHA actual para confirmar el conjunto final.

La causa upstream dominante (cola interna, pool de proxies o extractor específico de plataforma) sigue pendiente de confirmación mediante los nuevos artefactos. No se debe atribuir definitivamente a uno de esos componentes sin esos datos.

## Referencias

- [Documentación oficial de GenDownload API](https://gendownload.com/api-docs)
- [Workflow de diagnóstico upstream](../.github/workflows/gendownload-diagnostic.yml)
- [Reglas de selección y conservación de formatos](./PROVIDER_SELECTION_RULES.md)


## Verificación upstream ampliada — 2027-01-01

La documentación pública confirma que GenDownload ofrece una web y una API REST sin autenticación: [gendownload.com](https://gendownload.com/) y [API docs](https://gendownload.com/api-docs). La API documenta:

- `POST /api/extract` para extraer metadatos y enlaces.
- `GET /api/stream` para transmitir el enlace tokenizado entregado por la extracción.
- `POST /api/channel` para listar publicaciones de un perfil/canal.
- `GET /api/health` para estado del backend y profundidad de cola/pool de proxies.

En la auditoría directa del 2026-12-31, `GET /api/health` respondió HTTP 200 en aproximadamente 986 ms, pero el cuerpo tenía solo 11 bytes y la única clave fue `ok`. No aparecieron `queue`, `proxy` ni `proxies`, pese a que la documentación describe datos de cola y salud del pool. Esto significa que el endpoint respondió, pero no proporcionó telemetría suficiente para diagnosticar la cola o los proxies; no prueba por sí solo que estén sanos ni que estén fallando.

En esa misma auditoría, ocho extracciones directas consecutivas (YouTube Shorts repetido, YouTube vídeo, TikTok repetido, Instagram, Facebook y X) completaron DNS, TCP y TLS rápidamente, pero ninguna recibió cabeceras HTTP antes del límite de 120 s. No hubo estado HTTP ni cuerpo de respuesta que permitieran analizar formatos o errores de plataforma. Por separado, el E2E de Opción 2 sí logró una extracción de Redgifs en aproximadamente 17,4 s; el resto de las muestras de esa matriz terminó inconcluso por timeout. La evidencia apunta a que el servicio web/API está accesible, pero su ruta de extracción no responde de forma consistente para la mayoría de las muestras probadas. No permite atribuir todavía la causa a la cola, los proxies, un extractor concreto o restricciones de las fuentes.

El diagnóstico ahora consulta nueve casos secuenciales: mantiene X, repite YouTube y TikTok, añade un control Redgifs que ya había funcionado y utiliza un vídeo de YouTube publicado como ejemplo en la documentación oficial. También registra explícitamente los campos de salud ausentes y resume los formatos realmente utilizables. Si no confirma ninguna extracción con enlaces utilizables, el workflow termina en error después de guardar el artefacto: un diagnóstico fallido ya no aparece como CI verde.

El E2E de proveedores también exige al menos una descarga validada por cada plataforma configurada. Los resultados inconclusos se conservan como inconclusos y no cuentan como cobertura exitosa.


## Re-auditoría integral del 2 de enero de 2027

Esta sección sustituye cualquier conclusión anterior que afirme que GenDownload no respondió en todas las consultas. Se basa en el artefacto `gendownload-upstream-diagnostic.zip` del run `53192598672` y en el E2E de descargas del run `53192598719`.

### API oficial y observabilidad

- La documentación pública oficial describe `POST /api/extract`, `GET /api/stream` y `GET /api/health`. Indica que los enlaces pueden ser CDN directos o URLs de streaming del propio servicio.
- En la auditoría, `/api/health` respondió HTTP 200 y 11 bytes (`{"ok":true}`), pero no publicó `queue` ni `proxyPool`. No podemos atribuir las latencias a saturación de cola o a proxies sin esa telemetría.
- Nueve solicitudes independientes de diagnóstico: ocho respuestas HTTP 200 con formatos utilizables y una HTTP 422. Los tiempos de cabeceras observados variaron entre aproximadamente 316 ms y 54,4 s. La extracción puede funcionar y, aun así, ser muy lenta; no se debe confundir ese tiempo con la transferencia del archivo.
- La lista pública de sitios de GenDownload declara más de 1.600 sitios e incluye varios de los dominios auditados. Esa lista no demuestra que cada publicación concreta siga accesible ni garantiza que cada respuesta de su backend sea válida.

### Hallazgos clasificados por fase

| Fase | Evidencia observada | Interpretación |
|---|---|---|
| Extracción | HTTP 422 y mensaje upstream `Could not fetch this link. Please check it and try again.` | Rechazo/no obtención por GenDownload. No demuestra por sí solo que el sitio no sea compatible. |
| Extracción | HTTP 200 y formatos presentes | La extracción sí entregó recursos; no demuestra que los enlaces sigan transfiriendo un archivo válido. |
| Transferencia | TCP y TLS completados rápidamente, pero sin cabeceras HTTP dentro del límite de 45 s | El bloqueo ocurrió después de conectar con el host multimedia. No es evidencia de fallo DNS/TLS. |
| Transferencia/archivo | X: HTTP 200, MIME `video/mp4`, 43.052 bytes; FFprobe no encontró `moov` y emitió advertencia HLS | Respuesta incompatible con el archivo MP4 anunciado. Es compatible con un manifiesto HLS mal etiquetado, pero el cuerpo original no se conservó y esa hipótesis no debe presentarse como confirmada. |
| Descarga yt-dlp | adult_extra: extracción con 8 formatos y archivo final vacío | La ruta de descarga volvía a invocar yt-dlp con la URL, en vez de consumir el JSON de la extracción inicial. |

### Correcciones aplicadas en esta rama

- Opción 1 conserva el JSON completo de la extracción inicial y descarga mediante `--load-info-json`. No vuelve a resolver la publicación al pulsar una calidad. El archivo temporal se crea con permisos privados y no se imprimen sus URLs firmadas.
- La prueba E2E ahora cuenta los intentos de extracción de yt-dlp y exige que se reutilice una vez el contexto inicial.
- Las opciones originales de GenDownload exponen `qualityUnverified` cuando faltan dimensiones reales. La etiqueta de resolución puede seguir apareciendo, pero no se confunde con dimensiones verificadas.
- La firma inicial del archivo transferido se inspecciona localmente. Los manifiestos HLS y respuestas de texto no se entregan como si fueran vídeos MP4; se registran con un código de error específico.
- La prueba diferencia rechazos HTTP 422 del proveedor, respuestas multimedia inválidas y archivos vacíos de los fallos de lógica internos. Estos casos se conservan como inconclusos con su causa; la ausencia de una descarga válida para una plataforma sigue impidiendo declarar cobertura completa.
- No se incorporó fallback entre opciones, renovación de URLs, reintento con otro formato, FFprobe remoto ni ampliación genérica de hosts permitidos.

### Pendientes de validación

- Confirmar en CI que `--load-info-json` descarga correctamente formatos reales y que la cuenta de extracciones permanece en uno.
- Ejecutar de nuevo el caso X para comprobar si el prefijo real empieza por `#EXTM3U`. Si no, conservar el diagnóstico de archivo inválido sin afirmar que sea HLS.
- Obtener muestras recientes y públicamente accesibles para cada plataforma que recibió HTTP 422. Hasta entonces, la compatibilidad de esos casos permanece sin confirmar.
- Solicitar/consultar al proveedor telemetría real de cola y proxies; el endpoint de salud observado no la entregó.
- Repetir transferencias de YouTube/Instagram para distinguir latencia intermitente del stream de expiración o invalidez del enlace firmado. No renovar enlaces automáticamente.

