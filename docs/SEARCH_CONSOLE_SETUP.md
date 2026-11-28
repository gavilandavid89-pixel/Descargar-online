# Search Console — puesta en marcha de MediaGrab Pro

## Propiedad que corresponde a la implementación actual

La rama SEO utiliza actualmente estas URLs canónicas:
- https://descargar-online.onrender.com/
- Sitemap: https://descargar-online.onrender.com/sitemap.xml

Si se configura un dominio propio más adelante, primero habrá que decidirlo como dominio canónico y actualizar las URLs canónicas, Open Graph y sitemap antes de enviar la nueva propiedad.

## Verificación manual necesaria

La verificación requiere acceso a la cuenta Google propietaria del sitio. No se debe inventar ni reutilizar un token de verificación de otra cuenta.

1. Abre https://search.google.com/search-console/
2. Añade una propiedad de tipo **Prefijo de URL** con https://descargar-online.onrender.com/
3. Elige el método **Etiqueta HTML**.
4. Copia la etiqueta exacta que Google proporciona. Su atributo content es único para tu cuenta.
5. Inserta esa etiqueta dentro del <head> de public/index.html en la rama de despliegue.
6. Publica el cambio y confirma que la etiqueta aparece en el código fuente de la portada.
7. Vuelve a Search Console y pulsa Verificar.
8. En la sección Sitemaps, envía https://descargar-online.onrender.com/sitemap.xml.
9. Usa Inspección de URLs para revisar la portada y cada guía; solicita indexación si corresponde.

No se ha añadido una etiqueta google-site-verification porque todavía no se ha recibido el valor exclusivo que genera Google para la cuenta propietaria. La propiedad tampoco se ha creado ni verificado desde este repositorio.

## Qué revisar después

- Estado del sitemap y fecha de última lectura.
- Páginas descubiertas frente a páginas indexadas.
- Errores de rastreo y respuestas 404.
- Consultas, impresiones, clics, CTR y posición por página.
- Rendimiento móvil y Core Web Vitals cuando Search Console tenga suficientes datos.

Los informes de rendimiento no aparecen inmediatamente. Espera a que Search Console reúna datos antes de sacar conclusiones.

## Fuentes oficiales

- Verificar propiedad: https://support.google.com/webmasters/answer/9008080
- Añadir propiedad: https://support.google.com/webmasters/answer/34592
- Guía de inicio de Search Console: https://support.google.com/webmasters/answer/10267942
- PageSpeed Insights API: https://developers.google.com/speed/docs/insights/v5/get-started
