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
