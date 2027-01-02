# Reglas obligatorias de selección de proveedores

Estas reglas describen el sistema vigente de Descargar-online. Son requisitos de implementación, no recomendaciones ni compatibilidad opcional.

## Selección manual e independiente

- Opción 1 corresponde exclusivamente a yt-dlp.
- Opción 2 corresponde exclusivamente a GenDownload.
- La opción elegida determina el proveedor del análisis, los formatos y la descarga posterior.
- Ambas opciones deben estar disponibles en la interfaz principal y en el analizador de publicaciones del perfil de creador.
- Si una opción falla, se informa el fallo. El usuario puede cambiar manualmente a la otra opción.
- No existe proveedor principal/secundario ni fallback automático entre yt-dlp y GenDownload. Ninguna regla de prioridad por plataforma puede cambiar la equivalencia fija de las opciones.

## Una extracción por análisis

- Cada análisis llama una sola vez al proveedor seleccionado.
- Los formatos, enlaces y metadatos de esa primera respuesta son la fuente de verdad de la sesión.
- No se vuelve a llamar al proveedor para comparar, inspeccionar, completar, reconstruir o verificar los formatos.
- Opción 1 conserva el JSON completo de la primera extracción y descarga con yt-dlp mediante `--load-info-json`; no vuelve a pasar la URL de la publicación al extractor cuando el usuario pulsa una calidad. El formato elegido debe existir en ese JSON original.
- Opción 2 conserva el enlace de GenDownload de la primera respuesta y lo transfiere directamente. Si el enlace está vencido o el cuerpo no es un archivo multimedia válido, se informa el fallo sin renovar el enlace ni sustituir el formato.
- No se fusionan respuestas de yt-dlp y GenDownload ni se sustituye un formato por otro de igual resolución.
- La ficha oficial de YouTube puede cargarse aparte como metadatos de presentación; la extracción de formatos del proveedor sigue siendo una sola llamada.
- La respuesta de análisis debe entregar los formatos originales de GenDownload en providerOptions, también cuando el flujo normal usa /api/info. No se debe obligar a la interfaz a hacer una segunda extracción para obtener esa lista.
- FFprobe no forma parte del análisis ni de la selección de formatos. La validación local posterior a una descarga puede comprobar el archivo recibido, pero nunca modificar la lista original ni descartar formatos durante el análisis.

## Descarga y enlaces firmados

- La descarga usa el enlace de la extracción inicial que corresponde al formato elegido.
- Pulsar una calidad no inicia otra extracción ni solicita un enlace nuevo.
- No se renuevan URLs automáticamente: ni ante timeout, ni error de red, ni transferencia interrumpida, ni expiración confirmada.
- Cuando GenDownload declara una expiración (por metadatos o HTTP 410), se informa al usuario y se marca únicamente la calidad afectada como [EXPIRO].
- Una calidad marcada [EXPIRO] queda deshabilitada. El usuario debe iniciar manualmente un análisis nuevo para obtener enlaces nuevos.
- HTTP 403, 404, timeout o error genérico no se etiquetan automáticamente como expiración si el proveedor no lo ha confirmado.
- La expiración del permiso interno de selección no debe confundirse con la expiración de la URL firmada del proveedor.

## Audio

- Las pistas de audio que entregue el proveedor seleccionado forman parte de los formatos originales y deben conservarse como opciones descargables de audio.
- La descarga de audio usa el enlace recibido durante la extracción inicial; no se realiza una extracción nueva para obtenerlo.
- Si se inicia una transcripción desde una pista de audio del análisis, se reutiliza exactamente el recurso identificado por su `formatId`, sin nueva extracción ni cambio de proveedor. El recurso de audio es la entrada multimedia; Groq, Speechmatics o Whisper local son quienes realizan el reconocimiento ASR.
- Los reintentos de transporte solo pueden reanudar la misma URL y el mismo recurso; no pueden llamar al extractor ni cambiar de proveedor.
- Una expiración confirmada se comunica como [EXPIRO]; no se renueva automáticamente. El usuario debe volver a analizar manualmente.

