# Inventario real: perfiles de creador y transcripción

> **Propósito:** describir lo que existe en el código de esta rama, no lo que debería existir ni lo que se planea implementar. Este documento es el inventario factual de referencia para estos dos flujos. Las reglas de arquitectura y las brechas pendientes se documentan por separado.

## 1. Perfil de creador

### Punto de entrada y comportamiento común

- Endpoint: `POST /api/creator/feed` en `server.js`.
- La interfaz está en `public/creator-feed.js`.
- Acepta una URL de perfil o, en los casos soportados, una URL de publicación/vídeo desde la que resolver el creador.
- Solicita hasta **24 publicaciones por página**. Usa cursor para continuar y limita el cursor recibido a 500 caracteres.
- La interfaz conserva las páginas ya consultadas en una caché de sesión en memoria; el servidor responde con `Cache-Control: no-store`.
- Los órdenes posibles en la interfaz son reciente, antiguo y popular, pero el servidor solo permite los que la fuente concreta declara como compatibles. No debe interpretarse que todas las plataformas ofrecen los tres órdenes.
- Los campos que no llegan desde la fuente quedan vacíos, nulos o con el valor predeterminado explícito de la normalización; no existe una fuente universal que complete los datos de todas las plataformas.

### Fuentes que existen hoy

| Plataforma / caso | Fuente actual | Qué aporta y límites |
|---|---|---|
| **YouTube** | YouTube Data API cuando está configurada `YOUTUBE_API_KEY`. | `getYouTubeCreatorPage()` obtiene datos del canal y publicaciones, incluyendo título, descripción, miniatura/avatar, estadísticas y detalles de vídeo disponibles en la API. El código soporta orden reciente y popular cuando la API lo permite. |
| **YouTube: API ausente o fallida** | yt-dlp como fuente alternativa **solo para el feed reciente**. | El endpoint intenta `getFlatCreatorPage()` cuando no hay datos de la API o falla. Para orden antiguo/popular no inventa resultados: devuelve que ese orden no está disponible. Esta ruta de respaldo existe hoy, aunque no equivale a una integración de perfil basada en YouTube Data API. |
| **TikTok: entrada desde un vídeo** | Integración específica TikTok en `transcription/tiktok_creator.js` y `transcription/tiktok_native.py`, además de oEmbed. | Primero intenta TikTok oEmbed para resolver la identidad pública del autor (`@handle`). oEmbed no aporta biografía ni estadísticas de audiencia. Si hace falta, la extracción nativa del vídeo puede aportar nombre, biografía, avatar, seguidores, seguidos, likes, número de vídeos, verificación y `sec_uid`, según lo que exponga la respuesta pública. |
| **TikTok: publicaciones del creador** | Feed `--flat-playlist` de yt-dlp, con variantes para el identificador público `sec_uid`. | La identificación del autor es específica de TikTok, pero la enumeración del feed sigue pasando por yt-dlp. Si falla, el endpoint puede devolver el perfil identificado con una lista de publicaciones vacía y un aviso explícito. |
| **TikTok: enriquecimiento** | Extractor nativo de metadatos del vídeo mediante `tiktok_creator.js`. | Puede completar datos de autor y de la publicación cuando hay una entrada de vídeo utilizable. No garantiza que TikTok entregue feed, estadísticas o subtítulos en todos los casos. |
| **Otras plataformas compatibles** | yt-dlp con `--flat-playlist` y los argumentos/cookies específicos configurados para la plataforma. | El perfil/feed depende del extractor disponible y de los datos públicos que entregue. Para una URL de publicación, el servidor puede usar `--dump-single-json` para descubrir `channel_url`, `uploader_url` o `playlist_webpage_url` antes de consultar el feed. No hay una API de perfil propia integrada para cada una de estas plataformas. |

### Adaptaciones específicas que sí existen

- **X/Twitter:** el código contempla variantes de API del extractor de yt-dlp al consultar feeds.
- **XVideos:** existe el plugin local `yt_dlp_plugins/extractor/creator_profiles.py` para enumerar perfiles/canales/modelos públicos; las publicaciones individuales siguen resolviéndose con el extractor upstream.
- **XHamster:** se usa el extractor upstream de yt-dlp para las rutas públicas implementadas; otras variantes de perfil no están cubiertas por una integración propia.
- **Douyin, Reddit, RedGifs y el resto:** no asumir una integración de perfil independiente solo porque la descarga de medios funcione. La cobertura efectiva depende del extractor y de las rutas implementadas; no hay una API global de perfiles.

