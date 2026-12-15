# GenDownload: resolución disponible antes y después de descargar

## Hallazgo de las pruebas

En la prueba E2E de YouTube ejecutada el 13 de diciembre de 2026, GenDownload devolvió siete formatos. El formato anunciado como `1080p` no incluía el ancho real: el informe registró `providerReportedWidth: 0` y `providerReportedHeight: 1080`. Ese `1080` se obtuvo históricamente al interpretar la etiqueta `1080p` como altura. No era una dimensión física confirmada. La extracción corregida conserva `1080p` como categoría y deja W/H vacíos si el proveedor no informa dimensiones reales.

Después de seleccionar ese formato y descargar el archivo, FFprobe examinó el MP4 recibido y confirmó:

- Dimensiones reales: **1080 × 1920 px**.
- Vídeo: H.264.
- Audio: AAC.
- Duración: aproximadamente 60,22 segundos.
- Tamaño: 24.934.304 bytes.
- Las dimensiones reales tienen un lado corto de 1080 px, coherente con la categoría anunciada `1080p`. La validación actual compara esa categoría con FFprobe; el registro histórico por sí solo no demuestra que la versión anterior del validador realizara esa comparación.

Los logs de la misma ejecución confirman que GenDownload fue el proveedor que obtuvo los formatos y que la descarga final se completó. Por tanto, la prueba demuestra que **en ese caso concreto las dimensiones completas y verificables estuvieron disponibles al inspeccionar el archivo descargado, no durante la extracción de formatos**.

## Comportamiento actual que se debe conservar

- Durante el análisis del enlace, la interfaz muestra la información que ya entrega el extractor. No se debe ocultar ni sustituir esa información por una predicción.
- No se debe descargar anticipadamente el archivo completo de un formato solo para averiguar sus dimensiones. La inspección previa puede consultar metadatos y sondear las URLs de formato con FFprobe en segundo plano; la descarga completa ocurre únicamente después de que el usuario elija el formato.
- Después de la descarga, FFprobe verifica las dimensiones y propiedades del archivo final y las compara con las dimensiones físicas o la categoría que GenDownload haya declarado.
- Si el proveedor solo declara una categoría `Np` y no aporta W/H, esa etiqueta no identifica de forma fiable el eje físico en YouTube: puede reflejar H incluso en un vídeo vertical. No se compara directamente con el lado corto ni se inventa una dimensión. Se conserva el formato exacto seleccionado por su ID y, al descargarlo, FFprobe confirma las dimensiones reales; la calidad normalizada se deriva de W para vertical y H para horizontal. La categoría original queda registrada como no verificada. Si el proveedor declara W o H como dimensión física, se comprueba ese eje y su compatibilidad con la orientación. Si no declara dimensión ni categoría, solo se confirman dimensiones reales válidas.
- Mientras la inspección de formatos está en curso, la interfaz conserva todas las opciones y los datos que informó el proveedor, y muestra el indicador de análisis. Si FFprobe confirma dimensiones reales, se actualiza la etiqueta normalizada según W/H y orientación; la etiqueta original y las dimensiones originales reportadas permanecen como datos secundarios.
- No se debe presentar una etiqueta como `1080p` como si fuera una medición de ancho y alto confirmada. Es una categoría, no una dimensión física.
- Si el proveedor informa solo W o H, la verificación final debe comprobar ese eje y confirmar que corresponde a la orientación real de YouTube. Si el eje informado no es el prioritario para la orientación detectada, la entrega se rechaza en lugar de aceptar una categoría inferior.

## Análisis previo y límites

La inspección de YouTube se ejecuta en segundo plano y puede enriquecer las opciones con dimensiones verificadas antes de la selección, sin descargar el archivo completo ni transcodificarlo. Mantiene un máximo global de **4 sondas FFprobe concurrentes** y un presupuesto total máximo de **120 segundos**; termina antes en cuanto obtiene las respuestas necesarias. Cancela las tareas pendientes cuando el usuario ya eligió una pista y no retrasa la respuesta inicial. Si el análisis no consigue verificar una opción, se conserva la información original y se valida la selección al descargarla.

La descarga final vuelve a pasar por FFprobe. La selección debe conservar el formato elegido y no sustituirlo silenciosamente por una calidad inferior. El respaldo secuencial de yt-dlp solo se permite si puede demostrar la misma dimensión/categoría y el mismo estado de audio.

## Alcance y cautelas

Este hallazgo se basa en una ejecución E2E real de YouTube con GenDownload. No demuestra que todos los enlaces, formatos o proveedores se comporten igual. La disponibilidad de dimensiones previas depende de los metadatos que entregue cada extractor; FFprobe confirma las propiedades del archivo concreto que se descargó.

Artefacto de evidencia de GitHub Actions: `provider-download-diagnostics`, informe generado el 2026-12-13. En esa ejecución, la descarga de YouTube fue completada por GenDownload y FFprobe verificó 1080 × 1920 px.


## Etiquetas GenDownload sin eje verificable en YouTube

Una etiqueta como `1920p` sin dimensiones explícitas no basta para afirmar que un vídeo vertical tenga 1920 px de ancho. Si FFprobe detecta `1080×1920`, MediaGrab normaliza la calidad vertical a `1080p` porque YouTube prioriza W en vertical; el `1920p` original se conserva únicamente como etiqueta del proveedor no verificada. Esta situación no autoriza a cambiar de formato: se entrega el mismo `formatId` seleccionado y se registra el modo `detected-dimensions-provider-tier-unverified`.
