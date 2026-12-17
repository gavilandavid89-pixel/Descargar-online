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