> Inventario factual del código existente: [docs/CREATOR_AND_TRANSCRIPTION_INVENTORY.md](CREATOR_AND_TRANSCRIPTION_INVENTORY.md). Las reglas de este archivo son el comportamiento objetivo; el inventario identifica las rutas actuales que todavía no las cumplen.

## Aislamiento de metadatos por plataforma y transcripción

La selección Opción 1/Opción 2 pertenece exclusivamente al análisis y descarga de medios. **yt-dlp y GenDownload no deben utilizarse como sustitutos de las integraciones específicas de metadatos de cada plataforma ni como proveedores de transcripción.** No existe un proveedor global de perfiles/metadatos: cada plataforma tiene su propia integración y cobertura.

### Metadatos y perfiles: integración independiente por plataforma
- **YouTube:** utiliza YouTube Data API con `YOUTUBE_API_KEY` para los metadatos que esa API proporciona (por ejemplo, miniatura, duración y otros campos disponibles). Esta consulta es independiente de la extracción de formatos y de la descarga.
- **TikTok:** utiliza su integración específica ya existente para consultar los metadatos que expone esa plataforma. No se debe sustituir por una llamada a yt-dlp o GenDownload.
- **Otras plataformas compatibles con análisis/descarga:** que una plataforma funcione con los proveedores de medios no significa que ya tenga integrada la obtención adicional de metadatos o perfiles. Esa cobertura todavía debe implementarse plataforma por plataforma. Mientras no exista, los campos no disponibles deben permanecer ausentes/nulos y la interfaz debe reflejar esa limitación; no se debe invocar yt-dlp ni GenDownload para simular una integración de metadatos.
- No se debe presentar esta arquitectura como un sistema global de perfiles ni asumir que una integración disponible para una plataforma cubre las demás.
- Las publicaciones/feed de creador, cuando estén soportadas, también requieren una integración específica de la plataforma. No se permite utilizar yt-dlp en modo `--flat-playlist` ni GenDownload como sustituto genérico para plataformas sin integración propia.
- Conservar la diferencia entre campos ausentes, nulos, vacíos y valores cero. No inventar ni completar datos no entregados por la fuente específica.

### Transcripción: flujo independiente
- La transcripción utiliza fuentes nativas de subtítulos por plataforma cuando exista una integración específica, y motores ASR independientes como Groq, Speechmatics o Whisper local según configuración y consentimiento.
- yt-dlp y GenDownload **no son motores ASR**. Su función como proveedores de análisis/descarga no debe confundirse con el reconocimiento de voz.
- Si el análisis inicial del proveedor elegido ya entregó una pista de audio separada, esa pista se conserva como formato descargable. Cuando se solicita transcribir desde ella, el sistema puede reutilizar el recurso original identificado por `formatId`; no debe repetir el análisis, volver a extraer audio ni cambiar de proveedor.
- La reutilización de una pista ya obtenida no es una extracción nueva ni un fallback entre proveedores. El motor ASR recibe el audio y produce el texto.
- Si no existe una pista de audio reutilizable ni un archivo aportado, informar la limitación; no activar silenciosamente una nueva extracción.

### Estado de conformidad observado en la rama
La revisión encontró estas brechas respecto de la separación anterior:
- La ruta de feed/perfiles todavía utiliza `getFlatCreatorPage()`, que ejecuta yt-dlp en `--flat-playlist` para plataformas sin una integración específica completa. Esta implementación no debe confundirse con una integración global: hay que sustituirla por integraciones individuales cuando se incorporen, y mientras tanto devolver información parcial/no disponible.
- `transcription/subtitles.js` todavía llama a yt-dlp para buscar subtítulos. Debe migrarse a fuentes nativas específicas de plataforma que estén implementadas, o declarar que no hay subtítulos disponibles y continuar únicamente con los motores/fuentes de transcripción permitidos.
- La ruta actual `/jobs/from-source` resuelve `formatId` y admite un stream firmado de GenDownload ya asociado a la pista de audio del análisis. Esto es reutilización de un recurso de audio, no una llamada de GenDownload para realizar ASR. La ruta remota actual valida exclusivamente URLs de GenDownload; la compatibilidad equivalente con recursos de audio yt-dlp no queda demostrada aquí.

