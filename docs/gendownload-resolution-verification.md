# GenDownload: resolución disponible antes y después de descargar

## Hallazgo de las pruebas

En la prueba E2E de YouTube ejecutada el 13 de diciembre de 2026, GenDownload devolvió siete formatos. El formato anunciado como `1080p` no incluía el ancho real: el informe registró `providerReportedWidth: 0` y `providerReportedHeight: 1080`. Ese alto corresponde a la etiqueta de calidad normalizada; no demuestra que el proveedor haya informado las dimensiones completas del vídeo.

Después de seleccionar ese formato y descargar el archivo, FFprobe examinó el MP4 recibido y confirmó:

- Dimensiones reales: **1080 × 1920 px**.
- Vídeo: H.264.
- Audio: AAC.
- Duración: aproximadamente 60,22 segundos.
- Tamaño: 24.934.304 bytes.
- La comprobación de calidad confirmó que el archivo entregado coincidía con la calidad solicitada.

Los logs de la misma ejecución confirman que GenDownload fue el proveedor que obtuvo los formatos y que la descarga final se completó. Por tanto, la prueba demuestra que **en ese caso concreto las dimensiones completas y verificables estuvieron disponibles al inspeccionar el archivo descargado, no durante la extracción de formatos**.

## Comportamiento actual que se debe conservar

- Durante el análisis del enlace, la interfaz muestra la información que ya entrega el extractor. No se debe ocultar ni sustituir esa información por una predicción.
- No se debe descargar anticipadamente un formato de más de 720p solo para averiguar sus dimensiones. La descarga debe ocurrir únicamente después de que el usuario elija el formato.
- Después de la descarga, FFprobe puede verificar internamente las dimensiones y propiedades del archivo final.
- Esa verificación posterior **no debe modificar la información que ya se mostró en la interfaz**. Se conserva el comportamiento visual actual.
- No se debe presentar una etiqueta como `1080p` como si fuera una medición de ancho y alto confirmada. Es información declarada/normalizada por el proveedor hasta que el archivo pueda verificarse.

## Oportunidad futura

Cuando la infraestructura disponga de más recursos, se podrá evaluar una estrategia opcional para obtener metadatos reales de formatos de alta resolución antes de que el usuario los seleccione. Esa estrategia deberá medir el coste de red, CPU, memoria y concurrencia, y no debe implementarse como una descarga anticipada por defecto.

## Alcance y cautelas

Este hallazgo se basa en una ejecución E2E real de YouTube con GenDownload. No demuestra que todos los enlaces, formatos o proveedores se comporten igual. La disponibilidad de dimensiones previas depende de los metadatos que entregue cada extractor; FFprobe confirma las propiedades del archivo concreto que se descargó.

Artefacto de evidencia de GitHub Actions: `provider-download-diagnostics`, informe generado el 2026-12-13. En esa ejecución, la descarga de YouTube fue completada por GenDownload y FFprobe verificó 1080 × 1920 px.
