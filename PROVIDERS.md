# MediaGrab Pro: proveedores y enlaces de imagen

## Proveedores de video

### Política de selección por plataforma

La extracción de metadatos y formatos utiliza **un único proveedor por intento exitoso**. Los proveedores no se ejecutan en paralelo ni se consultan ambos para enriquecer, comparar o fusionar sus respuestas.

| Plataforma | Proveedor principal | Respaldo | Política |
|---|---|---|---|
| YouTube | GenDownload | Ninguno | Proveedor exclusivo. Conserva las etiquetas de GenDownload como no verificadas hasta la validación del archivo descargado; no consulta yt-dlp como respaldo. |
| TikTok | yt-dlp | GenDownload | Conserva el orden de prioridad del extractor TikTok (índice original de formato); la resolución define la categoría y el orden del proveedor desempata variantes equivalentes. GenDownload solo se intenta ante fallo o ausencia total de resultado útil, no para reemplazar una respuesta válida que no tenga pistas combinadas. |
| Instagram | yt-dlp | GenDownload | Dentro de la misma resolución prioriza el bitrate de vídeo y luego el orden del proveedor. Si el códec de vídeo no viene informado, exige dimensiones y URL/manifest válidos. No invoca GenDownload solo porque falten formatos combinados: las sondas históricas de sus streams no fueron concluyentes (0/4). El fallback normal sigue disponible si yt-dlp falla. |
| Facebook | yt-dlp | GenDownload | Conserva el orden de prioridad de yt-dlp para variantes equivalentes. Si yt-dlp devuelve vídeo pero ninguna pista combinada con audio integrado, consulta GenDownload una vez; solo cambia al resultado secundario si este entrega un archivo combinado verificable. La auditoría previa verificó 4/4 streams GenDownload para muestras de Facebook. |
| X/Twitter | yt-dlp | GenDownload | Las variantes sin códec solo se aceptan con dimensiones y URL/manifest; una publicación que sea solo imagen se devuelve como imagen y no dispara fallback de vídeo. Si yt-dlp termina correctamente sin medios, no se consulta GenDownload. |
| Douyin | yt-dlp | GenDownload | Mantiene la extracción primaria y el fallback independiente ante fallos compatibles; un desafío del extractor no se etiqueta automáticamente como inicio de sesión. No se inventan formatos si ambos proveedores no responden. |
| Reddit | yt-dlp | GenDownload | Las publicaciones de texto/imagen/galería sin vídeo no se tratan como descargas de vídeo disponibles; si yt-dlp termina correctamente sin medios, no se consulta GenDownload. Solo se anuncian archivos combinados que el proveedor identifique explícitamente. |
| Resto de plataformas compatibles | yt-dlp | GenDownload | Prioriza el extractor por defecto y desempata por bitrate cuando no hay una regla de plataforma documentada. El fallback solo se usa ante un fallo o resultado no utilizable según la política de cada sitio. |

El grupo **Resto de plataformas compatibles** incluye XHamster, Pornhub, XVideos, RedGifs y los sitios agrupados como `adult_extra` (RedTube, YouPorn, Tube8, SpankBang, Eporner, Tnaflix y XNXX), además de enlaces `generic` compatibles con yt-dlp. X/Twitter, Douyin y Reddit tienen filas propias porque sus respuestas y condiciones no son equivalentes.

Esta matriz regula exclusivamente la extracción de información y formatos para la descarga normal de medios. No gobierna el buscador de perfiles, la descarga/selección de audio ni la transcripción. Esos tres flujos mantienen sus propios puntos de entrada, lógica y proveedores; no heredan automáticamente la prioridad ni los fallbacks de esta matriz.

### Separación obligatoria de los cuatro flujos

La aplicación tiene cuatro secciones funcionales independientes. Compartir utilidades técnicas (por ejemplo, yt-dlp o FFmpeg) no las convierte en un único flujo ni autoriza a reutilizar entre ellas la política de proveedores.

