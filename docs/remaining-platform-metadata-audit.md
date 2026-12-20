# Auditoría de metadatos de plataformas restantes

Este documento describe cómo leer el artefacto `remaining-platform-metadata-audit` generado por `.github/workflows/platform-metadata-audit.yml`.

## Alcance

La auditoría compara, de forma secuencial y sin descargar archivos multimedia:

- yt-dlp: `--skip-download --dump-single-json`.
- GenDownload: `POST https://gendownload.com/api/extract` con `{ "url": "..." }`.

Los 15 casos públicos cubiertos son X, Douyin, Reddit, XHamster, Pornhub, XVideos, RedGifs, RedTube, YouPorn, Tube8, SpankBang, Eporner, TNAFlix, XNXX y Vimeo como URL genérica.

## Qué conserva el informe

Cada resultado guarda la respuesta parseada completa del proveedor en `ytDlp.metadata` o `genDownload.metadata`, sin recortar profundidad, cantidad de claves, longitud de arrays ni textos, con un límite de seguridad de 16 MiB por respuesta. Se redaccionan credenciales y URLs de medios: para estas últimas solo se conserva protocolo y host.

`fieldAudit` enumera todas las rutas y tipos observados, además de separar:

- `nulls`: claves presentes con valor null.
- `emptyStrings`: claves presentes con cadena vacía.
- `emptyArrays`: arrays presentes sin elementos.
- `zeros`: valores numéricos cero.
- `present`: rutas presentes, para compararlas y detectar rutas ausentes en el otro proveedor.

La ausencia de una clave no se transforma en null ni en cero. Si un proveedor falla o agota el tiempo de espera, no se fabrica un objeto de metadatos: se registra el estado y el error sanitizado.

## Campos observados en la última extracción válida disponible

El informe previo del 16 de diciembre de 2026 obtuvo metadatos de yt-dlp para RedGifs y TNAFlix. GenDownload agotó el tiempo de espera en los 15 casos; por tanto, no hay todavía un esquema real de GenDownload que documentar.

### RedGifs (yt-dlp)

Campos raíz observados: `id`, `webpage_url`, `extractor_key`, `extractor`, `title`, `timestamp`, `uploader`, `duration`, `view_count`, `like_count`, `categories`, `tags`, `age_limit`, `formats`, `original_url`, `webpage_url_basename`, `webpage_url_domain`, `playlist`, `playlist_index`, `display_id`, `fulltitle`, `duration_string`, `upload_date`, `release_year`, `requested_subtitles`, `_has_drm`, `epoch`, `requested_downloads`, `url`, `format_id`, `width`, `height`, `quality`, `protocol`, `ext`, `video_ext`, `audio_ext`, `vbr`, `abr`, `tbr`, `resolution`, `dynamic_range`, `aspect_ratio`, `filesize_approx`, `http_headers`, `format`, `_type`, `_version`.

Campos de formato observados: `url`, `format_id`, `width`, `height`, `quality`, `protocol`, `ext`, `video_ext`, `audio_ext`, `vbr`, `abr`, `tbr`, `resolution`, `dynamic_range`, `aspect_ratio`, `filesize_approx`, `http_headers`, `format`.

Se observaron dos formatos: 270×480 y 608×1080. La dimensión normalizada por lado menor es 270 y 608, respectivamente.

### TNAFlix (yt-dlp)

Campos raíz observados: `id`, `display_id`, `title`, `description`, `thumbnails`, `duration`, `age_limit`, `uploader`, `view_count`, `comment_count`, `average_rating`, `categories`, `formats`, `webpage_url`, `original_url`, `webpage_url_basename`, `webpage_url_domain`, `extractor`, `extractor_key`, `playlist`, `playlist_index`, `thumbnail`, `fulltitle`, `duration_string`, `release_year`, `requested_subtitles`, `_has_drm`, `epoch`, `requested_downloads`, `url`, `ext`, `height`, `format_id`, `protocol`, `video_ext`, `audio_ext`, `vbr`, `abr`, `tbr`, `resolution`, `dynamic_range`, `aspect_ratio`, `filesize_approx`, `http_headers`, `format`, `_type`, `_version`.

Campos de formato observados: `url`, `ext`, `height`, `format_id`, `protocol`, `video_ext`, `audio_ext`, `vbr`, `abr`, `tbr`, `resolution`, `dynamic_range`, `aspect_ratio`, `filesize_approx`, `http_headers`, `format`.

Se observaron formatos etiquetados 144p y 240p, con altura disponible pero anchura ausente. No se inventa la anchura ni se calcula el lado menor cuando falta una de las dos dimensiones.

### Nulos, ausencias y vacíos observados en esa misma ejecución

- RedGifs: `vbr`, `abr`, `tbr` y `filesize_approx` fueron null en ambos formatos; también aparecieron como null `playlist`, `playlist_index`, `release_year`, `requested_subtitles`, `_has_drm` y algunos datos de versión.
- TNAFlix: `uploader`, `view_count`, `comment_count` y `average_rating` fueron null. En los dos formatos fueron null `vbr`, `abr`, `tbr`, `aspect_ratio` y `filesize_approx`; también se observaron nulls en `playlist`, `playlist_index`, `release_year`, `requested_subtitles`, `_has_drm` y datos de versión.
- TNAFlix devolvió `categories[0]` como cadena vacía, no como null.
- TNAFlix no incluyó la clave `width` en sus formatos. Es una ausencia, no un null ni un valor cero.

