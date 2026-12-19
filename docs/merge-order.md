# Orden de integración de ramas

No se fusiona ni se despliega nada sin aprobación explícita.

## Árbol actual

- PR #68 — 'audit/remaining-platforms-null-metadata' → 'main'
  - Rama base de trabajo. Conserva la auditoría de metadatos y las correcciones previas.
- PR #70 — 'feature/android-share-target' → 'audit/remaining-platforms-null-metadata'
  - Añade el punto de entrada PWA para Compartir desde Android.
- PR #69 — 'feature/share-payload-diagnostics' → 'feature/android-share-target'
  - Añade la inspección local y saneada de 'url', 'text' y 'title'.
- PR #71 — 'audit/non-youtube-download-capabilities' → 'audit/remaining-platforms-null-metadata'
  - Corrige la clasificación de restricciones y prepara la matriz de descarga no-YouTube.

## Orden recomendado

1. **PR #69**: integrar el diagnóstico en la rama de Share Target.
2. **PR #70**: integrar la función completa de compartir en la rama de auditoría.
3. **PR #71**: integrar la limpieza de errores y la auditoría de capacidades no-YouTube después de #70; ambas ramas tocan la importación del lector de errores y así evitamos resolver cambios duplicados.
4. **PR #68**: cuando la rama de auditoría contenga los cambios anteriores y todas las comprobaciones estén verdes, integrar esa rama en 'main'.

Así evitamos que una PR hija se fusione antes de que su rama base contenga sus cambios, y #68 queda como única entrada final a 'main'.

## Condiciones antes de quitar el estado Draft

- Actions de tests, calidad y validación en verde para el SHA más reciente de cada PR.
- Prueba real del menú Compartir con la PWA instalada en Android.
- Auditoría de las 14 plataformas no-YouTube terminada, con varias URLs para las plataformas que fallan, y todos sus artefactos revisados.
- Enlaces de prueba públicos actuales para Douyin y Reddit, o documentar que no hay una muestra válida disponible.
- Sin cambios accidentales en la política exclusiva de YouTube, audio, transcripción o perfiles.

## Condiciones de fusión

- Revisar el diff de cada PR contra su rama base inmediata, no contra 'main' mientras la cadena siga abierta.
- Mantener las PR en Draft hasta completar las condiciones anteriores.
- No hacer merge, deploy ni modificar el servicio de producción durante esta preparación.