| Sección | Responsabilidad | Límite de proveedores y datos |
|---|---|---|
| Descarga normal de vídeo | Analizar una URL, obtener metadatos y formatos de vídeo y descargar el formato elegido. | Es la única sección gobernada por la matriz de proveedores de vídeo de este documento. Un intento exitoso usa la respuesta de un solo proveedor; no se mezclan resultados. |
| Descarga de audio | Presentar las pistas de audio disponibles y sus bitrates/calidades para que la persona elija y obtener el audio correspondiente. | Es independiente de la matriz de fallback de vídeo. Debe reutilizar el audio/pista que ya ofrece el recurso y proveedor del análisis principal, o extraerlo del vídeo descargado cuando ya contiene audio. No debe llamar a un proveedor de respaldo solo para crear otra ruta de audio. Si el análisis determina que no hay una pista válida, se conserva ese estado y no se busca audio en otro proveedor. |
| Transcripción | Obtener texto a partir de subtítulos disponibles o del audio según el flujo propio de transcripción. | Mantiene su propio proveedor y configuración (Groq en el flujo configurado). No se cambia, sustituye ni invoca GenDownload para transcribir. La lógica de transcripción no debe modificar la selección de proveedores de descarga normal ni de audio. |
| Perfil de creadores | Resolver el perfil público, sus datos y la lista/paginación de publicaciones. | Mantiene sus extractores, fuentes y proveedores específicos por plataforma. No utiliza la matriz de fallback de descarga normal. Los cambios en esa matriz no deben alterar el descubrimiento del creador, la lectura del feed ni sus extractores especializados. |

#### Reglas de aislamiento

1. Un cambio en la matriz de descarga normal solo puede afectar la ruta de análisis/formatos de esa sección; no debe cambiar el proveedor, orden de fuentes, timeout, caché, paginación ni normalización propios del perfil de creadores.
2. El flujo de audio no debe provocar una segunda consulta a GenDownload ni a otro proveedor para completar una pista ausente. Se reutiliza el recurso ya resuelto; si no contiene audio válido, se informa/respeta la ausencia.
3. La transcripción conserva sus proveedores, credenciales, consentimiento y pasos actuales. No se debe redirigir audio de transcripción a GenDownload ni modificar la integración de Groq como parte de cambios de descarga.
4. El perfil de creadores puede utilizar yt-dlp u otros extractores propios cuando corresponda, incluso para plataformas cuyo flujo de descarga normal tenga otra política. Ese uso no constituye un fallback de descarga de vídeo.
5. Las pruebas deben identificar explícitamente qué sección cubren. Una prueba de descarga normal no demuestra que perfil, audio o transcripción funcionen; y una modificación en una sección debe incluir comprobaciones de no-regresión de las demás cuando comparta código.



La matriz describe la política general vigente. Si las pruebas demuestran que una plataforma rechaza una operación, no entrega una respuesta utilizable o requiere una excepción, se documentará esa capacidad y se actualizará la fila correspondiente. No se debe asumir que todos los sitios aceptan las mismas operaciones.

Las categorías Standard/HD/2K son comunes, pero el desempate dentro de la misma resolución no lo es: TikTok y Facebook respetan el orden de preferencia del proveedor; Instagram prioriza el bitrate de vídeo y después el orden original; YouTube conserva el orden GenDownload y la validación diferida. Solo Facebook tiene habilitado el fallback específico de proveedor cuando yt-dlp devuelve únicamente pistas separadas. Para la selección de calidad, primero se consideran todos los archivos muxed del proveedor: si existe al menos uno en cualquier resolución/categoría, se muestran únicamente las categorías que esos archivos cubren y no se combinan pistas para completar las demás. La combinación de una pista de vídeo y una de audio del mismo resultado de yt-dlp queda como último recurso, únicamente cuando no existe ningún archivo muxed válido en todo el resultado y el extractor confirma una pista de audio separada. No se combinan resultados de proveedores distintos ni se recodifica para inventar una calidad.