Estos hallazgos son brechas de implementación, no excepciones a la regla. No se debe declarar conformidad hasta retirar las llamadas no permitidas y verificar con pruebas que fallen si se invoca yt-dlp o GenDownload desde metadatos/perfiles/transcripción. Las pruebas de descarga normal deben seguir verificando Opción 1 = yt-dlp y Opción 2 = GenDownload, sin cambios.

## Conservación de formatos originales de GenDownload (Opción 2)

- Cada entrada de vídeo o audio de la primera respuesta con un enlace HTTPS permitido se conserva como recurso independiente.
- No se deduplican entradas por igualdad de etiqueta, resolución, códec, tamaño u otros metadatos: dos índices originales pueden representar enlaces distintos aunque sus datos visibles coincidan.
- La falta de resolución, tamaño, bitrate, FPS, códec, etiqueta o información de audio no invalida por sí sola un enlace original. Se muestra como dato no disponible y no se inventa una calidad.
- Opción 2 presenta las entradas originales del proveedor en su orden original; no las convierte artificialmente en categorías de Opción 1.
- Cuando el formato de vídeo seleccionado de GenDownload declara explícitamente `hasAudio=false` y la misma extracción inicial incluye una pista de audio independiente, la descarga debe transferir ambas pistas y multiplexarlas sin recodificar (`-c copy`). Esto no es fallback ni una segunda extracción: ambas URLs proceden de la misma respuesta original de GenDownload.
- Si el formato ya contiene audio, se entrega el archivo original sin añadir otra pista. Si GenDownload no confirma que el vídeo carece de audio, no se debe asumir que necesita combinación. Si no existe una pista de audio separada utilizable, se informa del problema en vez de entregar silenciosamente un vídeo mudo.
- Cada descarte por tipo no reconocible, URL ausente o política de host/HTTPS queda registrado con índice, host, campos y motivo, sin URL ni parámetros firmados.
- La lista de hosts permitidos no se amplía de forma genérica. Un CDN nuevo se incorpora solo después de identificar el host real en una respuesta de GenDownload y verificar que es un dominio multimedia legítimo.
- Los tamaños aproximados se conservan y se presentan como aproximados; nunca se mezclan con tamaños exactos.

## Etiquetas y selección de calidad

Las etiquetas visibles y las categorías internas cumplen funciones distintas. La categoría agrupa una opción en la interfaz; la etiqueta describe la resolución observada o declarada. No deben tratarse como equivalentes ni inferirse una de otra cuando falten datos.

| Categoría interna | Etiqueta de interfaz | Rango de dimensión corta |
|---|---|---:|
| `standard` | Estándar | 144–699 px |
| `hd` | HD | 700–1439 px |
| `twoK` | Ultra | 1440–4320 px |
| `unverified` | Calidad no verificada | Resolución no verificable, pero con evidencia de vídeo y metadatos parciales |
| `null` | NULL | Recurso de vídeo identificado sin metadatos de calidad |

