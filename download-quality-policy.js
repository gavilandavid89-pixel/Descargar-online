'use strict';

// Hide only formats explicitly known to be silent with no separate audio track.
// Unknown audio metadata is allowed, but the completed file must pass FFprobe audio validation.
function isAdvertisableVideoFormat(format) {
    if (!format || typeof format !== 'object') return false;
    const height = Number(format.height);
    const formatId = String(format.formatId || '');
    return Number.isInteger(height) && height > 0 && height <= 4320 &&
        formatId.length > 0 &&
        !(format.hasAudio === false && format.canCombineAudio !== true);
}

function selectExactVideoFormat(formats, requestedHeight, requestedFormatId = '', platform = '') {
    const height = Number(requestedHeight);
    if (!Number.isInteger(height) || height < 1 || height > 4320) {
        const error = new TypeError('La resolución solicitada no es válida.');
        error.code = 'INVALID_REQUESTED_QUALITY';
        throw error;
    }

    const available = (Array.isArray(formats) ? formats : []).filter(isAdvertisableVideoFormat);
    const token = String(requestedFormatId || '');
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
