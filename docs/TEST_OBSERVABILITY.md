# Registro integral de pruebas

## Objetivo

Cada ejecución E2E debe conservar lo que realmente ocurrió, aunque ningún criterio de investigación haya anticipado que un dato sería útil. La captura es neutral: no clasifica eventos por importancia, no elimina datos por parecer secundarios y no depende de una lista cerrada de eventos que el equipo haya decidido observar.

## Separación obligatoria

1. **Registro original de observaciones:** eventos capturados y líneas del servidor, conservados como evidencia. No se reescriben a partir de conclusiones.
2. **Presentación en limpio:** sección adicional que organiza cronológicamente las observaciones para facilitar su lectura. No reemplaza ni resume el registro original.
3. **Análisis:** hipótesis, filtros, categorías, criterios y conclusiones. Se mantiene separado y nunca altera los dos registros anteriores.

Agregar un criterio nuevo solo puede ampliar el análisis o la instrumentación futura. No puede cambiar retroactivamente lo que fue observado.

## Artefactos E2E

El script `test/e2e-platform-download.js` genera:

- `/tmp/provider-test-report.json`: informe estructurado, resultados de cada muestra y sección `observationLog` con eventos y líneas del servidor.
- `/tmp/provider-test-report.md`: resumen legible que incluye una sección adicional indicando el alcance de la captura.
- `/tmp/provider-test-events.jsonl`: eventos de la prueba en orden de emisión, uno por línea.
- `/tmp/provider-test-clean.log`: presentación cronológica de los eventos y, después, las líneas completas del log del servidor capturadas durante la ejecución.

Los eventos incluyen secuencia, timestamp, tiempo relativo, operación y datos observados. Se registran las solicitudes y respuestas HTTP del cliente E2E, el comienzo y fin de cada muestra, y se adjunta el tramo nuevo del log del servidor desde el inicio de la ejecución. El informe por muestra sigue conservando los resultados de extracción, selección, descarga y audio.

## Cobertura mínima de datos en limpio

La presentación en limpio debe conservar, además de los eventos cronológicos, el contenido estructurado de cada operación de prueba. No basta con registrar únicamente nombres de claves o fragmentos seleccionados por una hipótesis previa.

- Para cada solicitud: método, ruta, timeout, host de origen cuando corresponda y cuerpo JSON completo después de redactar credenciales, tokens, `formatId` opacos y rutas/consultas firmadas.
- Para cada respuesta JSON: estado HTTP, tipo y longitud de contenido, latencia, todas las claves y todos los valores estructurados recibidos, incluidos `null`, cadenas vacías, cero, booleanos, arrays vacíos y objetos anidados. Las URLs se representan por protocolo y host, ocultando rutas y consultas potencialmente firmadas.
- Para cada formato: índice/orden original, tipo declarado y normalizado, extensión, etiqueta, dimensiones, FPS, bitrate, tamaños exactos y aproximados, códecs, canales, sample rate, presencia de URL, host, aceptación y motivo de rechazo. Un campo ausente no se debe convertir en cero ni confundirse con `null`.
- Para cada transferencia: estado y cabeceras relevantes, redirección/host final, bytes recibidos, tamaño, hash SHA-256, firma inicial del archivo y resultado de la inspección multimedia local cuando esté disponible.
- Para el servidor: todas las líneas producidas durante el proceso de prueba, incluyendo inicio del servidor, extracción, selección, transferencia y errores. Los logs se adjuntan en el registro limpio después de redactar secretos y enlaces firmados.
- Los cuerpos binarios no se vuelcan al log. Se documentan como binarios y se identifican con bytes, hash y validación de medios; el archivo de prueba se conserva como artefacto separado cuando corresponde.

Los artefactos JSON, JSONL y de texto limpio deben estar incluidos en el artefacto descargable del workflow, no limitarse a existir temporalmente en el runner. Un resumen Markdown no sustituye los datos completos.

## Alcance y límites de captura

Para incluir la salida completa del proceso servidor, configurar `DOWNLOADER_SERVER_LOG_PATH` con la ruta del archivo de log que el proceso servidor está escribiendo. La captura lee el tramo añadido desde el comienzo de la prueba y conserva sus líneas en orden. Si la variable no está configurada, el informe declara explícitamente esa limitación; no presenta el registro como completo respecto del servidor.

La instrumentación E2E registra los metadatos de las operaciones HTTP y las claves de los cuerpos JSON, no copia indiscriminadamente cuerpos de respuesta que puedan contener enlaces firmados. Los logs del servidor pasan por la redacción de secretos y URLs. Esto protege credenciales, cookies, tokens y enlaces temporales. La redacción se documenta como una limitación deliberada de privacidad, no como un descarte por irrelevancia.

La captura del archivo de log presupone que el proceso servidor escribe en un archivo estable durante la prueba. Si el archivo se rota o trunca, la bitácora declara la limitación. Para cubrir varios procesos o contenedores, el runner debe consolidar sus salidas en un archivo de ejecución compartido o adjuntar cada flujo de salida sin perder su origen.

## Uso en las investigaciones

- Entregar primero el registro integral y su presentación en limpio.
- Solicitar fragmentos concretos solo como complemento, nunca como sustituto.
- Comparar las etapas usando el identificador de diagnóstico de cada extracción cuando esté disponible.
- No inferir que una etapa no ocurrió solo porque no existe un evento instrumentado para ella: revisar las líneas originales y declarar las zonas no instrumentadas.
- No convertir una prueba fallida en exitosa mediante filtros de logs o cambios de expectativas.
- Mantener separados los fallos del sistema bajo prueba, los fallos del entorno de prueba y los límites de observabilidad.

## Clasificación independiente por proveedor

Los informes de soporte deben mostrar el estado global de la plataforma y, por separado, el estado de yt-dlp y GenDownload. Un resultado global `SUPPORTED` puede deberse a que solo uno de los proveedores funciona; nunca debe presentarse como prueba de que ambos funcionan.

- `supported`: al menos una muestra distinta tuvo extracción utilizable (o descarga verificada, según la prueba).
- `unsupported`: al menos dos enlaces distintos fueron rechazados explícitamente como incompatibles por ese proveedor.
- `inconclusive`: timeouts, 403/429, 5xx, restricciones de acceso, formatos ausentes o errores ambiguos.
- El estado global solo es `unsupported` cuando ambos proveedores rechazan explícitamente todos los enlaces distintos requeridos.

Los resúmenes de auditoría imprimen ahora `yt-dlp=...` y `GenDownload=...` junto al estado global. En GenDownload, un HTTP 200 solo cuenta como compatible si al menos un formato tiene tipo multimedia reconocible y una URL aceptada por la misma política de hosts que usa la aplicación; los formatos recibidos pero no utilizables se informan como inconclusos y se detallan por causa.

## Seguridad

No registrar URLs completas, parámetros firmados, credenciales, cookies, cabeceras de autorización ni cuerpos binarios. Conservar host, método, estado, duración, identificadores no secretos, estructura y metadatos suficientes para reconstruir el flujo. Cualquier dato redactado debe identificarse como redactado, sin sustituirlo por un valor inventado.
