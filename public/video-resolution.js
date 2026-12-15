'use strict';

function positiveDimension(value) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= 16384 ? dimension : 0;
}

function getVideoResolutionAxis(format = {}) {
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();
    const dimensions = quality.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    const height = positiveDimension(format.height) ||
        positiveDimension(format.providerReportedHeight) ||
        (dimensions ? positiveDimension(dimensions[2]) : 0);
    if (height > 0) return '';
    const width = positiveDimension(format.width) || positiveDimension(format.providerReportedWidth);
    return width > 0 ? 'W' : '';
}

function getVideoResolutionLabel(format = {}) {
    const height = positiveDimension(format.height) || positiveDimension(format.providerReportedHeight);
    const width = positiveDimension(format.width) || positiveDimension(format.providerReportedWidth);
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();

    // YouTube y el resto de las etiquetas priorizan siempre la altura (H).
    if (height > 0) return height + 'p';

    // Una cadena "ancho x alto" también contiene una altura explícita (segundo valor).
    const dimensions = quality.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    if (dimensions) return Number(dimensions[2]) + 'p';

    // Solo si falta H usamos la anchura (W), identificándola explícitamente en UI.
    if (width > 0) return width + 'p';

    // Si el proveedor ya entrega una categoría, se conserva sin reinterpretarla.
    const tier = quality.match(/\b\d{3,4}p\b/i);
    if (tier) return tier[0];
    return quality;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getVideoResolutionLabel, getVideoResolutionAxis };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
    globalThis.getVideoResolutionAxis = getVideoResolutionAxis;
}
