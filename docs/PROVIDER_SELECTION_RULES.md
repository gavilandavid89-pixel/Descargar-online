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

- Las pistas de audio usan el enlace recibido durante la extracción inicial.
- No se realiza una extracción nueva para descargar audio.
- Los reintentos de transporte solo pueden reanudar la misma URL y el mismo recurso; no pueden llamar al extractor ni cambiar de proveedor.
- Una expiración confirmada se comunica como [EXPIRO]; no se renueva automáticamente. El usuario debe volver a analizar manualmente.

## Aislamiento obligatorio: perfiles y transcripción

La selección Opción 1/Opción 2 pertenece exclusivamente al análisis y descarga normal de medios. **No se debe invocar yt-dlp ni GenDownload como proveedores de extracción de perfiles ni como motores de transcripción.** Tampoco se deben reutilizar sus respuestas de formatos/metadatos para completar esos flujos.

### Perfiles y publicaciones
- El perfil debe obtener identidad, biografía, avatar, estadísticas y publicaciones mediante conectores específicos de perfil o APIs públicas de la plataforma.
- YouTube debe usar YouTube Data API cuando esté configurada.
- TikTok debe usar sus fuentes nativas/de perfil ya integradas (oEmbed y el extractor nativo de metadatos); los datos de autoría no se deben derivar de una extracción de formatos de vídeo.
- Para cualquier otra plataforma, solo se permite un conector específico de perfil que esté implementado, documentado y probado. Si no existe o no está disponible, se devuelve un estado explícito de información parcial/no disponible. No se debe recurrir a yt-dlp ni GenDownload para rellenar el perfil.
- La lectura de publicaciones/feed también forma parte del flujo de perfiles: no se permite ejecutar yt-dlp en modo `--flat-playlist` ni GenDownload para construir el feed.
- No inventar campos ni convertir una respuesta vacía en un perfil/feed válido. Conservar por separado los datos ausentes, nulos y vacíos.

### Transcripción
- La transcripción usa sus propios métodos: subtítulos nativos obtenidos mediante conectores específicos de la plataforma, Groq, Speechmatics y Whisper local, según configuración y consentimiento.
- No usar GenDownload ni yt-dlp como proveedor de transcripción, ni para obtener subtítulos/audio dentro del flujo de transcripción. No se deben mezclar las opciones de descarga con la selección de motor de transcripción.
- La obtención de audio para ASR debe provenir del archivo aportado por la persona o de una fuente de audio/transcripción específica autorizada para ese flujo. No se debe llamar a los proveedores de descarga para resolver o renovar un recurso.
- Si no existe una fuente de subtítulos o audio permitida, informar la limitación; no activar silenciosamente un proveedor de descarga.

### Estado de conformidad observado en la rama
En la revisión de esta rama se detectaron rutas que todavía contradicen esta regla:
- `/api/creator/feed` usa `getFlatCreatorPage()`, que ejecuta yt-dlp en `--flat-playlist` para varias plataformas; también puede usar yt-dlp para descubrir el perfil desde una URL de publicación. YouTube Data API y las fuentes nativas de TikTok sí existen, pero no cubren actualmente todas las plataformas.
- `transcription/subtitles.js` usa yt-dlp para buscar subtítulos antes de continuar con la transcripción; TikTok tiene además un extractor nativo. Groq, Speechmatics y Whisper local son motores ASR independientes.
- No se encontró una llamada a GenDownload desde el flujo de perfiles ni desde los motores ASR en las rutas revisadas.

Estos hallazgos son brechas de implementación, no excepciones a la regla. No se debe declarar conformidad hasta retirar las llamadas no permitidas y verificar el flujo completo con pruebas que fallen si se invoca yt-dlp o GenDownload desde perfiles/transcripción. Las pruebas de descarga normal deben seguir verificando Opción 1 = yt-dlp y Opción 2 = GenDownload, sin cambios.

## Pruebas obligatorias

- Opción 1 debe confirmar que se utilizó yt-dlp; Opción 2 debe confirmar que se utilizó GenDownload.
- Las pruebas recorren el flujo real: /api/info, /api/formats únicamente cuando YouTube devuelve la ficha oficial sin formatos, y después /api/download-best.
- Cada análisis registra exactamente una extracción del proveedor.
- La descarga confirma mediante respuesta qué proveedor entregó el archivo.
- Las pruebas comprueban que GenDownload entrega providerOptions desde /api/info, sin pedir una segunda extracción.
- Las pruebas cubren metadatos presentes, nulos, vacíos y cero sin inventar valores ni reemplazar datos originales.
- Las pruebas de expiración distinguen HTTP 410 confirmado de errores transitorios y comprueban que la opción afectada se marca [EXPIRO] sin renovación automática.
- FFprobe no es requisito para mostrar ni seleccionar calidades. La verificación local posterior a la descarga es una comprobación distinta del análisis.

## Retirada de lógica anterior

Cualquier implementación, prueba, documentación o workflow que active proveedor principal/secundario, fallback entre yt-dlp y GenDownload, extracción adicional para inspeccionar metadatos, renovación automática de URLs o FFprobe como requisito de análisis está obsoleto y debe eliminarse o reescribirse conforme a estas reglas.

## Observabilidad integral de pruebas

Toda ejecución E2E debe aplicar el método documentado en `docs/TEST_OBSERVABILITY.md`: conservar el registro original de observaciones y generar una presentación en limpio como sección adicional. La recopilación no se limita a criterios previamente definidos; los criterios y conclusiones pertenecen a un análisis separado. Los registros específicos solicitados durante una investigación son complementarios y nunca sustituyen la bitácora integral.

La prueba debe declarar las limitaciones de captura y proteger credenciales, cookies, tokens, URLs firmadas y cuerpos binarios. No se puede afirmar que el registro del servidor está completo si no se configuró `DOWNLOADER_SERVER_LOG_PATH` o si hubo rotación/truncado no resuelto.
