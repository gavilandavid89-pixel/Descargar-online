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

    // Algunos proveedores solo entregan una etiqueta, no dimensiones fiables.
    // Conservamos exactamente lo que informan en lugar de inventar una categoría.
    const tier = quality.match(/\b\d{3,4}p\b/i);
    if (tier) return tier[0];
    const dimensions = quality.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
    if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2])) + 'p';
    if (quality) return quality;

    // Con una sola dimensión no podemos saber la orientación ni el lado corto.
    if (Number.isFinite(height) && height > 0) return 'Alto: ' + height + ' px';
    if (Number.isFinite(width) && width > 0) return 'Ancho: ' + width + ' px';
    return '';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getVideoResolutionLabel };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
}
