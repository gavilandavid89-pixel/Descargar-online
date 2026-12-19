# Auditoría de descargas de plataformas distintas de YouTube

## Alcance

Esta rama corrige la clasificación de errores y prepara una auditoría repetible de las plataformas compatibles, excluyendo deliberadamente YouTube. No modifica la regla de proveedor exclusiva de YouTube ni su código de descarga.

La auditoría separa tres cosas que antes podían confundirse:

1. **Fallo de nuestra integración:** bug, normalización, respuesta mal interpretada o configuración local. Se corrige.
2. **Fallo transitorio:** timeout, red, 5xx o límite temporal. Se registra y se vuelve a probar; no justifica retirar una plataforma.
3. **Restricción real de acceso al contenido:** autenticación obligatoria, privacidad, audiencia, edad, región, protección legal/DRM o verificación anti-bot explícita. No se intenta saltar esa restricción llamando a otro proveedor. Un fallo técnico o una incompatibilidad del extractor no se confunden con una restricción del contenido.

## Corrección aplicada en esta rama

- 'server.js' ya importa 'readProviderErrorSummary' desde 'gendownload-error-response.js'. Antes se llamaba a esa función sin importarla; la validación estática detectó el identificador indefinido.
- Cada intento de extracción tiene un presupuesto independiente de **120 segundos**: yt-dlp dispone de hasta 120 s y GenDownload de hasta 120 s. Si un proveedor termina antes (éxito, error o rechazo), no se consume el resto de su presupuesto y el flujo pasa inmediatamente a la siguiente decisión.
- Se centralizó 'shouldSkipProviderFallback': los fallos que prueban que el contenido requiere acceso, es privado, está restringido por edad/región/audiencia o está protegido no activan otro proveedor. Errores de extractor, falta de soporte, fallos internos, red y timeout sí pueden pasar al proveedor configurado.
- Se eliminó la exclusión fija de Tube8: ambos proveedores se miden por separado y no se asume que compartan capacidades. La lista pública de soporte de un proveedor no sustituye una prueba de ejecución.
- YouTube conserva GenDownload como proveedor exclusivo según la capacidad conocida/documentada para este proyecto.
- El workflow de descarga amplía la matriz a las 14 muestras que realmente existen en 'test/platform-download-audit.js', con pruebas aisladas y clips de hasta 5 segundos.
- La URL de prueba de Pornhub se corrigió: tenía el parámetro 'viewkey' duplicado y mal formado.

## Evidencia existente (18 de diciembre de 2026)

| Flujo / muestra | Resultado observado | Lectura correcta |
|---|---|---|
| TikTok | Descarga y MP3 verificados en el E2E de la aplicación | Funciona en la muestra probada. |
| Instagram | Descarga y MP3 verificados en el E2E de la aplicación | Funciona en la muestra probada. |
| Facebook | Descarga y MP3 verificados en el E2E de la aplicación | Funciona en la muestra probada. |
| RedTube | Descargó en una ejecución anterior, pero no obtuvo descarga verificada en la muestra de la ejecución actual | Resultado inconsistente; repetir con otra URL pública antes de decidir. |
| XNXX | Descarga verificada por yt-dlp | Conservar. |
| XHamster | Sin descarga verificada en la muestra | No alcanza para retirar el sitio. |
| XVideos | Descarga verificada por yt-dlp en la nueva matriz | Conservar; el extractor de vídeo y el listado de creador tienen pruebas separadas. |
| YouPorn | Sin descarga verificada en la muestra | La URL puede no estar disponible; hace falta otra muestra pública válida. |
| Tube8 | Sin descarga verificada en la muestra | Una muestra sin formatos no demuestra incompatibilidad total. |
| SpankBang | La muestra recibió un bloqueo de acceso | No intentar fallback para sortearlo; no es prueba de que todo el sitio sea imposible. |
| RedGifs | Descarga verificada por yt-dlp en la nueva matriz; ambos proveedores devolvieron metadatos utilizables | Conservar. |
| TNAFlix | yt-dlp devolvió metadatos utilizables | Falta verificar una descarga real en la matriz E2E. |
| Pornhub | Descarga verificada por yt-dlp tras corregir el 'viewkey' duplicado de la muestra | Conservar. |
| Eporner | Resultado de descarga pendiente en la matriz ampliada | Probar con una muestra pública actual; no retirar por un único fallo. |

Referencias de ejecución:
- E2E de la aplicación: Actions '50392789371'. TikTok, Instagram y Facebook completaron descarga de vídeo y audio. YouTube también pasó, pero queda fuera de esta ronda.
- Descargas aisladas de sitios adicionales: Actions '50392789636'. RedTube y XNXX descargaron; XHamster, XVideos, YouPorn, Tube8 y SpankBang no obtuvieron descarga verificada.
- Auditoría de metadatos: Actions '50392789179'. En aquella ejecución GenDownload devolvió HTTP 200 para RedGifs y XNXX y HTTP 422 para los otros casos. Un 422 genérico 'Could not fetch this link' es rechazo de esa muestra, no demostración de incompatibilidad permanente.