**Ficha inicial de YouTube:** cuando `YOUTUBE_API_KEY` está configurada, `POST /api/info` puede mostrar por separado metadatos oficiales básicos antes de solicitar formatos. Esa ficha no es un proveedor de formatos ni de descarga: no se fusiona con la respuesta de GenDownload y no habilita yt-dlp como respaldo.

### Reglas de ejecución

1. **Ejecución secuencial:** se intenta primero el proveedor principal. El respaldo no se ejecuta mientras el principal entregue un resultado utilizable.
2. **Fallback directo:** si el principal falla o no puede producir un resultado utilizable, se intenta el proveedor secundario indicado en la matriz, sin una consulta exploratoria adicional. La excepción son las restricciones explícitas de privacidad o audiencia: no se reenvía contenido restringido a otro proveedor ni se intenta eludir el control de la plataforma.
3. **Sin fallback para YouTube:** no se intenta yt-dlp después de un fallo de GenDownload. No existe una segunda vía de extracción configurada para YouTube.
4. **Resultados separados:** se conserva el resultado del proveedor que resolvió el intento. No se combinan metadatos de GenDownload y yt-dlp, no se hace una segunda extracción para completar campos y el respaldo no sobrescribe parcialmente la respuesta del principal.
5. **Trazabilidad interna:** los diagnósticos registran qué proveedor se intentó, cuál resolvió la solicitud y el motivo del fallo cuando corresponda. Estos datos son métricas internas y no deben exponerse como detalles técnicos al cliente.
6. **Sin llamadas redundantes:** un resultado exitoso del principal termina la selección de proveedor; no se llama al respaldo para comparar calidades ni para buscar datos adicionales.

### YouTube: enlaces firmados y verificación de calidad

GenDownload entrega YouTube mediante enlaces firmados del endpoint secuencial `/api/stream`, que no admite rangos de bytes. No se debe ejecutar FFprobe remoto sobre esos enlaces antes de la descarga: la inspección consume un prefijo del stream y puede invalidar el enlace que después necesita la descarga. La calidad se verifica sobre el archivo recibido, antes de entregarlo; si el proveedor declaró una etiqueta como 720p, las dimensiones reales deben coincidir con ese nivel. Mientras no se descargue el archivo, la calidad se presenta como no verificada.

La transcripción tiene un permiso opaco independiente del token de descarga/audio. Cuando GenDownload no ofrece una pista de audio separada, yt-dlp puede extraer `bestaudio/best` directamente desde la URL original para transcripción. Esto no cambia el proveedor exclusivo de descarga de YouTube ni crea una opción de descarga de audio; Groq continúa siendo el proveedor de transcripción configurado.

### Papel de FFprobe

FFprobe no es un proveedor de extracción de metadatos ni participa en la selección/fallback de proveedores. Se reserva para verificaciones técnicas que lo necesiten, por ejemplo confirmar que un archivo descargado contiene las pistas esperadas, comprobar códecs, dimensiones o duración, o validar la integridad del resultado.

Estas verificaciones pueden requerir abrir o inspeccionar el medio y añadir latencia. Por eso no se ejecuta FFprobe como una consulta preventiva para completar los metadatos de cada plataforma ni se usa para justificar una segunda extracción con otro proveedor.

### Calidad y dimensiones

La normalización de calidad respeta los datos que entrega el proveedor seleccionado. Cuando existen ancho y alto, la dimensión comparable se calcula con el lado menor. Si solo existe una dimensión, se conserva y se identifica como ancho o alto; no se inventa la dimensión ausente ni se convierten etiquetas genéricas del proveedor en resoluciones supuestas. Los valores originales, incluidos null, ausentes, vacíos y cero, deben permanecer distinguibles en la auditoría.

### Consideraciones de disponibilidad

GenDownload es un servicio externo y puede cambiar, limitar solicitudes o dejar de funcionar; no se considera una garantía. yt-dlp es software libre, pero la disponibilidad depende del extractor y de los controles de cada plataforma. Los errores de acceso, restricciones o verificaciones se registran como fallos; no se deben eludir controles de acceso.

