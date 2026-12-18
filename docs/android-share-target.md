# Android: compartir directamente con MediaGrab

## Flujo

1. Instala MediaGrab como PWA desde Chrome en Android (menú ⋮ → Instalar aplicación / Añadir a pantalla principal).
2. Desde YouTube, TikTok, Instagram, Facebook u otra aplicación, pulsa **Compartir** y elige **MediaGrab**.
3. Android envía los campos públicos 'url', 'text' y 'title' al Web Share Target declarado en 'manifest.webmanifest'.
4. El Service Worker extrae un enlace HTTP(S), elimina parámetros de seguimiento y parámetros que parezcan credenciales, y vuelve a abrir la página.
5. La página borra el enlace de la barra de direcciones antes de rellenar el formulario y comenzar el análisis automáticamente. Una recarga no repite el análisis.
6. Después se usa la web normalmente: resultados, formatos y descargas.

## Privacidad y límites

- Solo se procesa lo que la aplicación de origen entrega explícitamente mediante Android Share. No se solicitan ni leen cookies, tokens de sesión, cabeceras privadas, tráfico de red ni cachés privadas de las aplicaciones de origen.\n- El diagnóstico se conserva solo en Cache Storage del navegador, se consume una vez y se elimina. Nunca se envía como parámetro del enlace ni se registra en el servidor.\n- La vista previa oculta valores de parámetros que parecen credenciales y credenciales Bearer/Basic; el enlace analizado elimina además parámetros privados y de seguimiento. Los valores públicos restantes se muestran para poder comparar qué compartió realmente la aplicación.
- Se conservan identificadores y parámetros públicos habituales que pueden ser necesarios para localizar el contenido; se eliminan claves de autenticación/firma y parámetros de tracking.
- El sistema no recibe el archivo de vídeo ni puede garantizar acceso al contenido si el proveedor/origen lo restringe.
- El Web Share Target necesita que la PWA esté instalada y que el Service Worker haya quedado activo. Una pestaña normal no garantiza que MediaGrab aparezca en el menú Compartir.
- GitHub Actions puede probar el parser y simular el POST; la aparición real en el menú Android debe verificarse en un dispositivo con la PWA instalada.

## Pruebas manuales en Android

- Compartir un enlace de YouTube Short y uno de YouTube normal.
- Compartir un enlace de TikTok.
- Compartir un enlace de Instagram.
- Compartir un enlace de Facebook.
- Compartir texto con el enlace incrustado en lugar de usar el campo URL.
- Confirmar que el formulario se rellena y analiza una sola vez, incluso al actualizar la página.
