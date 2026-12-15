# Política de etiquetas de calidad de vídeo

Esta política define cómo MediaGrab presenta la resolución en las opciones de descarga.

## Prioridad de dimensiones

La **altura (Height, H)** es siempre la dimensión principal para determinar la calidad, siguiendo la convención de resolución basada en líneas verticales:

`calidad = height + "p"`

Ejemplos:

| Datos | Etiqueta |
| --- | --- |
| H = 1080, W = 1920 | **1080p** |
| H = 720, W = 1280 | **720p** |
| H = 1920, W = 1080 | **1920p** |

No se usa el lado menor ni se intercambian las dimensiones según la orientación.

## Respaldo cuando falta la altura

Si no existe una altura válida (H), pero sí una anchura válida (W):

1. Se utiliza el valor de W como respaldo para construir la etiqueta de calidad.
2. Se agrega una pequeña insignia **W** junto a la calidad.
3. La insignia W lleva contorno dorado para advertir que la etiqueta se calculó con anchura porque faltaba altura.
4. No se muestra W cuando existe H, aunque también esté disponible la anchura.

Ejemplos:

| Datos disponibles | Presentación |
| --- | --- |
| Solo H = 1080 | **1080p** |
| H = 1080 y W = 1920 | **1080p** |
| Solo W = 1280 | **1280p** + insignia dorada **W** |
| H = 0 y W = 720 | **720p** + insignia dorada **W** |
| Sin H ni W | Se usa una etiqueta explícita del proveedor si existe; si no, no se inventa resolución |

## Etiquetas textuales del proveedor

- Si el proveedor entrega una cadena con dimensiones `ancho × alto`, se toma el segundo valor como altura (H).
- Si entrega una categoría explícita como `1080p` pero no dimensiones numéricas, se conserva esa categoría sin añadir W.
- Si no hay dimensiones ni una etiqueta utilizable, la interfaz muestra el texto genérico previsto; nunca inventa píxeles.

## Orden de las opciones

El orden descendente usa la misma prioridad: altura primero y anchura solo como respaldo cuando falta altura. Los metadatos técnicos (bitrate, FPS y tamaño) solo desempatan opciones y no se agregan a la etiqueta visible.

## Verificación y descarga

Las dimensiones verificadas por FFprobe tienen prioridad sobre las dimensiones reportadas por el proveedor. Los valores reportados se conservan como respaldo cuando el análisis no obtiene dimensiones verificadas. La etiqueta no altera el formato seleccionado ni la descarga: la validación del archivo final sigue comprobando la altura real y no sustituye silenciosamente una calidad por otra.

## Alcance

La misma función de presentación se utiliza en las plataformas compatibles. Cuando YouTube entrega dimensiones verificadas, la etiqueta usa H. En GenDownload, si el análisis aún no verificó dimensiones o no pudo obtener H, W puede servir como respaldo y se identifica visualmente con la insignia dorada.