## Enlaces directos a imágenes

- Detecta imágenes por el tipo MIME del servidor, aunque la URL no termine en `.jpg`, `.png` o similar.
- Muestra una vista previa y ofrece la descarga del archivo original.
- Acepta JPEG, PNG, WebP, GIF, AVIF, BMP, TIFF e iconos; SVG se excluye por seguridad.
- Límite de tamaño: 20 MB por imagen.
- Solo admite HTTPS y rechaza destinos que resuelvan a direcciones privadas/locales. Se siguen y vuelven a validar un máximo de cuatro redireccionamientos.
- Los enlaces a páginas web que contienen una imagen, en vez de apuntar al archivo de imagen, siguen necesitando un extractor específico para esa página.

## Seguridad y límites

Los proveedores externos pueden fallar por cambios en sus plataformas, límites, verificación, región o permisos. No se debe intentar eludir controles de acceso. Usa únicamente contenido al que tengas derecho de acceso y descarga.

## Galerías y carruseles

- El endpoint `POST /api/gallery` intenta extraer elementos separados con yt-dlp para publicaciones compatibles (Instagram, Facebook, X, YouTube y TikTok).
- La interfaz muestra una cuadrícula de hasta 20 elementos por consulta; seleccionar uno rellena el enlace y lo analiza individualmente para usar el flujo de descarga habitual.
- La extracción depende de que el extractor de cada plataforma exponga los elementos por separado. Si una publicación aparece como un único elemento, está restringida o el extractor no devuelve URLs de página, la galería puede no estar disponible.
- La consulta tiene un límite de 45 segundos, una lista acotada y no descarga automáticamente todos los archivos. Los elementos se procesan uno a uno para evitar descargas masivas accidentales.

## Buscador de perfiles y publicaciones

La vista de creador usa un flujo de fuentes escalonado, independiente del proveedor de descarga:

- **YouTube:** usa YouTube Data API cuando `YOUTUBE_API_KEY` está configurada para obtener avatar, descripción, estadísticas y publicaciones. Si la clave falta o la API falla, el orden reciente puede recurrir al feed público de yt-dlp; la API ya no es un requisito para abrir perfiles. El orden por popularidad solo se ofrece cuando la API puede respaldarlo.
- **Otras plataformas compatibles:** yt-dlp intenta leer el perfil público y sus publicaciones en modo `--flat-playlist`. La disponibilidad de avatar, descripción, seguidores, fechas y miniaturas depende de los datos públicos que cada plataforma exponga.
- **Datos incompletos:** los campos que la fuente no entrega permanecen vacíos. No se inventan seguidores, fechas, visualizaciones ni otros valores.
- **Paginación:** se procesa una página limitada por solicitud. El navegador conserva las páginas ya consultadas durante la sesión; el servidor no mantiene una caché paralela de feeds ni ejecuta consultas periódicas.
- **Caché de análisis y descargas:** los metadatos reutilizables se guardan únicamente en IndexedDB/sesión del navegador. El servidor no mantiene cachés de análisis por URL ni conserva URLs firmadas de TikTok entre solicitudes. Al iniciar una descarga de vídeo o audio, vuelve a consultar al proveedor y resuelve la selección solicitada. Los contextos internos asociados a una respuesta solo viven durante esa operación; los trabajos de FFprobe y permisos efímeros existen únicamente mientras una operación activa los necesita.

#### Extractores ligeros de perfiles (sin APIs externas)

