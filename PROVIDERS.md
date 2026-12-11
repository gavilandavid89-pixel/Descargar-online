# MediaGrab Pro: proveedores y enlaces de imagen

## Proveedores de video

MediaGrab usa un flujo escalonado para que un único extractor no sea un punto único de fallo:

1. **GenDownload**: proveedor externo ya integrado que puede devolver metadatos y formatos descargables. Puede cambiar, limitar solicitudes o dejar de funcionar; no se considera una garantía.
2. **yt-dlp**: extractor autoalojado del proyecto. Es el respaldo general para los sitios que soporta y permite mantener el procesamiento bajo nuestro control.
3. **YouTube Data API**: fuente oficial de metadatos cuando se configura `YOUTUBE_API_KEY`. No entrega por sí misma los archivos de video ni las calidades descargables.
4. **Cobalt (opcional)**: respaldo final para obtener un enlace directo cuando fallan los anteriores. Se activa configurando `COBALT_API_URL` con la URL de una instancia propia o autorizada compatible con la API actual de Cobalt. No se llama a una instancia pública por defecto.

### Configuración opcional de Cobalt

Añade a las variables de entorno de Render:

- `COBALT_API_URL`: URL HTTPS de la API de tu instancia Cobalt, por ejemplo la raíz o ruta de API que indique la documentación de esa instancia.

Cobalt entrega un archivo directo y no siempre proporciona una lista de calidades. En ese caso MediaGrab muestra **Archivo original · Cobalt** sin afirmar que conoce la resolución real.

**Licencias y uso:** Cobalt es software libre bajo AGPL-3.0; revisa sus condiciones si modificas o alojas una instancia. La instancia pública de Cobalt no es un servicio gratuito universal para sitios monetizados: no dependas de ella en producción comercial. GenDownload es un servicio externo, no una API libre garantizada. yt-dlp es software libre, pero cada plataforma mantiene sus propios límites y reglas.

Fuentes:
- Cobalt: https://github.com/imputnet/cobalt
- API y despliegue de Cobalt: https://github.com/imputnet/cobalt/tree/main/api
- yt-dlp: https://github.com/yt-dlp/yt-dlp
- Ejemplo de API autoalojada para yt-dlp: https://github.com/fvadicamo/yt-dlp-api

## Enlaces directos a imágenes

- Detecta imágenes por el tipo MIME del servidor, aunque la URL no termine en `.jpg`, `.png` o similar.
- Muestra una vista previa y ofrece la descarga del archivo original.
- Acepta JPEG, PNG, WebP, GIF, AVIF, BMP, TIFF e iconos; SVG se excluye por seguridad.
- Límite de tamaño: 20 MB por imagen.
- Solo admite HTTPS y rechaza destinos que resuelvan a direcciones privadas/locales. Se siguen y vuelven a validar un máximo de cuatro redireccionamientos.
- Los enlaces a páginas web que contienen una imagen, en vez de apuntar al archivo de imagen, siguen necesitando un extractor específico para esa página.

## Seguridad y límites

Los proveedores externos pueden fallar por cambios en sus plataformas, límites, verificación, región o permisos. No se debe intentar eludir controles de acceso. Usa únicamente contenido al que tengas derecho de acceso y descarga.


## Galerías y carruseles

- El endpoint `POST /api/gallery` intenta extraer elementos separados con yt-dlp para publicaciones compatibles (Instagram, Facebook, X, YouTube y TikTok).
- La interfaz muestra una cuadrícula de hasta 20 elementos por consulta; seleccionar uno rellena el enlace y lo analiza individualmente para usar el flujo de descarga habitual.
- La extracción depende de que el extractor de cada plataforma exponga los elementos por separado. Si una publicación aparece como un único elemento, está restringida o el extractor no devuelve URLs de página, la galería puede no estar disponible.
- La consulta tiene un límite de 45 segundos, una lista acotada y no descarga automáticamente todos los archivos. Los elementos se procesan uno a uno para evitar descargas masivas accidentales.

## Buscador de perfiles y publicaciones

La vista de creador usa un flujo de fuentes escalonado, independiente del proveedor de descarga:

- **YouTube:** usa YouTube Data API cuando `YOUTUBE_API_KEY` está configurada para obtener avatar, descripción, estadísticas y publicaciones. Si la clave falta o la API falla, el orden reciente puede recurrir al feed público de yt-dlp; la API ya no es un requisito para abrir perfiles. El orden por popularidad solo se ofrece cuando la API puede respaldarlo.
- **Otras plataformas compatibles:** yt-dlp intenta leer el perfil público y sus publicaciones en modo `--flat-playlist`. La disponibilidad de avatar, descripción, seguidores, fechas y miniaturas depende de los datos públicos que cada plataforma exponga.
- **Datos incompletos:** los campos que la fuente no entrega permanecen vacíos. No se inventan seguidores, fechas, visualizaciones ni otros valores.
- **Paginación:** se procesa una página limitada de publicaciones por solicitud y se cachea brevemente para evitar consultas repetidas.

### Presupuesto de yt-dlp para YouTube

Todas las llamadas de yt-dlp usadas para analizar un vídeo de YouTube y consultar su feed de creador comparten un presupuesto máximo de **10 segundos por flujo de extracción**. Los reintentos alternativos consumen el mismo presupuesto, no diez segundos adicionales. Esto solo limita yt-dlp en YouTube: no cambia los tiempos de otras plataformas, GenDownload, Cobalt ni YouTube Data API. Si se agota, el sistema pasa a las fuentes de respaldo disponibles y conserva los metadatos oficiales si los obtuvo.
## Subtítulos nativos de TikTok

El flujo de transcripción conserva yt-dlp como primer intento de subtítulos. Si no encuentra una pista utilizable y la fuente es un vídeo público de TikTok, ejecuta el extractor `tiktok-transcript` upstream fijado en el commit `95e3985ee4ed08478af3de24fcf22f0c4aef7572`.

El extractor consulta la página pública del vídeo, lee `__UNIVERSAL_DATA_FOR_REHYDRATION__`, localiza `video.claInfo.captionInfos` (también acepta las variantes snake_case), descarga la pista WebVTT y la normaliza a texto. No descarga el vídeo ni consume Whisper cuando encuentra subtítulos. El wrapper local `transcription/tiktok_native.py` devuelve solo el texto y el idioma a un archivo temporal privado; los ticks identifican el proceso como `tiktok-native` sin exponer URLs firmadas ni identificadores internos.

El upstream usa `yt-dlp` para descubrir publicaciones de perfiles y `curl_cffi` con impersonación Chrome para solicitar páginas públicas. En MediaGrab, el wrapper de transcripción opera sobre la URL de vídeo seleccionada, no consulta perfiles completos. La dependencia se instala en un entorno virtual aislado para no mezclar sus paquetes con el Python del sistema.

**Límites:** depende del HTML/JSON público y del esquema de captions de TikTok; puede dejar de funcionar por cambios de estructura, ausencia de subtítulos, bloqueos o límites de frecuencia. Si falla, el motor continúa con la descarga de audio y Whisper. No se realizan reintentos ilimitados ni se debe tratar una respuesta 403/429 o una verificación como autorización para acceder a contenido restringido.

Fuente upstream: https://github.com/smnmxn/tiktok-transcript (MIT, según el README del proyecto).
