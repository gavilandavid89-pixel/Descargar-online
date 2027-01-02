# MediaGrab Pro: proveedores y enlaces de imagen

## Proveedores de vídeo

### Selector explícito por plataforma

La interfaz presenta **Opción 1** y **Opción 2** (sin mostrar los nombres internos de los proveedores). La persona elige cuál utilizar antes de analizar el enlace. **No hay cambio automático al otro proveedor si el elegido falla**, ni ejecución en paralelo, comparación de resultados o mezcla de respuestas.

- **Opción 1** corresponde al proveedor principal declarado para la plataforma.
- **Opción 2** corresponde al proveedor alternativo declarado para esa plataforma; solo aparece cuando existe.
- YouTube ofrece una única opción porque GenDownload es su proveedor exclusivo.
- El nombre interno `fallbacks` de la configuración de plataforma se reutiliza como catálogo de proveedores alternativos disponibles para el selector; en el flujo normal de la interfaz no significa que se ejecuten como respaldo automático.

| Plataforma | Opción 1 | Opción 2 | Política de formatos |
|---|---|---|---|
| YouTube | GenDownload | No disponible | Proveedor exclusivo. Conserva las etiquetas de GenDownload como no verificadas hasta la validación del archivo descargado; no consulta yt-dlp. |
| TikTok | yt-dlp | GenDownload | Conserva el orden original de formatos de yt-dlp; la resolución define la categoría y el orden del proveedor desempata variantes equivalentes. La opción elegida se respeta durante análisis y descarga. |
| Instagram | yt-dlp | GenDownload | Dentro de la misma resolución prioriza el bitrate de vídeo y luego el orden del proveedor. Si el códec de vídeo no viene informado, exige dimensiones y URL/manifest válidos. Las sondas históricas de streams GenDownload no fueron concluyentes (0/4); elegir esa opción no garantiza que el proveedor entregue formatos. |
| Facebook | yt-dlp | GenDownload | Conserva el orden de prioridad de yt-dlp para variantes equivalentes. La auditoría previa verificó 4/4 streams GenDownload para muestras de Facebook. |
| X/Twitter | yt-dlp | GenDownload | Las variantes sin códec solo se aceptan con dimensiones y URL/manifest; una publicación que sea solo imagen se devuelve como imagen. |
| Douyin | yt-dlp | GenDownload | Mantiene el orden del proveedor elegido; un desafío del extractor no se etiqueta automáticamente como inicio de sesión. No se inventan formatos si el proveedor seleccionado no responde. |
| Reddit | yt-dlp | GenDownload | Las publicaciones de texto/imagen/galería sin vídeo no se tratan como descargas de vídeo disponibles. Solo se anuncian archivos combinados que el proveedor seleccionado identifique explícitamente. |
| Resto de plataformas compatibles | yt-dlp | GenDownload | Prioriza el orden del extractor seleccionado y desempata por bitrate cuando no hay una regla de plataforma documentada. |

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

Las categorías Standard/HD/2K son comunes, pero el desempate dentro de la misma resolución no lo es: TikTok y Facebook respetan el orden de preferencia del proveedor; Instagram prioriza el bitrate de vídeo y después el orden original; YouTube conserva el orden GenDownload y la validación diferida. La elección de Opción 1 u Opción 2 es explícita y se mantiene durante el análisis y la descarga. Para la selección de calidad, primero se consideran todos los archivos muxed del proveedor elegido: si existe al menos uno en cualquier resolución/categoría, se muestran únicamente las categorías que esos archivos cubren y no se combinan pistas para completar las demás. La combinación de una pista de vídeo y una de audio del mismo resultado del proveedor elegido queda como último recurso, únicamente cuando no existe ningún archivo muxed válido en todo el resultado y el extractor confirma una pista de audio separada. No se combinan resultados de proveedores distintos ni se recodifica para inventar una calidad.

