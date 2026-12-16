'use strict';

// Video availability is independent from audio availability. Explicitly silent
// formats remain selectable; the final file is validated for video and exact height.
// Audio presence is reported separately and is never fabricated or required.
function isAdvertisableVideoFormat(format, platform = '') {
    if (!format || typeof format !== 'object') return false;
    const height = Number(format.height);
    const formatId = String(format.formatId || '');
    const isYoutube = String(platform).toLowerCase() === 'youtube';
    const width = Number(format.width || format.detectedWidth || 0);
    const maxHeight = isYoutube ? 7680 : 4320;
    const withinYoutubePixelBudget = !isYoutube || (height <= 4320
        ? (width <= 0 || width * height <= 7680 * 4320)
        : (Number.isInteger(width) && width > 0 && width * height <= 7680 * 4320));
    const verifiedTier = Number.isInteger(height) && height > 0 && height <= maxHeight && withinYoutubePixelBudget;
    const explicitlyUnverifiedProviderTier = height === 0 && format.qualityUnverified === true &&
        formatId.startsWith('gendownload-');
    return formatId.length > 0 && (verifiedTier || explicitlyUnverifiedProviderTier);
}

function selectExactVideoFormat(formats, requestedHeight, requestedFormatId = '', platform = '') {
    const height = Number(requestedHeight);
    const token = String(requestedFormatId || '');
    if (height === 0 && token) {
        const unverified = (Array.isArray(formats) ? formats : []).find(format =>
            isAdvertisableVideoFormat(format, platform) &&
            format.qualityUnverified === true &&
            Number(format.height) === 0 &&
            String(format.formatId) === token
        );
        if (!unverified) {
            const error = new Error('La pista sin resolución declarada ya no está disponible. Vuelve a analizar el enlace.');
            error.code = 'SELECTED_FORMAT_UNAVAILABLE';
            throw error;
        }
        return unverified;
    }
    if (!Number.isInteger(height) || height < 1 || height > (String(platform).toLowerCase() === 'youtube' ? 7680 : 4320)) {
        const error = new TypeError('La resolución solicitada no es válida.');
        error.code = 'INVALID_REQUESTED_QUALITY';
        throw error;
    }

    const available = (Array.isArray(formats) ? formats : []).filter(format => isAdvertisableVideoFormat(format, platform));
    let selected = null;

    if (token) {
        selected = available.find(format =>
            String(format.formatId) === token && Number(format.height) === height
        ) || null;
        if (!selected) {
            const error = new Error('La pista seleccionada ya no está disponible con esa calidad. No se sustituirá por otra.');
            error.code = 'SELECTED_FORMAT_UNAVAILABLE';
            throw error;
        }
        return selected;
    }

    const compareBitrate = (a, b) => platform === 'instagram'
        ? Number(b.videoBitrateKbps || b.bitrateKbps || 0) - Number(a.videoBitrateKbps || a.bitrateKbps || 0)
        : Number(b.bitrateKbps || 0) - Number(a.bitrateKbps || 0);

    selected = available
        .filter(format => Number(format.height) === height)
        .sort(compareBitrate)[0] || null;

    if (!selected) {
        const error = new Error('No hay una pista descargable en la calidad seleccionada. No se sustituirá automáticamente por una resolución inferior.');
        error.code = 'EXACT_QUALITY_UNAVAILABLE';
        throw error;
    }
    return selected;
}

module.exports = { isAdvertisableVideoFormat, selectExactVideoFormat };
