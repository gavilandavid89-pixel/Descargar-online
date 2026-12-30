# Reglas obligatorias de selección de proveedores

Estas reglas describen el sistema vigente de Descargar-online. Son requisitos de implementación, no recomendaciones ni compatibilidad opcional.

## Selección manual e independiente

- Opción 1 corresponde exclusivamente a **yt-dlp**.
- Opción 2 corresponde exclusivamente a **GenDownload**.
- La opción elegida por el usuario determina el proveedor para el análisis, la lista de formatos y la descarga posterior.
- Los dos botones deben estar disponibles en la interfaz principal antes del análisis y también dentro del perfil de creador.
- Si una opción falla, se informa el fallo y el usuario puede cambiar manualmente a la otra. El sistema no cambia de proveedor automáticamente.
- No existe proveedor principal/secundario ni fallback entre yt-dlp y GenDownload. La prioridad por plataforma no puede alterar la equivalencia fija de las opciones.

## Una sola extracción y formatos originales

- Para analizar una opción se realiza una sola extracción al proveedor seleccionado.
- Los formatos, enlaces y metadatos devueltos por esa extracción son la fuente de verdad para esa sesión.
- No se realiza una segunda extracción para inspeccionar, comparar, verificar, completar o reconstruir formatos.
- No se descartan formatos porque otra respuesta posterior tenga etiquetas, IDs, dimensiones, extensiones u otros metadatos diferentes.
- No se exige que dos respuestas del proveedor sean idénticas. Si la primera respuesta entregó información utilizable, se conserva.
- FFprobe no forma parte del flujo de análisis ni de los criterios de aceptación actuales. No se debe iniciar análisis remoto/local con FFprobe ni bloquear formatos por no haber sido inspeccionados con FFprobe.

## Descarga y enlaces firmados

- La descarga utiliza el enlace de la extracción inicial que corresponde al formato seleccionado. No se vuelve a extraer el enlace al pulsar una calidad.
- No se renueva un enlace mientras siga vigente. Los timeouts genéricos, errores de red o fallos de transferencia no autorizan por sí solos una nueva extracción.
- Solo ante una expiración confirmada del enlace se puede intentar recuperar un enlace nuevo, y únicamente si el usuario todavía permanece en la interfaz.
- Cuando el enlace expire mientras el usuario está en la interfaz, se le debe advertir y las calidades afectadas deben mostrarse como `[EXPIRO]`. No se deben presentar como disponibles ni iniciar reintentos silenciosos.
- Si se intenta renovar tras una expiración confirmada, no se exige igualdad exacta de etiquetas o metadatos entre respuestas. Se debe identificar de forma segura el recurso equivalente usando la información disponible, sin sustituirlo por una calidad distinta.

## Audio

- Las pistas de audio se descargan usando el enlace obtenido en la extracción inicial.
- No se hace una segunda extracción para audio ni se renueva preventivamente.
- Las diferencias de metadatos entre respuestas no deben usarse como motivo para descartar una pista que ya fue entregada en la extracción inicial.
- La misma regla de expiración se aplica al audio: solo una expiración confirmada puede justificar recuperación; mientras el enlace esté vigente, no se vuelve a llamar al proveedor.

## Reglas de pruebas

- Las pruebas de Opción 1 deben demostrar que solo se llamó a yt-dlp.
- Las pruebas de Opción 2 deben demostrar que solo se llamó a GenDownload.
- Los fallos de una opción no deben contar como intentos de la otra ni como fallback.
- Las pruebas de análisis deben confirmar una única extracción por análisis.
- Las pruebas no deben exigir FFprobe ni validar streams con FFprobe.
- Las pruebas deben comprobar que se conserva la respuesta inicial, incluso cuando una respuesta simulada posterior difiere.
- Las pruebas de expiración deben diferenciar expiración confirmada de timeout/error transitorio y comprobar el estado visual `[EXPIRO]`.

## Retirada de lógica anterior

Cualquier política, código, prueba, métrica, documentación o workflow que describa o implemente proveedor principal/secundario, fallback automático entre yt-dlp y GenDownload, segunda extracción para inspección, FFprobe como requisito de disponibilidad, o renovación de enlaces antes de una expiración confirmada está obsoleto y debe eliminarse o reescribirse conforme a este documento.