**Ficha inicial de YouTube:** cuando `YOUTUBE_API_KEY` está configurada, `POST /api/info` puede mostrar por separado metadatos oficiales básicos antes de solicitar formatos. Esa ficha no es un proveedor de formatos ni de descarga: no se fusiona con la respuesta de GenDownload y no habilita yt-dlp como respaldo.

### Reglas de selección y ejecución

1. **Elección del usuario:** la interfaz conserva la selección numerada y la envía tanto a `/api/info` como a `/api/formats`. La opción predeterminada es Opción 1, pero la persona puede elegir Opción 2 antes de analizar.
2. **Un proveedor por solicitud:** el servidor resuelve la opción para la plataforma y consulta únicamente al proveedor elegido. No ejecuta el otro proveedor en paralelo ni lo consulta para comparar, enriquecer o completar metadatos.
3. **Misma elección al descargar:** el permiso opaco de cada formato conserva la identidad del proveedor y la descarga vuelve a consultar ese mismo proveedor. No se cambia silenciosamente de proveedor ni de formato.
4. **Fallo del proveedor elegido:** se informa que esa opción no entregó enlaces utilizables y se invita a probar la otra opción, si está disponible. El cambio debe hacerlo la persona; no se realiza automáticamente.
5. **Opciones por plataforma:** Opción 2 solo existe cuando la plataforma declara un proveedor alternativo. YouTube solo ofrece Opción 1 (GenDownload).
6. **Trazabilidad interna:** los diagnósticos registran qué proveedor se eligió y el motivo del fallo cuando corresponda. Los detalles técnicos y URLs internas no se exponen al cliente.

### Presentación de formatos y entrega directa

- **Opción 1:** conserva el selector categorizado existente (Estándar/SD, HD, 2K/Ultra y las opciones no verificadas que correspondan). Solo publica los ganadores que cumplan la política de calidad y audio.
- **Opción 2 cuando corresponde a GenDownload:** muestra cada formato de vídeo que el proveedor entregó, en su orden original y con su etiqueta original. No lo fuerza a las categorías de Opción 1 ni inventa resolución, tamaño, extensión o presencia de audio cuando esos datos no fueron informados.
- Cada formato de Opción 2 tiene un permiso cifrado ligado al ID exacto del formato, a la URL analizada y a su etiqueta/extensión reportadas. Al descargar, se vuelve a consultar el mismo proveedor y se rechaza la selección si cambió o desapareció; nunca se sustituye por otra opción.
- **Entrega directa:** cuando el formato exacto ofrece un archivo HTTPS apto, un host/CDN permitido, un contenedor admitido y evidencia de audio integrado, el servidor redirige el navegador al proveedor. El archivo no atraviesa Render.
- Los streams secuenciales `/api/stream`, enlaces que requieren cabeceras privadas, formatos sin extensión admitida o audio no confirmado no se redirigen directamente. Se usa la ruta segura del servidor y FFprobe valida el archivo recibido. Si FFprobe confirma que el vídeo no tiene audio, solo se combina una pista separada explícita del mismo resultado de GenDownload y como último recurso; si no puede confirmarse un archivo completo, la descarga se rechaza.
- La entrega directa no significa saltarse la validación del destino: se mantienen la lista de hosts permitidos, comprobación HTTPS/DNS/IP pública y validación de redirecciones. La selección explícita del usuario no activa un proveedor alternativo automáticamente.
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

## Perfiles de creador y transcripción: inventario vigente

La descripción factual de las fuentes realmente implementadas, sus límites, rutas y pruebas está centralizada en **[docs/CREATOR_AND_TRANSCRIPTION_INVENTORY.md](docs/CREATOR_AND_TRANSCRIPTION_INVENTORY.md)**. Ese inventario distingue expresamente el código existente de las reglas objetivo.

