# Política de etiquetas de calidad de vídeo

Esta política define cómo MediaGrab presenta las calidades de vídeo en todas las plataformas compatibles. Su objetivo es que la barra sea breve, coherente y fiel a la resolución del archivo, sin llenar cada opción de cifras o metadatos.

## Regla de resolución

La calidad visible se calcula usando el **lado menor** de las dimensiones reales del vídeo:

`calidad = min(ancho, alto) + "p"`

La orientación no cambia la categoría. Por eso:

| Dimensiones | Etiqueta visible |
| --- | --- |
| 1920 × 1080 (horizontal) | **1080p** |
| 1080 × 1920 (vertical) | **1080p** |
| 1280 × 720 (horizontal) | **720p** |
| 720 × 1280 (vertical) | **720p** |
| 3840 × 2160 | **2160p** |
| 2160 × 3840 | **2160p** |

No se usa el lado mayor como calidad: un vídeo vertical de 1080 × 1920 no se presenta como 1920p.

## Una sola etiqueta por opción

Cada tarjeta de vídeo muestra exclusivamente una etiqueta de calidad, por ejemplo `1080p` o `720p`. No se añaden a esa línea:

- ancho y alto en píxeles;
- FPS;
- bitrate;
- tamaño del archivo;
- contenedor o extensión;
- códecs;
- indicaciones de audio.

Esos metadatos pueden seguir utilizándose internamente para validar, ordenar o descargar formatos, pero no deben convertir la barra en una lista de detalles técnicos.

## Datos disponibles y etiquetas del proveedor

1. Si existen ancho y alto válidos, se calcula la etiqueta con el lado menor.
2. Si todavía no hay dimensiones verificadas, se normaliza una etiqueta de calidad explícita del proveedor (por ejemplo, `1920x1080` a `1080p`).
3. Si solo existe una dimensión aislada, no se inventa una calidad a partir de ella.
4. Si no hay una etiqueta de calidad utilizable, se conserva una indicación compacta y genérica en vez de mostrar píxeles sueltos.
5. La ausencia de metadatos no autoriza a inventar resolución ni a presentar como verificada una etiqueta que no lo está.

## Orden de presentación

Las opciones se ordenan de mayor a menor usando la misma categoría del lado menor. Si dos formatos comparten categoría, los metadatos técnicos internos pueden servir como criterio secundario de orden, pero no se muestran como texto adicional.

## Alcance y fidelidad de descarga

La regla de etiquetas es común a las plataformas: no depende de si el vídeo es vertical u horizontal ni del proveedor que haya entregado los formatos. La etiqueta describe resolución; no promete por sí sola un códec, bitrate, tamaño o contenedor concreto.

La descarga debe validarse con las dimensiones del archivo final. Nunca se debe presentar una resolución solicitada como si fuera la resolución obtenida cuando FFprobe detecta otra distinta. Cualquier política de sustitución de calidad debe identificar y mostrar la resolución real entregada, sin ocultar la diferencia.


## Dimensión adicional informada de forma parcial por GenDownload

Cuando GenDownload entrega **solo una de las dos dimensiones** (ancho o alto), normalmente el lado mayor, no se debe confundir ese dato con la calidad normalizada basada en el lado menor.

- Se mantiene la etiqueta principal calculada con la regla del lado menor cuando esa información está disponible.
- La única dimensión reportada por GenDownload se muestra además como una etiqueta secundaria independiente, expresada en píxeles con sufijo `p`.
- Esa etiqueta secundaria lleva un **contorno dorado** para indicar visualmente que es un dato adicional/parcial de la fuente, no una segunda calidad verificada ni una sustitución de la etiqueta principal.
- Solo se muestra cuando existe exactamente una dimensión reportada. Si GenDownload proporciona ambas dimensiones, o ninguna, no se agrega esta etiqueta.
- Nunca se inventa la dimensión faltante ni se deduce a partir de la única dimensión recibida.

Ejemplo: si la calidad principal normalizada es `1080p` y GenDownload informa únicamente el lado mayor `1920`, la tarjeta puede mostrar `1080p` y, junto a ella, `1920p` con contorno dorado. El dato dorado conserva el valor recibido; no afirma que el vídeo sea 1920p según nuestra regla de calidad.
