# Estrategia de tráfico y monetización — Descargar Online

Fecha de investigación: 28-11-2026  
Rama de trabajo: `seo/audit-fixes`  
Estado: propuesta de estrategia; no desplegada.

## Objetivo comercial

Convertir búsquedas orgánicas de alta intención en:
1. Descargas gratuitas sin registro.
2. Ingresos por publicidad estándar, sin incentivar clics.
3. Ingresos adicionales mediante una opción voluntaria de anuncio recompensado que desbloquee una variante de mayor calidad, únicamente cuando el extractor realmente disponga de ella.

No optimizar el proyecto para obtener una puntuación Lighthouse aislada. La prioridad es validar tráfico, uso, ingresos por sesión y retorno por página.

## Qué sabemos y qué no sabemos

La investigación web confirma que hay un ecosistema activo de herramientas y páginas dirigidas a búsquedas como:
- descargar videos TikTok sin marca de agua;
- descargar Reels de Instagram;
- descargar videos online;
- guardar TikTok como MP4 o extraer audio;
- descargar desde el celular sin instalar una aplicación.

Los resultados visibles muestran competidores especializados que destacan calidad disponible, MP4/MP3, uso móvil, ausencia de registro, previsualización y límites reales de compatibilidad. Esto sirve para identificar expectativas de usuario y diferenciadores, no para atribuirles volúmenes de búsqueda.

**No hay todavía volúmenes verificados para Argentina.** No inventar búsquedas mensuales, CPC, tráfico potencial ni ingresos. Google Trends ofrece interés relativo (no volumen absoluto); Google Ads Keyword Planner y Search Console deben aportar la validación cuantitativa.

## Priorización inicial de grupos de búsqueda

Prioridad cualitativa provisional; validar con Keyword Planner Argentina + español y luego con Search Console.

| Prioridad | Grupo / intención | Consultas candidatas | Página o función |
|---|---|---|---|
| Alta | TikTok, descarga directa | descargar videos TikTok; TikTok downloader; descargar TikTok online | Guía TikTok + extractor probado |
| Alta | TikTok, sin marca de agua | descargar TikTok sin marca de agua; TikTok sin logo | Solo si el extractor entrega una fuente limpia; explicar que no se elimina un logo incrustado |
| Alta | Instagram Reels | descargar Reels Instagram; descargar videos Instagram; Instagram downloader | Guía Instagram + soporte real de enlaces públicos |
| Media-alta | Calidad y formatos | descargar video HD; descargar MP4; descargar audio MP3 | Selector que muestre resoluciones/formatos realmente disponibles |
| Media | Uso móvil | descargar videos en Android; descargar videos online desde celular; sin instalar aplicación | Tutorial móvil probado, capturas propias y compatibilidad |
| Media | Facebook | descargar videos Facebook; guardar video Facebook online | Guía Facebook + ejemplos de enlaces compatibles |
| Media | X / Twitter | descargar videos Twitter; descargar videos X | Guía X + explicación de formatos y limitaciones |
| Media-baja | Reddit | descargar videos Reddit; guardar video Reddit | Guía Reddit + manejo real de video/audio |
| Exploratoria | Imágenes y GIF | descargar GIF online; descargar imagen por URL | Mantener si la función está probada y tiene demanda |
| Exploratoria | YouTube | descargar videos YouTube | No priorizar SEO/monetización hasta revisar cuidadosamente términos, derechos y capacidad técnica; no prometer una función que no se pueda ofrecer de forma legítima y estable |

No crear una URL por cada variante léxica. Variantes como “TikTok downloader”, “descargar TikTok” y “descargar videos de TikTok” normalmente deben agruparse en una sola página si expresan la misma tarea.

## Cómo diferenciarnos sin perder la misma esencia

La marca y el flujo principal pueden ser comunes en todo el sitio:
- pegar enlace;
- analizar;
- mostrar vista previa;
- elegir una opción disponible;
- descargar sin registro.

Lo que debe cambiar en cada página es la ayuda concreta y comprobable para esa intención. Ejemplos:

