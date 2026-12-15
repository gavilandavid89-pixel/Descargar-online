'use strict';

function positiveDimension(value, maximum) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= maximum ? dimension : 0;
}

function getQualityTier(value) {\n    const match = String(value || '').match(/\\b(\\d{3,4})p(?:\\d{1,3}(?:fps)?)?\\b/i);\n    return match ? Number(match[1]) : 0;\n}\n\nfunction getVideoDimensions(format = {}) {
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();
    const match = quality.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    const explicitWidth = positiveDimension(format.width, 7680) || positiveDimension(format.providerReportedWidth, 7680);
    const explicitHeight = positiveDimension(format.height, 4320) || positiveDimension(format.providerReportedHeight, 4320);
    const parsedWidth = match ? positiveDimension(match[1], 7680) : 0;
    const parsedHeight = match ? positiveDimension(match[2], 4320) : 0;
    const dimensionsAgree = (!explicitWidth || !parsedWidth || explicitWidth === parsedWidth) &&
        (!explicitHeight || !parsedHeight || explicitHeight === parsedHeight);
    return {
        width: explicitWidth || (dimensionsAgree ? parsedWidth : 0),
        height: explicitHeight || (dimensionsAgree ? parsedHeight : 0),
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
    const isYoutube = String(platform).toLowerCase() === 'youtube';
    let resolutionScore = 0;

    if (isYoutube) {
        // YouTube ordena por el eje que define la categoría visible:
        // H en horizontal, W en vertical; con un solo eje usa el disponible.
        let resolution = 0;
        if (width > 0 && height > 0) {
            const axis = getYoutubeResolutionAxis(format);
            resolution = axis === 'W' ? width : height;
        } else if (width > 0) {
            resolution = width;
        } else if (height > 0) {
            resolution = height;
        } else {
            const dimensions = quality.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
            const tier = quality.match(/\b(\d{3,4})p\b/i);
            resolution = dimensions
                ? Math.min(Number(dimensions[1]), Number(dimensions[2]))
                : (tier ? Number(tier[1]) : 0);
        }
        resolutionScore = resolution > 0 ? resolution ** 2 : 0;
    } else {
        // No-YouTube: conserva exactamente el orden anterior por área de píxeles.
        if (width > 0 && height > 0) {
            resolutionScore = width * height;
        } else {
            const dimensions = quality.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
            const tier = quality.match(/\b(\d{3,4})p\b/i);
            if (dimensions) resolutionScore = Number(dimensions[1]) * Number(dimensions[2]);
            else if (tier) resolutionScore = Number(tier[1]) ** 2;
            else resolutionScore = Math.max(width, height);
        }
    }

    return resolutionScore;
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
    module.exports = { getVideoResolutionLabel, getVideoResolutionAxis, getVideoResolutionScore, getQualityTier };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
    globalThis.getVideoResolutionAxis = getVideoResolutionAxis;
    globalThis.getVideoResolutionScore = getVideoResolutionScore;\n    globalThis.getQualityTier = getQualityTier;
}