- La dimensión corta es `min(width, height)` cuando existen ambas dimensiones; funciona igual para vídeo vertical y horizontal.
- Si solo existe altura, se usa la altura informada. Si solo existe anchura, la categoría se infiere de forma conservadora y la etiqueta no debe presentarse como una altura real.
- Las etiquetas descriptivas pueden ser SD, HD, Full HD, 2K o 4K. Full HD pertenece a la categoría interna HD; 4K pertenece a Ultra. Esto evita crear botones/categorías adicionales por cada resolución comercial.
- Las etiquetas numéricas (`144p`, `540p`, `720p`, `960p`, `1080p`, `1440p`, `2160p`) y las dimensiones textuales (`1280x720`) se interpretan por su dimensión corta y deben producir la misma categoría/etiqueta que las dimensiones numéricas equivalentes.
- La resolución determina primero la categoría. Los criterios por plataforma solo desempatan formatos de la misma resolución; nunca pueden hacer que un formato inferior gane a uno de mayor resolución.
- Dentro de una categoría se publica un único ganador: el de mayor resolución verificada de ese rango. Si un candidato de mayor calidad todavía no se puede clasificar de forma segura, se retiene la categoría en lugar de mostrar un ganador posiblemente inferior.
- Opción 1 usa los criterios de desempate configurados por plataforma. Actualmente: orden original del proveedor para TikTok, YouTube, Facebook, X, XHamster, Pornhub, XVideos, RedGifs y adult_extra; bitrate de vídeo para Instagram; bitrate para Douyin, Reddit y generic. Estos criterios solo actúan cuando la resolución empata y deben validarse con muestras reales antes de cambiarse.
- Un formato con etiqueta vacía, resolución nula o bitrate cero no debe convertirse automáticamente en NULL si otro campo aporta información parcial. Se conserva la distinción entre ausente, `null`, cadena vacía y cero.

## Pruebas obligatorias

- Opción 1 debe confirmar que se utilizó yt-dlp; Opción 2 debe confirmar que se utilizó GenDownload.
- Las pruebas recorren el flujo real: /api/info, /api/formats únicamente cuando YouTube devuelve la ficha oficial sin formatos, y después /api/download-best.
- Cada análisis registra exactamente una extracción del proveedor.
- La descarga confirma mediante respuesta qué proveedor entregó el archivo.
- Las pruebas comprueban que GenDownload entrega providerOptions desde /api/info, sin pedir una segunda extracción.
- Las pruebas cubren metadatos presentes, nulos, vacíos y cero sin inventar valores ni reemplazar datos originales.
- Las pruebas de expiración distinguen HTTP 410 confirmado de errores transitorios y comprueban que la opción afectada se marca [EXPIRO] sin renovación automática.
- FFprobe no es requisito para mostrar ni seleccionar calidades. La verificación local posterior a la descarga es una comprobación distinta del análisis.
- La combinación GenDownload de pistas separadas tiene una prueba de integración local con archivos sintéticos: ejecuta el mismo constructor de argumentos FFmpeg que usa producción, verifica `-c copy` y confirma con FFprobe local que el resultado contiene vídeo y audio, conserva resolución, códecs y duración. No consulta proveedores ni realiza una segunda extracción.

## Retirada de lógica anterior

Cualquier implementación, prueba, documentación o workflow que active proveedor principal/secundario, fallback entre yt-dlp y GenDownload, extracción adicional para inspeccionar metadatos, renovación automática de URLs o FFprobe como requisito de análisis está obsoleto y debe eliminarse o reescribirse conforme a estas reglas.

## Observabilidad integral de pruebas

Toda ejecución E2E debe aplicar el método documentado en `docs/TEST_OBSERVABILITY.md`: conservar el registro original de observaciones y generar una presentación en limpio como sección adicional. La recopilación no se limita a criterios previamente definidos; los criterios y conclusiones pertenecen a un análisis separado. Los registros específicos solicitados durante una investigación son complementarios y nunca sustituyen la bitácora integral.

La prueba debe declarar las limitaciones de captura y proteger credenciales, cookies, tokens, URLs firmadas y cuerpos binarios. No se puede afirmar que el registro del servidor está completo si no se configuró `DOWNLOADER_SERVER_LOG_PATH` o si hubo rotación/truncado no resuelto.