## Interpretación y límites

- Un workflow que termina correctamente significa que el proceso de auditoría terminó; no significa que cada plataforma haya entregado metadatos.
- Un timeout de GenDownload no demuestra que la plataforma sea incompatible: solo significa que no se obtuvo respuesta dentro del límite configurado.
- Los datos anteriores son observaciones de una extracción concreta, no una promesa de que los mismos campos estarán siempre disponibles.
- El informe más reciente del artefacto de Actions es la fuente de verdad para cada ejecución.
- La política de hosts de `gendownload-policy.js` valida URLs de medios entregadas por GenDownload. No debe aplicarse a URLs de yt-dlp. Por eso el host `media.redgifs.com` visto en yt-dlp no justifica ampliar esa allowlist.

## Resultados de la segunda auditoría completa (17 de diciembre de 2026)

Artefacto: ejecución de GitHub Actions `50130445873`, informe generado `2026-12-17T18:49:08.996Z`, 15 casos, timeout de GenDownload configurado en 60.000 ms. El job terminó correctamente y subió el artefacto. Un resultado HTTP 422 es una respuesta real del proveedor, no un timeout ni una extracción satisfactoria.

### GenDownload: esquema real observado

En las dos respuestas satisfactorias, GenDownload devolvió exactamente estas claves raíz: `title`, `thumbnail`, `duration`, `source`, `formats`. Cada elemento de `formats` observado contenía: `label`, `type`, `ext`, `filesize`, `url`. No devolvió dimensiones explícitas (`width`/`height`) ni FPS, codec o bitrate en estos ejemplos.

- **RedGifs:** HTTP 200, 6.229 ms. `title="Hotwife Legs Thick"`, `thumbnail=null`, `duration=null`, `source="default"`. Un formato: `label="Video"`, `type="video"`, `ext="mp4"`, `filesize=null`. No hay calidad/resolución explícita en la respuesta de GenDownload.
- **XNXX:** HTTP 200, 10.645 ms. `title="Skyrim Test Video"`, `thumbnail` presente, `duration=null`, `source="twitter"`. Ocho formatos: 1080p, 720p, 480p, 360p, 250p, HIGH, LOW (todos `type="video"`, `ext="mp4"`) y Audio (`type="audio"`, `ext="mp3"`). `filesize=null` en los ocho. Las URLs de medios se guardan redactadas por seguridad.

### GenDownload: respuestas no satisfactorias

Los otros 13 casos devolvieron HTTP 422. Respuestas de error observadas:

- X: `Could not fetch this link. Please check it and try again.`
- Douyin: `Douyin is currently blocking automated downloads for this video. This is a Douyin-side restriction — please try again later.`
- Reddit, XHamster, Pornhub, XVideos, RedTube, YouPorn, Tube8, SpankBang, Eporner, TNAFlix y Vimeo genérico: `Could not fetch this link. Please check it and try again.`

Por tanto, el resultado real de esta ejecución es **2/15 extracciones satisfactorias de GenDownload** (RedGifs y XNXX), no 15/15.

### yt-dlp: extracción adicional

En esta ejecución yt-dlp también extrajo metadatos para RedTube, además de RedGifs y TNAFlix. RedTube devolvió 8 formatos: cuatro etiquetas directas 240p/480p/720p/1080p (solo altura indicada) y cuatro variantes HLS con dimensiones 426×240, 854×480, 1280×720 y 1920×1080; las HLS declararon 59,96 FPS, codec de vídeo AVC y audio AAC. Los campos de bitrate de vídeo/audio fueron null en los formatos observados, y varios campos opcionales (format_index, preference, quality) también fueron null.

Los fallos de yt-dlp en los otros 12 casos fueron específicos de las muestras: X redirigió a un host no soportado; Douyin pidió cookies recientes; Reddit pidió autenticación; XHamster tuvo un KeyError del extractor; Pornhub informó que el vídeo estaba deshabilitado; XVideos y XNXX devolvieron 404; YouPorn indicó página no disponible; Tube8 no encontró formatos; SpankBang devolvió 403; Eporner no pudo extraer el hash; Vimeo pidió sesión autenticada. No se debe generalizar una muestra no disponible como incompatibilidad total de la plataforma.

### Comparación y calidad de evidencia

- GenDownload aportó una respuesta utilizable para RedGifs y XNXX, mientras yt-dlp falló en XNXX por 404 y tuvo éxito en RedGifs.
- Para RedTube y TNAFlix solo hubo extracción útil de yt-dlp en esta ejecución.
- El esquema GenDownload observado no garantiza dimensiones; las etiquetas de XNXX son etiquetas de proveedor, no dimensiones numéricas verificadas. Para el selector de calidad, conservar la etiqueta original cuando falten ancho y alto; no fabricar dimensiones ni calcular el lado menor a partir de una etiqueta.
- Los errores HTTP 422 deben conservarse como fallos del proveedor y activar el fallback secuencial según la política existente; no son evidencia para quitar plataformas de la lista.
- Los campos nulos y ausentes permanecen distintos. El informe completo es el artefacto de la ejecución; esta sección resume las observaciones importantes sin reemplazarlo.