**Desajuste de cobertura detectado:** el documento histórico de metadatos describe 15 casos (incluidos Douyin, Reddit y Vimeo genérico), pero la versión actual de 'test/platform-metadata-audit.js' contenía 12. Ahora ambos arneses quedan alineados en 14 sitios, incorporan muestras públicas de Douyin y Reddit y detienen el segundo proveedor cuando el primero informa una restricción explícita. No se debe presentar ese informe histórico como si la lista actual siguiera siendo de 15; la cobertura pendiente queda explícita para la siguiente pasada.

## Regla para retirar una plataforma

No se elimina una web por un solo enlace fallido ni por una respuesta HTTP 422 aislada. Antes de retirar:

1. Probar al menos tres publicaciones públicas, distintas y actuales del mismo sitio.
2. Separar fallo del extractor, fallo de nuestro backend, rechazo del proveedor, timeout y restricción explícita.
3. Repetir los casos no concluyentes en otra ejecución.
4. Confirmar que los fallos son consistentes y que no existe una vía pública/autorizada soportada.
5. No probar alternativas para evadir un bloqueo de acceso, autenticación, edad, audiencia, región o anti-bot.

La decisión final se registra como **conservar**, **corregir integración**, **reintentar por fallo transitorio** o **retirar por incompatibilidad confirmada**. Una muestra única siempre tendrá 'removalCandidate: false'.

## Próxima secuencia

1. Ejecutar la nueva matriz de 14 muestras y revisar cada artefacto individual.
2. Incorporar enlaces de prueba públicos actuales para X, Douyin y Reddit en el E2E de la aplicación; hoy son opt-in y no se ejecutaron en el run citado.
3. Ejecutar y revisar la auditoría de metadatos actualizada (14 casos frente a los 15 históricos).
4. Corregir errores de integración que aparezcan en los logs.
5. Solo después decidir qué plataformas deben desaparecer de la interfaz y de la política de proveedores.

La auditoría no modifica audio, transcripción, perfiles de creadores ni la política de YouTube.


## Hallazgos de revisión de código (19 de diciembre de 2026)

La lectura de los artefactos completos encontró errores del propio diagnóstico que podían generar conclusiones falsas:

1. **Reddit — clasificador incompleto:** el mensaje real “Account authentication is required” no coincidía con la expresión anterior porque esta no contemplaba “is”. El E2E llamaba a GenDownload después de un requisito de autenticación explícito y esperaba 60 segundos. Se añadió la variante exacta y un test; ahora se clasifica como LOGIN_REQUIRED y detiene el fallback.
2. **Douyin — falso LOGIN_REQUIRED:** “Fresh cookies (not necessarily logged in) are needed” no prueba que sea necesario iniciar sesión. Se creó EXTRACTOR_CHALLENGE con disponibilidad desconocida; el fallback configurado puede evaluarse, pero el mensaje al usuario no afirma que el contenido sea privado.
3. **Evidencia mezclada:** un bloqueo del proveedor primario seguido de un timeout de GenDownload no significa que ambos proveedores rechacen la plataforma. Se separó primary_access_block_gen_probe_inconclusive de both_provider_paths_explicitly_blocked.
4. **Disponibilidad ambigua:** “unavailable”, “deleted” y “removed” ya no se etiquetan automáticamente como contenido privado/restringido. Un contenido inexistente o no disponible no equivale a una restricción de acceso.
5. **HTTP incompleto:** se añadieron estados 401 y 451 al tratamiento de respuestas de acceso/autorización; 404 y 422 siguen siendo fallos de otra naturaleza y no se convierten en bloqueo explícito automáticamente.
6. **Arnés distinto de producción:** el primer arnés no instalaba Deno ni pasaba --js-runtimes deno; además usaba cero reintentos del extractor y 30 segundos de socket timeout. Se alinearon las auditorías E2E, metadata y probes independientes con Deno, dos reintentos y 15 segundos. Se registran las versiones de yt-dlp, FFmpeg, FFprobe y Deno.
7. **Mensaje visible:** el mensaje EXTRACTOR_CHALLENGE contiene texto claro y no activa el filtro del frontend que oculta mensajes con términos internos de extractor.

Los dos fallos de la suite detectados en la primera ejecución posterior a estas correcciones también se investigaron en los logs completos: ambos eran expectativas de test desactualizadas (mensaje de login modificado y filtro de UI que rechazaba la palabra “extractor”). Se corrigió el texto público para que no exponga detalles internos y se actualizó la expectativa. La nueva ejecución de CI debe confirmar que no queden fallos.

## Lectura correcta de los artefactos previos