- **XVideos:** se incorpora `yt_dlp_plugins/extractor/creator_profiles.py`, un plugin local para perfiles públicos, canales y modelos. Enumera publicaciones con la lista pública del sitio y entrega cada URL al extractor individual upstream de yt-dlp. No añade paquetes, navegador, servicio externo ni proceso residente. El Dockerfile lo instala junto al binario standalone y comprueba que yt-dlp lo detecte al construir la imagen.
- **XHamster:** se conserva el extractor upstream de yt-dlp para las rutas públicas `/users/` y `/creators/`. No se copia el plugin de terceros encontrado para `/pornstars/` porque ese repositorio no declara una licencia de reutilización verificable; esa variante queda pendiente de una implementación propia con pruebas.
- **Douyin:** no se integra todavía el repositorio `jiji262/douyin-downloader`. Su CLI actual documenta bloqueos de verificación para descargas individuales y el fallback de perfiles depende de Playwright/Chromium, lo que añade memoria y complejidad en Render sin garantizar resultados. Se mantiene fuera hasta encontrar un extractor ligero que funcione sin navegador.
- **Reddit y X:** se mantiene yt-dlp como primera vía donde sus extractores de perfil funcionen. No se añade `reddit-dl` porque exige Node.js 22.14+ y el contenedor actual usa Node 20; tampoco se añade gallery-dl como dependencia de producción en esta etapa. Las alternativas se pueden probar aisladas antes de asumir su coste y obligaciones de licencia.
- **RedGifs:** no se incorpora el servicio de API no documentada. No queremos añadir un servicio residente que dependa de endpoints internos cambiantes.
- No se añaden proveedores de pago, claves nuevas, APIs comerciales, Playwright, Chromium ni nuevos servicios externos para estas mejoras.

La integración de XVideos solo amplía la lectura de perfiles: el extractor upstream de yt-dlp sigue resolviendo los vídeos, formatos y descargas. Los perfiles vacíos, privados, bloqueados o sin publicaciones públicas deben devolver el error real; no se inventan datos ni se eluden controles de acceso.

## Presupuesto de yt-dlp para perfiles de YouTube

El presupuesto de yt-dlp de esta sección aplica únicamente a la consulta del feed público de creador cuando se usa el buscador de perfiles, no al análisis ni a la descarga de vídeos de YouTube. En el flujo de vídeo, la matriz de proveedores establece GenDownload como única vía; yt-dlp no se consulta como respaldo.

Las llamadas de yt-dlp usadas para consultar el feed público de creador comparten un presupuesto máximo de **10 segundos por flujo de extracción**. Los reintentos alternativos consumen el mismo presupuesto, no diez segundos adicionales. Si se agota, el buscador de perfiles puede recurrir a las fuentes de perfil que tenga disponibles y conserva los metadatos oficiales si los obtuvo. Esta excepción de perfiles no modifica la política de proveedores de vídeo.

## Subtítulos nativos de TikTok

El flujo de transcripción conserva yt-dlp como primer intento de subtítulos. Si no encuentra una pista utilizable y la fuente es un vídeo público de TikTok, ejecuta el extractor `tiktok-transcript` upstream fijado en el commit `95e3985ee4ed08478af3de24fcf22f0c4aef7572`.

El extractor consulta la página pública del vídeo, lee `__UNIVERSAL_DATA_FOR_REHYDRATION__`, localiza `video.claInfo.captionInfos` (también acepta las variantes snake_case), descarga la pista WebVTT y la normaliza a texto. No descarga el vídeo ni consume Whisper cuando encuentra subtítulos. El wrapper local `transcription/tiktok_native.py` devuelve solo el texto y el idioma a un archivo temporal privado; los ticks identifican el proceso como `tiktok-native` sin exponer URLs firmadas ni identificadores internos.

El upstream usa `yt-dlp` para descubrir publicaciones de perfiles y `curl_cffi` con impersonación Chrome para solicitar páginas públicas. En MediaGrab, el wrapper de transcripción opera sobre la URL de vídeo seleccionada, no consulta perfiles completos. La dependencia se instala en un entorno virtual aislado para no mezclar sus paquetes con los de Python del sistema.

**Límites:** depende del HTML/JSON público y del esquema de captions de TikTok; puede dejar de funcionar por cambios de estructura, ausencia de subtítulos, bloqueos o límites de frecuencia. Si falla, el motor continúa con la descarga de audio y Whisper. No se realizan reintentos ilimitados ni se debe tratar una respuesta 403/429 o una verificación como autorización para acceder a contenido restringido.

