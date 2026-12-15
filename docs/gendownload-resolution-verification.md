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
- No se debe descargar anticipadamente un formato de más de 720p solo para averiguar sus dimensiones. La descarga debe ocurrir únicamente después de que el usuario elija el formato.
- Después de la descarga, FFprobe verifica las dimensiones y propiedades del archivo final y las compara con las dimensiones físicas o la categoría que GenDownload haya declarado.
- Si el proveedor solo declara `1080p`, se compara el lado corto del archivo. Si declara W o H como dimensión física, se comprueba ese eje. Si no declara dimensión ni categoría, solo se confirma que el archivo tenga dimensiones válidas.
- Esa verificación posterior **no debe modificar la información que ya se mostró en la interfaz**. Se conserva el comportamiento visual actual.
- No se debe presentar una etiqueta como `1080p` como si fuera una medición de ancho y alto confirmada. Es información declarada/normalizada por el proveedor hasta que el archivo pueda verificarse.

## Oportunidad futura

Cuando la infraestructura disponga de más recursos, se podrá evaluar una estrategia opcional para obtener metadatos reales de formatos de alta resolución antes de que el usuario los seleccione. Esa estrategia deberá medir el coste de red, CPU, memoria y concurrencia, y no debe implementarse como una descarga anticipada por defecto.

## Alcance y cautelas

Este hallazgo se basa en una ejecución E2E real de YouTube con GenDownload. No demuestra que todos los enlaces, formatos o proveedores se comporten igual. La disponibilidad de dimensiones previas depende de los metadatos que entregue cada extractor; FFprobe confirma las propiedades del archivo concreto que se descargó.

Artefacto de evidencia de GitHub Actions: `provider-download-diagnostics`, informe generado el 2026-12-13. En esa ejecución, la descarga de YouTube fue completada por GenDownload y FFprobe verificó 1080 × 1920 px.
