'use strict';

function positiveDimension(value, maximum) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= maximum ? dimension : 0;
}

function getVideoDimensions(format = {}) {
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();
    const match = quality.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    return {
        width: positiveDimension(format.width, 7680) || positiveDimension(format.providerReportedWidth, 7680) || (match ? positiveDimension(match[1], 7680) : 0),
        height: positiveDimension(format.height, 4320) || positiveDimension(format.providerReportedHeight, 4320) || (match ? positiveDimension(match[2], 4320) : 0),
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

function getVideoResolutionScore(format = {}, platform = '') {
    const { width, height, quality } = getVideoDimensions(format);
    let resolution = 0;

    if (String(platform).toLowerCase() === 'youtube' && width > 0 && height > 0) {
        const axis = getYoutubeResolutionAxis(format);
        resolution = axis === 'W' ? width : height;
    } else if (width > 0 && height > 0) {
        // Las demás plataformas mantienen su regla anterior de lado corto.
        resolution = Math.min(width, height);
    } else if (height > 0) {
        resolution = height;
    } else if (width > 0) {
        resolution = width;
    } else {
        const dimensions = quality.match(/(\\d{3,5})\\s*[x×]\\s*(\\d{3,5})/i);
        const tier = quality.match(/\\b(\\d{3,4})p\\b/i);
        resolution = dimensions
            ? Math.min(Number(dimensions[1]), Number(dimensions[2]))
            : (tier ? Number(tier[1]) : 0);
    }

    return resolution > 0 ? resolution ** 2 : 0;
}

function getVideoResolutionLabel(format = {}, platform = '') {
    const { width, height, quality } = getVideoDimensions(format);

    if (String(platform).toLowerCase() === 'youtube') {
        const axis = getYoutubeResolutionAxis(format);
        if (axis === 'W' && width > 0) return width + 'p';
        if (axis === 'H' && height > 0) return height + 'p';
        const tier = quality.match(/\b\d{3,4}p\b/i);
        return tier ? tier[0] : quality;
    }

    // Política preexistente para las demás plataformas: lado corto cuando
    // conocemos ambas dimensiones; las etiquetas explícitas se conservan.
    if (width > 0 && height > 0) return Math.min(width, height) + 'p';
    const tier = quality.match(/\b\d{3,4}p\b/i);
    if (tier) return tier[0];
    const dimensions = quality.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2])) + 'p';
    if (quality) return quality;
    if (height > 0) return 'Alto: ' + height + ' px';
    if (width > 0) return 'Ancho: ' + width + ' px';
    return '';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getVideoResolutionLabel, getVideoResolutionAxis, getVideoResolutionScore };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
    globalThis.getVideoResolutionAxis = getVideoResolutionAxis;
    globalThis.getVideoResolutionScore = getVideoResolutionScore;
}