- El feed de YouTube usa YouTube Data API cuando está disponible, pero hoy conserva yt-dlp como alternativa para el orden reciente.
- TikTok combina oEmbed/metadatos nativos para identificar al creador, pero el feed todavía usa yt-dlp.
- Otras plataformas dependen actualmente de yt-dlp y de sus adaptaciones específicas.
- La búsqueda genérica de subtítulos todavía usa yt-dlp; TikTok nativo es un segundo intento.
- Los motores ASR son Groq, Speechmatics y Whisper local.
- **Audio de análisis y transcripción:** yt-dlp y GenDownload pueden entregar pistas/formats de audio como parte de la extracción normal. Esos recursos deben conservarse como opciones descargables de audio. Si la persona inicia una transcripción desde una pista ya obtenida, el flujo puede reutilizar ese mismo recurso; eso no significa que el proveedor de descarga sea el motor ASR ni autoriza una nueva extracción.

Las brechas específicas de cada ruta están descritas en el inventario. No se deben considerar corregidas por el mero hecho de estar documentadas.

## Reconocimiento de voz externo (opt-in)

El flujo intenta primero los subtítulos disponibles de la plataforma y mantiene Whisper local como respaldo. El audio puede proceder de un archivo aportado o de una pista de audio ya disponible en la extracción inicial seleccionada; reutilizar esa pista no implica una nueva extracción. Solo si la persona activa expresamente la casilla de consentimiento se envía el audio al proveedor externo configurado. La clave permanece en una variable privada del servidor y nunca se expone al navegador ni se guarda en el repositorio.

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


## Separación de metadatos por plataforma, audio y transcripción

No existe un proveedor global de perfiles/metadatos. Cada plataforma requiere su propia integración:
- **YouTube:** YouTube Data API mediante `YOUTUBE_API_KEY` para miniatura, duración y demás metadatos que la API exponga. Es independiente de la extracción de formatos.
- **TikTok:** integración específica de TikTok ya implementada para sus metadatos.
- **Otras plataformas:** aunque estén soportadas para análisis y descarga, la obtención adicional de metadatos/perfiles todavía debe añadirse individualmente. Hasta entonces se dejan los campos no disponibles como ausentes/nulos; no se recurre a yt-dlp ni GenDownload para rellenarlos.
- Los feeds de creador también necesitan una integración específica por plataforma. No se debe utilizar yt-dlp `--flat-playlist` ni GenDownload como sustituto genérico.

### Recursos de audio y transcripción

La selección Opción 1/Opción 2 también rige los formatos de audio:
- Si la extracción inicial de **yt-dlp** o **GenDownload** devuelve una pista de audio separada, se conserva en la respuesta original como formato disponible y se ofrece para descarga de audio. No se elimina, oculta ni descarta por estar trabajando con transcripción.
- La descarga de esa pista usa el recurso/enlace de la extracción inicial, sin volver a analizar ni extraer.
- Si se inicia una transcripción desde esa pista, se reutiliza el recurso asociado al `formatId` de la extracción original. No se hace una segunda extracción ni se cambia de proveedor.
- Esto no convierte a yt-dlp ni GenDownload en motores de transcripción: son proveedores de análisis/formatos/descarga. El reconocimiento de voz lo realizan Groq, Speechmatics o Whisper local.
- La búsqueda de subtítulos debe usar integraciones nativas específicas de la plataforma cuando existan. No confundir esa búsqueda con la disponibilidad de una pista de audio separada.

Brechas detectadas en la revisión de esta rama: `getFlatCreatorPage()` todavía usa yt-dlp para feeds de plataformas sin integración propia, y `transcription/subtitles.js` todavía usa yt-dlp para buscar subtítulos. La documentación no declara estas rutas conformes: deben retirarse y probarse. La ruta remota actual de transcripción reutiliza un stream firmado de GenDownload resuelto desde un `formatId` ya existente; no es una nueva extracción. La ruta equivalente para recursos de audio de yt-dlp no queda demostrada en el código actual. No se debe presentar una integración específica de YouTube o TikTok como cobertura de todas las plataformas.