### Datos y límites de la interfaz

- El modelo visual puede mostrar nombre, plataforma, avatar, descripción y contadores como seguidores, siguiendo, likes y publicaciones cuando están disponibles.
- Las tarjetas de publicaciones pueden mostrar miniatura, duración, título, visualizaciones y fecha.
- Un campo vacío no demuestra que la plataforma tenga valor cero: puede significar que la fuente no lo entregó o que la normalización no pudo interpretarlo.
- El endpoint devuelve información de fuente/diagnóstico, y puede responder un perfil parcial cuando TikTok permite identificar al autor pero bloquea el feed.

### Archivos y pruebas de referencia

- Implementación: `server.js`, `public/creator-feed.js`, `transcription/tiktok_creator.js`, `transcription/tiktok_native.py`.
- Plugin de perfiles: `yt_dlp_plugins/extractor/creator_profiles.py`.
- Pruebas relacionadas: `test/creator-feed-ui.test.js`, `test/creator-profile-download-e2e.js`, `test/tiktok-creator.test.js`, `test/creator-extractor-plugin.test.py`.
- Workflows relacionados: `.github/workflows/creator-profile-download-e2e.yml`, `.github/workflows/tiktok-creator-e2e.yml`.

## 2. Transcripción

### Entradas y preparación

- La API de transcripción está en `transcription/router.js`; la cola y la ejecución están en `transcription/manager.js`.
- Se puede enviar un archivo de audio/vídeo al endpoint de trabajos o iniciar una transcripción desde una pista de audio identificada por `formatId` en el análisis.
- La selección de proveedor de análisis (Opción 1 = yt-dlp, Opción 2 = GenDownload) es independiente del motor ASR. Si la respuesta original del proveedor seleccionado incluye una pista de audio separada, esa pista se conserva como formato/recurso disponible para que la persona pueda descargar audio. No se debe perder, ocultar ni reconstruir esa pista por tratarse de un flujo de transcripción.
- Cuando la transcripción se inicia desde una pista del análisis, `resolveSource(formatId)` resuelve el recurso de audio que ya pertenece a esa extracción. En el estado actual, `transcription/router.js` valida streams remotos firmados de GenDownload en `gendownload.com` / `dl.gendownload.com`, endpoint `/api/stream`; esta ruta usa el recurso como entrada multimedia, no a GenDownload como motor ASR. El código actual de esta ruta remota está limitado a GenDownload; no demuestra todavía que una URL de audio de yt-dlp pueda utilizar el mismo mecanismo.
- Los archivos locales/aportados se procesan desde su ruta temporal.
- Cuando no se obtienen subtítulos utilizables, FFmpeg convierte el medio/audio recibido a WAV mono de 16 kHz. FFprobe comprueba duración y validez según la ruta de entrada.

### Obtención de subtítulos: orden real actual

1. **yt-dlp genérico:** `transcription/subtitles.js` ejecuta yt-dlp con `--skip-download --write-subs --write-auto-subs --sub-langs all`. Intenta subtítulos manuales y automáticos para cualquier URL compatible con yt-dlp. No descarga el vídeo en este paso.
2. **TikTok nativo, solo si el primer paso no encuentra una pista utilizable:** para URLs de vídeo TikTok, ejecuta el wrapper `transcription/tiktok_native.py`, que consulta la página pública y extrae las pistas WebVTT anunciadas en `captionInfos`. Devuelve texto e idioma y limpia el archivo temporal.
3. **Sin subtítulos utilizables:** continúa al reconocimiento de voz a partir del audio. No hay una integración general de subtítulos nativos para YouTube ni para todas las demás plataformas.

Importante: el paso 1 sigue usando yt-dlp para descubrir y descargar los archivos de subtítulos. El paso 2 es la integración nativa específica de TikTok; no convierte el paso 1 en una integración nativa.

### Motores que convierten audio en texto (ASR)

| Motor | Estado y orden actual |
|---|---|
| **Groq Whisper API** | Primer proveedor externo cuando existe `GROQ_API_KEY`. Usa el modelo configurado en `GROQ_TRANSCRIPTION_MODEL` (por defecto `whisper-large-v3-turbo`) y el idioma configurado en `GROQ_TRANSCRIPTION_LANGUAGE` (por defecto `es`). |
| **Speechmatics Batch API** | Segundo proveedor externo opcional cuando existe `SPEECHMATICS_API_KEY`. Usa región, idioma y modelo configurables. Se intenta después de Groq si está habilitado y Groq no devuelve una transcripción utilizable. |
| **Whisper local** | Motor local de respaldo cuando no hay proveedor externo habilitado o los externos no producen texto. Se ejecuta con el binario/modelo local y CPU. |

