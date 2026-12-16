# Política de etiquetas de calidad de vídeo

Esta política separa la interpretación de calidad, el orden, la verificación final y el respaldo de YouTube de las reglas existentes de las demás plataformas. No transforma el archivo ni transcodifica; tampoco sustituye silenciosamente la calidad seleccionada. El respaldo puede cambiar el origen del stream solo si demuestra la misma dimensión/categoría y el mismo estado de audio.

## YouTube: eje de calidad según orientación

YouTube presenta resoluciones equivalentes para vídeo horizontal y vertical. MediaGrab refleja esa convención usando el eje corto de la imagen, expresado según la orientación:

| Orientación | Dimensiones | Eje usado | Etiqueta |
| --- | ---: | --- | ---: |
| Horizontal | 1920 × 1080 | H = 1080 | **1080p** |
| Horizontal | 1280 × 720 | H = 720 | **720p** |
| Vertical | 1080 × 1920 | W = 1080 | **1080p** |
| Vertical | 720 × 1280 | W = 720 | **720p** |
| Horizontal 8K | 7680 × 4320 | H = 4320 | **4320p** |
| Vertical 8K | 4320 × 7680 | W = 4320 | **4320p** |
| Cuadrado | 1080 × 1080 | H o W = 1080 | **1080p** |

En horizontal se toma la altura (H); en vertical se toma la anchura (W). En vídeo cuadrado ambas dimensiones coinciden, por lo que cualquiera representa la misma categoría. El límite admite 8K en ambas orientaciones (7680 × 4320 y 4320 × 7680), manteniendo el mismo presupuesto máximo de píxeles; no admite dimensiones que excedan ese presupuesto.

La implementación identifica la orientación cuando conoce ambas dimensiones. Para una imagen no cuadrada, W < H significa vertical y H < W significa horizontal. En cuadrado se usa H por convención, sin insignia alternativa.

## YouTube: dimensión alternativa cuando falta un eje

Si solo se conoce una dimensión, no se puede deducir la orientación de forma fiable a partir de ese único número. Por eso la interfaz utiliza el valor disponible y lo identifica explícitamente con una insignia de contorno dorado. Antes de entregar el archivo, FFprobe debe confirmar que ese eje corresponde a la orientación real (W únicamente para vertical; H para horizontal/cuadrado). Un W aislado no se acepta para un vídeo cuadrado porque no demuestra que W sea el eje prioritario. Si no coincide, la descarga se rechaza para no entregar una calidad normalizada inferior:

| Datos disponibles | Etiqueta | Insignia |
| --- | ---: | --- |
| Solo W = 1920 | **1920p** | **W** |
| Solo H = 1920 | **1920p** | **H** |
| Solo W = 720 | **720p** | **W** |
| Solo H = 720 | **720p** | **H** |

La insignia comunica qué dimensión física fue usada porque no se recibió la otra. Una etiqueta como `1080p` o `1080p60`, por sí sola, es una categoría de calidad y no una altura física: se conserva como `1080p` normalizado, sin insignia W/H. La categoría `4K` se verifica como 2160p contra el lado corto del archivo final; `2K` permanece literal hasta disponer de dimensiones verificadas. Si no hay dimensiones utilizables, se conserva la categoría explícita del proveedor; no se inventan píxeles. Cuando la categoría normalizada difiere de la etiqueta original, esta última sigue apareciendo como dato secundario.

Cuando GenDownload entrega por separado `label`, `quality`, `resolution` o `format_note`, esos valores se conservan como detalles secundarios junto con los códecs, FPS, bitrate, tamaño y extensión informados. La etiqueta normalizada no los sobrescribe. Las dimensiones verificadas por FFprobe prevalecen sobre las dimensiones reportadas por el proveedor. Las dimensiones extraídas de una cadena como `1920×1080` se interpretan en orden ancho × alto.

## Facebook e Instagram: prioridad del proveedor y variantes equivalentes

Facebook e Instagram conservan el orden de prioridad que entrega yt-dlp. No se aplica un ordenamiento global por resolución, bitrate, FPS, tamaño, códec ni contenedor.

La interfaz solo elimina duplicados técnicamente idénticos (ignorando el identificador interno de la pista). Si dos pistas tienen las mismas dimensiones pero difieren en bitrate, FPS, códec, rango dinámico, estado de audio, contenedor u otro atributo técnico, ambas permanecen disponibles. El backend publica por separado el bitrate de vídeo, el bitrate total y el bitrate de audio para que una diferencia real no se pierda al normalizar los datos.