Fuente upstream: https://github.com/smnmxn/tiktok-transcript (MIT, según el README del proyecto).

## Reconocimiento de voz externo (opt-in)

El flujo intenta primero los subtítulos disponibles de la plataforma y mantiene Whisper local como respaldo. Solo si la persona activa expresamente la casilla de consentimiento se envía el audio al proveedor externo configurado. La clave permanece en una variable privada del servidor y nunca se expone al navegador ni se guarda en el repositorio.

### Proveedores integrados

- **Groq Whisper API** — primer proveedor externo cuando existe `GROQ_API_KEY`. Recibe el WAV preparado por FFmpeg y devuelve la transcripción en una solicitud.
- **Speechmatics Batch API** — proveedor externo secundario opcional. Solo se intenta si `SPEECHMATICS_API_KEY` está configurada y Groq no está disponible o falla.
- El orden efectivo es Groq y después Speechmatics, según las claves presentes en el entorno. Si ningún proveedor externo está configurado o ambos fallan, continúa Whisper local.
- La clave se lee únicamente desde variables privadas del servidor; nunca se expone al navegador ni se guarda en el repositorio.

### Variables privadas del servidor

- `GROQ_API_KEY` (opcional; habilita el primer proveedor externo)
- `GROQ_TRANSCRIPTION_MODEL` (opcional; por defecto `whisper-large-v3-turbo`)
- `GROQ_TRANSCRIPTION_LANGUAGE` (opcional; por defecto `es`)
- `SPEECHMATICS_API_KEY` (opcional; habilita el proveedor externo secundario)
- `SPEECHMATICS_REGION` (opcional: `eu1`, `us1` o `au1`; por defecto `eu1`)
- `SPEECHMATICS_LANGUAGE` (opcional; por defecto `es`)
- `SPEECHMATICS_MODEL` (opcional; por defecto `standard`)
- `SPEECHMATICS_JOB_TIMEOUT_MS` (opcional; máximo 12 horas)

El adaptador de Speechmatics usa el endpoint Batch v2 y autenticación Bearer. Nunca registres ni publiques claves. Si una clave se expone, revócala y crea otra. Las cuentas y la aceptación de sus condiciones deben gestionarse por una persona con autoridad legal para hacerlo.

### Proveedores retirados

Se retiraron IBM Watson, Azure, Gemini, Cloudflare Workers AI, Cartesia, YouTubeTranscript.dev y ElevenLabs según la selección y los requisitos de elegibilidad y coste. Groq no está retirado: permanece como primer proveedor externo cuando su clave está configurada.

### Subtítulos de YouTube: situación actual

La API oficial de YouTube permite descargar subtítulos únicamente cuando la cuenta autenticada tiene permiso para editar el vídeo; no es una solución general para transcripciones de vídeos públicos ajenos. Supadata queda como candidato de investigación, no está integrado ni tiene clave configurada. Su plan gratuito ofrece 100 créditos mensuales, sin tarjeta y con límite de 1 solicitud por segundo; cada transcripción nativa consume 1 crédito y la generación con IA consume 2 créditos por minuto. La cuota se reinicia mensualmente y no se acumula. La documentación legal exige que quien use el servicio tenga capacidad legal y autoridad para vincular a la entidad en cuyo nombre actúe; antes de habilitarlo debe revisarlo y gestionarlo una persona adulta autorizada.

Fuentes:
- Speechmatics authentication: https://docs.speechmatics.com/get-started/authentication
- Speechmatics Batch API create job: https://docs.speechmatics.com/api-ref/batch/create-a-new-job
- Speechmatics Batch API get job: https://docs.speechmatics.com/api-ref/batch/get-job-details
- Speechmatics Batch API transcript: https://docs.speechmatics.com/api-ref/batch/get-the-transcript-for-a-transcription-job
- Supadata pricing: https://supadata.ai/pricing
- Supadata terms: https://supadata.ai/legal/terms
- YouTube captions API: https://developers.google.com/youtube/v3/docs/captions/download
