'use strict';

function positiveDimension(value) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= 16384 ? dimension : 0;
}

function getVideoDimensions(format = {}) {
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();
    const match = quality.match(/(\\d{3,5})\\s*[x×]\\s*(\\d{3,5})/i);
    return {
        width: positiveDimension(format.width) || positiveDimension(format.providerReportedWidth) || (match ? positiveDimension(match[1]) : 0),
        height: positiveDimension(format.height) || positiveDimension(format.providerReportedHeight) || (match ? positiveDimension(match[2]) : 0),
        quality
    };
}

function getYoutubeResolutionAxis(format = {}) {
    const { width, height } = getVideoDimensions(format);
    if (width > 0 && height > 0) {
        if (width < height) return 'W'; // Vertical: W es el eje de calidad.
        return 'H'; // Horizontal y cuadrado: H (en cuadrado W y H coinciden).
    }
    // Si solo llegó una dimensión, no es posible deducir la orientación.
    // Se usa la dimensión realmente disponible y se marca como respaldo.
    if (width > 0) return 'W';
    if (height > 0) return 'H';
    return '';
}

function getVideoResolutionAxis(format = {}, platform = '') {
    if (String(platform).toLowerCase() !== 'youtube') return '';
    const { width, height } = getVideoDimensions(format);
    if (width > 0 && height > 0) return '';
    return width > 0 || height > 0 ? (width > 0 ? 'W' : 'H') : '';
}

function getVideoResolutionLabel(format = {}, platform = '') {
    const { width, height, quality } = getVideoDimensions(format);

    if (String(platform).toLowerCase() === 'youtube') {
        const axis = getYoutubeResolutionAxis(format);
        if (axis === 'W' && width > 0) return width + 'p';
        if (axis === 'H' && height > 0) return height + 'p';
        const tier = quality.match(/\\b\\d{3,4}p\\b/i);
        return tier ? tier[0] : quality;
    }

    // Política preexistente para las demás plataformas: lado corto cuando
    // conocemos ambas dimensiones; las etiquetas explícitas se conservan.
    if (width > 0 && height > 0) return Math.min(width, height) + 'p';
    const tier = quality.match(/\\b\\d{3,4}p\\b/i);
    if (tier) return tier[0];
    const dimensions = quality.match(/(\\d{3,5})\\s*[x×]\\s*(\\d{3,5})/i);
    if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2])) + 'p';
    if (quality) return quality;
    if (height > 0) return 'Alto: ' + height + ' px';
    if (width > 0) return 'Ancho: ' + width + ' px';
    return '';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getVideoResolutionLabel, getVideoResolutionAxis };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
    globalThis.getVideoResolutionAxis = getVideoResolutionAxis;
}