Groq y Speechmatics son los servicios ASR externos; Whisper local es el motor ASR local. yt-dlp y GenDownload **no son motores de reconocimiento de voz**.

### YouTube y otras fuentes de subtítulos

- YouTube Data API está integrada para metadatos/canales, pero no existe en este código una integración general que descargue subtítulos de vídeos públicos ajenos.
- La descarga oficial de captions de YouTube está limitada por los permisos de la cuenta propietaria/editorial del vídeo; no debe presentarse como solución universal.
- Supadata aparece en documentación como candidato investigado, no como integración activa.
- TikTok es la única ruta nativa específica de subtítulos que se identifica en el flujo actual. Las demás plataformas pasan primero por la búsqueda genérica de yt-dlp.

### Archivos y pruebas de referencia

- Implementación: `transcription/router.js`, `transcription/manager.js`, `transcription/subtitles.js`, `transcription/providers.js`, `transcription/tiktok_native.py`.
- Integración TikTok reutilizada por el perfil: `transcription/tiktok_creator.js`.
- Pruebas: `test/transcription-subtitles.test.js`, `test/tiktok-native-subtitles.test.js`, `test/transcription-providers.test.js`, `test/transcription.test.js`, `test/transcription-ticks.test.js`, `test/transcription-source-format.test.js`.

## 3. Diferencia entre el estado real y las reglas que queremos cumplir

Este inventario **no declara que todas las rutas actuales sean conformes**. Registra explícitamente las discrepancias para que no se confundan las reglas objetivo con el código existente:

1. **Perfiles:** la rama todavía usa yt-dlp como enumerador genérico de feeds en varias plataformas y como alternativa al feed reciente de YouTube cuando la API no está disponible o falla. TikTok tiene identificación/metadatos específicos, pero su enumeración de publicaciones también usa yt-dlp.
2. **Subtítulos:** el primer intento de subtítulos sigue siendo yt-dlp para cualquier plataforma compatible; TikTok nativo se intenta después. Esto contradice la regla objetivo de no usar yt-dlp en transcripción.
3. **Reutilización de audio:** la ruta `/jobs/from-source` acepta actualmente un `formatId` y resuelve un stream firmado de GenDownload que ya corresponde a una pista de audio del análisis. Esto es reutilización del recurso obtenido en la extracción inicial, no una segunda extracción ni un motor ASR. La implementación remota actual está limitada a GenDownload; la compatibilidad equivalente para una pista de audio de yt-dlp no queda demostrada por esta ruta.
4. **ASR:** los motores que realizan el reconocimiento son Groq, Speechmatics y Whisper local. No se debe describir yt-dlp ni GenDownload como motores de transcripción.

Por tanto, cuando se hable del **estado implementado**, usar las descripciones de las secciones 1 y 2. Cuando se hable del **comportamiento objetivo**, aplicar `docs/PROVIDER_SELECTION_RULES.md`. No afirmar que las discrepancias están corregidas hasta modificar el código y añadir pruebas que demuestren que los flujos de perfil/transcripción no llaman a los proveedores prohibidos.

## 4. Regla para futuras modificaciones

- Mantener separados el perfil/feed, la extracción/descarga normal, la disponibilidad de formatos de audio y el reconocimiento ASR.
- Las pistas de audio que ya entrega la extracción inicial del proveedor elegido son formatos descargables de primera clase. Conservar sus metadatos y enlaces originales para que la persona pueda seleccionar descargar audio.
- Si la transcripción reutiliza una pista de audio ya obtenida por el análisis, debe resolver exactamente ese recurso mediante su `formatId`; no debe repetir la extracción ni cambiar de proveedor. La reutilización del recurso no convierte a yt-dlp o GenDownload en motores ASR.
- Una integración específica de una plataforma no implica cobertura de las demás.
- No presentar yt-dlp/GenDownload como APIs universales de perfiles, ni como motores ASR.
- Si se retira una fuente, actualizar este inventario y las pruebas correspondientes en el mismo cambio.
- Los valores ausentes, nulos, vacíos y cero deben conservarse como estados distintos; no completar datos por inferencia.
