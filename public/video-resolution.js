'use strict';

function getVideoResolutionLabel(format = {}) {
    const width = Number(format.width || 0);
    const height = Number(format.height || 0);
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();

    // Cuando hay ambas dimensiones, la categoría se calcula con el lado corto.
    // Así 1080x1920 y 1920x1080 se muestran ambos como 1080p.
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
        return Math.min(width, height) + 'p';
    }

    // Una sola dimensión no permite calcular el lado corto. Mostrar W/H
    // explícitamente, incluso si el proveedor también etiqueta el formato como "1920p".
    if (Number.isFinite(width) && width > 0) return 'W: ' + width + ' px';
    if (Number.isFinite(height) && height > 0) return 'H: ' + height + ' px';

    // Sin dimensiones, conservar el tier o la etiqueta original del proveedor.
    const tier = quality.match(/\b\d{3,4}p\b/i);
    if (tier) return tier[0];
    const dimensions = quality.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
    if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2])) + 'p';
    if (quality) return quality;
    return '';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getVideoResolutionLabel };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
}
