# Auditoría de descargas de plataformas distintas de YouTube

## Alcance

Esta rama corrige la clasificación de errores y prepara una auditoría repetible de las plataformas compatibles, excluyendo deliberadamente YouTube. No modifica la regla de proveedor exclusiva de YouTube ni su código de descarga.

La auditoría separa tres cosas que antes podían confundirse:

1. **Fallo de nuestra integración:** bug, normalización, respuesta mal interpretada o configuración local. Se corrige.
2. **Fallo transitorio:** timeout, red, 5xx o límite temporal. Se registra y se vuelve a probar; no justifica retirar una plataforma.
3. **Restricción o rechazo de la plataforma/proveedor:** 403/429, captcha, inicio de sesión, privacidad, audiencia, edad, región o bloqueo explícito de automatización. No se intenta saltar esa restricción llamando a otro proveedor.

## Corrección aplicada en esta rama

- 'server.js' ya importa 'readProviderErrorSummary' desde 'gendownload-error-response.js'. Antes se llamaba a esa función sin importarla; la validación estática detectó el identificador indefinido.
- El clasificador reconoce también mensajes como 'Douyin is currently blocking automated downloads', además de 403, 429, captcha, anti-bot y acceso denegado.
- Se centralizó 'shouldSkipProviderFallback': los fallos clasificados como restringidos/privados y los límites 429 detienen el fallback. Los errores de red, timeout y extractor no compatible todavía pueden usar el fallback configurado.
- El arnés E2E ya no consulta GenDownload después de un bloqueo explícito de yt-dlp. El reporte conserva el motivo y marca el caso como restricción, no como incompatibilidad permanente.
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