### TikTok
- Instrucciones específicas para copiar el enlace desde Compartir.
- Diferenciar publicación, slideshow/fotos y audio solo si el extractor los admite.
- Mostrar si hay fuente original, HD o una versión sin marca de agua disponible; no prometerla siempre.
- Explicar que una marca incrustada en los píxeles no puede borrarse por seleccionar otra fuente.

### Instagram
- Diferenciar Reel, publicación de video y carrusel cuando sean compatibles.
- Instrucciones propias para copiar el enlace desde la aplicación.
- Explicar restricciones de contenido privado, eliminado o que requiere inicio de sesión.

### Facebook
- Diferenciar enlace de publicación, video público y enlace compartido.
- Explicar qué ocurre con publicaciones privadas o enlaces que requieren permisos.

### X
- Usar el vocabulario actual X y mencionar Twitter como nombre anterior.
- Mostrar formatos/resoluciones detectados y explicar cuándo no se obtiene audio o video.

### Reddit
- Explicar publicaciones con video y pistas de audio separadas cuando corresponda.
- Dar pasos para copiar el enlace de la publicación, no el enlace de un comentario.

### Calidad / HD
- Comparación real de las opciones que devuelve el extractor.
- Mostrar resolución, formato y tamaño cuando se conozcan.
- Aclarar que “HD” no mejora un archivo de baja resolución ni crea una fuente inexistente.

**Regla editorial:** no publicar un apartado, FAQ, captura o promesa si no fue comprobado en la herramienta. Añadir pruebas propias: capturas de la interfaz, enlaces de ejemplo permitidos, casos compatibles/no compatibles y fecha de última prueba cuando haya un cambio real.

## Arquitectura: una web primero, no una red de clones

1. Validar Descargar Online como producto principal.
2. Añadir páginas solo para intenciones diferentes y funciones reales.
3. Crear una segunda web únicamente si existe una audiencia, marca o herramienta genuinamente distinta; no duplicar el mismo sitio cambiando dominio, logo o palabras clave.
4. Evitar páginas puente que solo redirigen al mismo descargador.

Google describe como abuso las páginas similares creadas para consultas parecidas que conducen al mismo destino (doorway abuse), y la producción masiva de páginas no originales sin valor añadido (scaled content abuse). La reutilización del mismo código o diseño no es por sí misma el problema: lo importante es que cada página sirva a una necesidad distinta y aporte información útil y verificable.

## Monetización propuesta

### A. Publicidad estándar
- Integrar anuncios de display en posiciones visibles pero no obstructivas.
- No pedir ni incentivar que los usuarios hagan clic en anuncios.
- No colocar anuncios de forma que parezcan botones de descarga, controles o resultados.
- Medir impresiones, ingresos, RPM de página, sesiones y abandono por ubicación.
- Mantener la descarga gratuita y sin registro.

La red publicitaria y la elegibilidad del sitio deben aprobarse antes de implementar. No asumir que la aprobación está garantizada.

### B. Descarga HD con anuncio recompensado
Experiencia propuesta:
1. La descarga gratuita normal sigue disponible.
2. Si existe una variante de mayor calidad, mostrarla con una etiqueta clara (por ejemplo, “HD disponible”).
3. Ofrecer voluntariamente “Ver anuncio para desbloquear HD”.
4. Si el usuario rechaza o cierra el anuncio, conservar la descarga estándar.
5. Desbloquear HD solo cuando el proveedor confirme que el anuncio se completó y que el archivo HD existe.

Google Ad Manager documenta anuncios recompensados para web: el visitante opta voluntariamente por ver un anuncio y recibe una recompensa después de completarlo. El editor es responsable de la pantalla de consentimiento y de entregar la recompensa. Debe validarse la disponibilidad y elegibilidad de la cuenta antes de diseñar la integración.

No usar anuncios estándar de AdSense como si fueran recompensados ni incentivar clics en ellos.

## Medición: las métricas que importan al negocio

### Search Console
Por URL y consulta:
- impresiones;
- clics;
- CTR;
- posición media;
- consultas que activan cada página;
- páginas descubiertas e indexadas.