Para pistas con dimensiones físicas, códecs, estado de audio, contenedor y rango dinámico iguales, MediaGrab puede señalar una variante recomendada sin moverla de su posición original: primero compara bitrate de vídeo cuando está disponible en todas las candidatas; si no, compara bitrate total solo cuando está disponible en todas; después compara bitrate de audio cuando está disponible en todas; finalmente usa FPS como desempate o comparación si todos los valores son conocidos. No se usa el tamaño del archivo como medida de calidad porque depende también de la duración. Si faltan datos comparables o hay empate, no se declara una ganadora. Las variantes con dimensiones, códecs, contenedores o rangos dinámicos distintos no se comparan como equivalentes.

La recomendación es informativa: no inicia una descarga, no cambia la selección del usuario y no sustituye una pista. Todas las variantes técnicamente distintas siguen visibles y descargables.

## Otras plataformas

Esta política de orientación se activa únicamente cuando `platform === 'youtube'`. Las demás plataformas mantienen la política previa: usar el lado corto cuando se conocen ambas dimensiones, conservar etiquetas explícitas y mostrar la descripción anterior cuando solo hay una dimensión. Su ordenamiento y la interpretación previa de GenDownload no cambian. No reciben las insignias W/H ni los metadatos originales adicionales de YouTube.

En YouTube, la etiqueta normalizada se añade a la información técnica y a la etiqueta original, que no se eliminan. El orden de las opciones de otras plataformas conserva el criterio previo por área de píxeles y sus desempates actuales. YouTube ordena por el mismo eje que utiliza en su etiqueta. No se aplica una política de YouTube a otros proveedores.

## Verificación y descarga

La etiqueta no cambia la resolución del archivo, no transcodifica, no sustituye formatos y no selecciona silenciosamente una calidad inferior. La descarga continúa usando el identificador de la pista elegida y FFprobe verifica las dimensiones reales. Si el stream necesita el respaldo secuencial de yt-dlp, este debe coincidir con ambas dimensiones, con el eje físico disponible y su orientación, o con la misma categoría p; también conserva el estado de audio y prioriza la variante de mayor tasa entre coincidencias exactas. Si no puede demostrar la coincidencia, falla en lugar de bajar la calidad. Para YouTube, el nombre del archivo usa la misma calidad normalizada que mostró la interfaz; las cabeceras y los registros internos siguen conservando las dimensiones físicas W/H. Si GenDownload declaró ambas dimensiones, se comprueban ambas exactamente; si declaró solo W o H, se comprueba ese eje físico; si solo declaró una categoría como 1080p, se compara con el lado corto del archivo (por ejemplo, 1080 × 1920 corresponde a 1080p). Si no declaró dimensiones ni categoría, solo se confirma que el archivo tenga dimensiones válidas y no se afirma que coincida con una calidad esperada.

## Extensión futura

La selección de política queda aislada por plataforma en el helper de resolución. Las reglas de otras plataformas podrán añadirse de forma independiente, sin heredar la regla de YouTube ni modificar su comportamiento actual.


## TikTok: prioridad del proveedor yt-dlp

TikTok conserva el índice original de cada formato entregado por yt-dlp. La lista final del extractor está ordenada de menor a mayor preferencia según los campos declarados por el extractor; la interfaz invierte únicamente ese índice para mostrar primero la opción de mayor prioridad. No vuelve a ordenar TikTok por resolución, área, bitrate, FPS ni tamaño. El respaldo web propio calcula su lista separadamente y no se presenta como orden nativo de yt-dlp. El inventario completo y el diagnóstico seguro están documentados en [TikTok: inventario de metadatos yt-dlp](./tiktok-ytdlp-metadata.md).

### GenDownload: opciones iniciales, enriquecimiento y descarga

En el flujo YouTube/GenDownload, la interfaz muestra inmediatamente las calidades y los metadatos iniciales que devuelve GenDownload. Si solo informa una dimensión física, se conserva el valor y se añade `W` (width/anchura) o `H` (height/altura) para identificar qué eje se recibió. Una categoría como `1080p` no recibe esa inicial, porque no equivale a una dimensión física.

FFprobe inspecciona las URLs de formato en segundo plano y actualiza las mismas opciones a medida que confirma dimensiones reales. Si el usuario inicia la descarga antes de que termine esa inspección, se cancela el trabajo FFprobe pendiente y la descarga continúa con el formato seleccionado y los datos iniciales del proveedor, sin esperar al enriquecimiento. Esta cancelación no elimina la verificación FFprobe del archivo final descargado: son procesos distintos. No trasladar esta regla a otras plataformas.