- Reddit: el resultado de 60 s de GenDownload fue provocado por nuestro clasificador defectuoso; no es evidencia válida contra GenDownload.
- Douyin: el texto “Fresh cookies” no puede contarse como prueba de que el usuario deba iniciar sesión. El antecedente upstream de firma explica por qué el mensaje puede ser ambiguo.
- SpankBang: yt-dlp sí recibió un 403; GenDownload no recibió respuesta. No son dos rechazos.
- XHamster: el KeyError videoModel de una muestra y un HTTP 422 de GenDownload no prueban incompatibilidad global. Hay antecedentes upstream de fallos intermitentes para ciertas URLs.
- YouPorn: la extracción GenDownload devolvió formatos; el 404 posterior pertenece al stream y debe analizarse como fase independiente.
- Tube8 y Eporner: los antecedentes externos incluyen contexto regional y/o errores en etapas distintas. No se trasladan automáticamente a nuestras muestras.

Los resultados del primer arnés sin Deno quedan como históricos y no se usan como veredicto de compatibilidad para sitios que puedan depender de JavaScript. La matriz actualizada debe completarse y revisarse antes de cambiar el estado de cualquier plataforma.


## Matriz declarada de GenDownload y política ejecutable

La página oficial [GenDownload Supported sites](https://gendownload.com/supported-sites) lista 1.607+ sitios. Entre los que probamos aparecen Douyin, Reddit, SpankBang, XHamster, YouPorn, Eporner y TNAFlix. Tube8 figura expresamente como CURRENTLY BROKEN (19-12-2026).

Antes de esta revisión, platform-provider-policy.js existía pero server.js no lo consultaba: la ruta de fallback llamaba a GenDownload para cualquier plataforma no-YouTube. Se corrigió para que el backend respete la política declarada y se añadió detección específica de Tube8 (.com y .fr).

- Tube8: yt-dlp continúa como proveedor primario y GenDownload queda habilitado como respaldo; la compatibilidad se determina con pruebas separadas, no con una exclusión estática.
- YouTube: GenDownload sigue siendo exclusivo.
- Resto de plataformas configuradas: yt-dlp primario y GenDownload solo como fallback permitido, siempre que la clasificación no indique una restricción explícita.
- Los dominios válidos no mapeados por detectPlatform se agrupan como generic, que tiene una política explícita yt-dlp → GenDownload. Solo claves de plataforma inválidas/no reconocidas por la política usan DEFAULT_POLICY sin fallback.

Se añadió una suite para comprobar la política de Tube8, la exclusividad de YouTube y el uso real de las reglas desde server.js. Esta excepción se revisará cuando GenDownload retire la marca CURRENTLY BROKEN y una prueba de descarga real confirme la recuperación.


## Seguridad de los artefactos de diagnóstico

La revisión completa detectó que los reportes conservaban campos sensibles si el proveedor los nombraba en camelCase (por ejemplo videoUrl, accessToken o requestHeaders). Se centralizó la sanitización para reconocer tanto snake_case como camelCase, incluyendo listas de URLs, encabezados, tokens, firmas, claves y licencias. En los reportes de metadata las URLs se reducen a protocolo y host; en el reporte E2E se conserva host/ruta y se elimina la query firmada.

También se limitaron las lecturas de cuerpos HTTP a 16 MiB mientras se reciben los chunks, no después de cargar el cuerpo completo en memoria. Se aplica a la auditoría E2E, metadata y diagnóstico de conectividad. Los tests verifican tanto el límite de bytes como la redacción de campos anidados.


## Cobertura real del arnés actualizado

La matriz de descarga ya no usa una URL por plataforma para los casos problemáticos: registra **22 URLs de prueba para 14 plataformas**, con varias muestras para Douyin, Reddit, XHamster, YouPorn, Tube8, SpankBang y Eporner. El artefacto incluye el total de muestras, el número de plataformas únicas y el recuento por plataforma para que no se confundan 22 pruebas con 22 plataformas. Cada descarga se limita a un clip corto y solo cuenta como éxito si FFprobe confirma una pista de video.


## Presupuesto y decisión entre proveedores (18 de diciembre de 2026)

- yt-dlp: máximo 120.000 ms por extracción.
- GenDownload: máximo 120.000 ms por extracción, también cuando actúa como respaldo.
- Los plazos son independientes y secuenciales; el máximo teórico de una cadena con dos proveedores es 240 s, pero una respuesta temprana termina el intento inmediatamente.
- No se infiere que un proveedor falle igual que el otro. Tube8 ya no tiene una exclusión codificada y se prueba por ambas rutas.
- Una respuesta técnica negativa (extractor no compatible, respuesta inválida, error interno, ausencia de formatos, fallo de red o timeout) permite evaluar el respaldo configurado.
- Una señal explícita de que el contenido es privado, requiere autenticación, está restringido por edad/audiencia/región, protegido por DRM o bloqueado por verificación anti-bot detiene la cadena para no usar otro proveedor como vía de elusión.
- Los errores y tiempos de cada proveedor se registran de forma independiente; el fallo de uno nunca se etiqueta como fallo del otro.