### Analítica del producto
Eventos recomendados, sin almacenar enlaces privados o datos innecesarios:
- `landing_view`;
- `paste_or_submit`;
- `analysis_success` / `analysis_failure`;
- `quality_options_shown`;
- `free_download`;
- `reward_offer_shown`;
- `reward_opt_in`;
- `reward_completed`;
- `hd_download`.

Indicadores comerciales:
- tasa de uso = análisis exitosos / sesiones;
- tasa de descarga = descargas / sesiones;
- aceptación de recompensa = opt-ins / ofertas mostradas;
- finalización de recompensa = anuncios completados / opt-ins;
- RPM por página = ingresos / vistas de página × 1000;
- ingreso por 1.000 sesiones;
- errores del extractor y abandono por plataforma.

No registrar URL completas pegadas por los usuarios salvo que sea estrictamente necesario y esté explicado en la política de privacidad.

## Plan de ejecución por etapas

### Etapa 1 — Validar demanda
- Configurar Search Console y enviar sitemap.
- Obtener una exportación de Keyword Planner: ubicación Argentina, idioma español, red Google; guardar volumen promedio mensual, competencia y puja sugerida como señales publicitarias, no como promesa de ingresos.
- Comparar variantes y estacionalidad con Google Trends Argentina.
- No expandir páginas hasta identificar qué grupos merecen una URL propia.

### Etapa 2 — Mejorar páginas con intención distinta
- Auditar compatibilidad real del extractor por plataforma.
- Mejorar primero TikTok e Instagram por su encaje con las búsquedas detectadas en la investigación cualitativa.
- Añadir pruebas, capturas propias, límites claros y FAQs basadas en problemas reales.
- Consolidar o retirar páginas que no aporten una intención independiente.

### Etapa 3 — Medir conversión
- Instrumentar eventos y embudos.
- Comparar rendimiento por página y dispositivo.
- Priorizar páginas que atraigan visitas y generen descargas exitosas, no solo impresiones.

### Etapa 4 — Monetizar
- Solicitar/aprobar una red de anuncios estándar y probar ubicaciones.
- Evaluar Google Ad Manager rewarded ads para web y su elegibilidad.
- Implementar el desbloqueo HD solo tras validar el proveedor de anuncios, el callback de recompensa y la disponibilidad real de archivos de mayor calidad.

### Etapa 5 — Replicar con criterio
- Replicar infraestructura y componentes comunes.
- No replicar páginas, textos ni dominios como clones SEO.
- Cada nueva web debe tener público, propuesta, herramienta o conjunto de funciones diferenciados y evidencia de demanda.

## Fuentes

- Google Search Central — Spam policies: https://developers.google.com/search/docs/essentials/spam-policies
- Google Search Central — Helpful, reliable, people-first content: https://developers.google.com/search/docs/fundamentals/creating-helpful-content
- Google Trends Argentina: https://trends.google.com/trends/explore?geo=AR
- Google Trends, tendencias actuales Argentina: https://trends.google.com/trending?geo=AR&hl=es-419
- Google Ads Keyword Planner: https://ads.google.com/home/tools/keyword-planner/
- Google Ad Manager — Rewarded ads for web: https://support.google.com/admanager/answer/9116812
- Google Ad Manager — Rewarded ad user choice / Offerwall: https://support.google.com/admanager/answer/12726063
- Muestra cualitativa de resultados/competidores observados: TTDWN https://www.ttdwn.com/es/ ; SSSTik https://ssstiktoks.net/es/ ; Tik4Down https://tik4down.com/es/ ; VidiDown https://vididown.com/best-video-downloader

## Límites y decisiones pendientes

- Los grupos de keywords son hipótesis cualitativas hasta validar con Keyword Planner/Search Console.
- No se han estimado ingresos ni volúmenes sin datos.
- La implementación de anuncios y rewarded ads no está incluida en este documento.
- Este documento se añadió a la rama de trabajo; no modifica `main` ni la web pública.
