'use strict';

const { getPlatformProviderPolicy } = require('./platform-provider-policy');

// Only advertise complete, already-muxed files. Unknown audio metadata is not
// enough to claim that a video format contains an audio stream.
function getQualityHeight(format) {
    const width = Number(format?.width || 0);
    const height = Number(format?.height || 0);
    if (!Number.isInteger(height) || height < 1 || height > 4320) return 0;
    if (Number.isInteger(width) && width > 0 && width <= 7680) return Math.min(width, height);
    return height;
}
function hasEmbeddedAudio(format) {
    const codec = String(format?.acodec || format?.audioCodec || '').trim().toLowerCase();
    if (format?.hasAudio === false || codec === 'none') return false;
    if (format?.hasAudio === true) return true;
    return Boolean(codec && codec !== 'unknown');
}
function hasVideoTrack(format) {
    if (format?.videoEvidenceVerified === false) return false;
    const codec = String(format?.vcodec || format?.videoCodec || '').trim().toLowerCase();
    if (codec === 'none') return false;
    if (Boolean(codec && codec !== 'unknown')) return true;
    if (String(format?.type || format?.kind || '').toLowerCase() === 'video') return true;
    if (/^(?:gendownload-(?!audio-)|cobalt-direct|tiktok-direct-)/.test(String(format?.formatId || ''))) return true;
    return Number(format?.width || 0) > 0 && Number(format?.height || 0) > 0;
}
function isAdvertisableVideoFormat(format) {
    if (!format || typeof format !== 'object') return false;
    return Boolean(String(format.formatId || '')) &&
        getQualityHeight(format) >= 144 &&
        format.qualityUnverified !== true &&
        format.metadataVerificationPending !== true &&
        hasVideoTrack(format) &&
        hasEmbeddedAudio(format);
}
function compareFormats(a, b, platform = '') {
    // La resolución siempre define la categoría; la plataforma solo decide
    // cómo desempatar variantes de la misma resolución.
    const heightDifference = getQualityHeight(b) - getQualityHeight(a);
    if (heightDifference) return heightDifference;
    const policy = getPlatformProviderPolicy(platform);
    const bitrateOf = format => {
        const internal = Number(format.bitrateKbps || format.videoBitrateKbps || 0);
        if (internal > 0) return internal;
        const publicRate = Number(format.rateBps || 0);
        return publicRate > 0 ? publicRate / 1000 : 0;
    };
    const providerIndexOf = format => format.providerIndex != null && Number.isFinite(Number(format.providerIndex)) ? Number(format.providerIndex) : Number.MAX_SAFE_INTEGER;
    const providerOrderDifference = providerIndexOf(a) - providerIndexOf(b);
    if (policy.formatTieBreak === 'provider-order' && providerOrderDifference) return providerOrderDifference;
    if (policy.formatTieBreak === 'video-bitrate') {
        const videoDifference = Number(b.videoBitrateKbps || 0) - Number(a.videoBitrateKbps || 0);
        if (videoDifference) return videoDifference;
        const totalDifference = Number(b.totalBitrateKbps || 0) - Number(a.totalBitrateKbps || 0);
        if (totalDifference) return totalDifference;
        if (providerOrderDifference) return providerOrderDifference;
    }
    const bitrateDifference = bitrateOf(b) - bitrateOf(a);
    if (bitrateDifference) return bitrateDifference;
    return String(a.formatId || '').localeCompare(String(b.formatId || ''));
}

// Main ranges are preferred. Expansion is upward only and only when that
// category has no muxed format in its main range. Ranges never overlap.
function getCandidateQualityHeight(format) {
    const actual = getQualityHeight(format);
    if (actual) return actual;
    const width = Number(format?.providerReportedWidth || format?.reportedWidth || 0);
    let height = Number(format?.providerReportedHeight || format?.reportedHeight || 0);
    if (!height) {
        const label = String(format?.quality || format?.resolution || format?.formatNote || '');
        const match = label.match(/(\d{3,4})p/i);
        const dimensions = label.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
        if (match) height = Number(match[1]);
        else if (dimensions) height = Math.min(Number(dimensions[1]), Number(dimensions[2]));
    }
    if (!Number.isInteger(height) || height < 1 || height > 4320) return 0;
    return width > 0 ? Math.min(width, height) : height;
}
function isKnownVideoOnly(format) {
    const codec = String(format?.acodec || format?.audioCodec || '').trim().toLowerCase();
    return format?.hasAudio === false || codec === 'none';
}
function mayContainMuxedVideo(format) {
    return hasVideoTrack(format) && !isKnownVideoOnly(format) && !isAdvertisableVideoFormat(format);
}
function isMergeFallbackVideoFormat(format) {
    return Boolean(format && typeof format === 'object' &&
        String(format.formatId || '') &&
        getQualityHeight(format) >= 144 &&
        format.qualityUnverified !== true &&
        format.metadataVerificationPending !== true &&
        hasVideoTrack(format) &&
        format.hasAudio === false &&
        String(format.acodec || '').trim().toLowerCase() === 'none' &&
        format.canCombineAudio === true);
}
function getSelectableVideoFormats(formats) {
    const candidates = Array.isArray(formats) ? formats : [];
    const muxed = candidates.filter(isAdvertisableVideoFormat);
    const hasMuxedQualityInAnyCategory = muxed.some(format => {
        const height = getQualityHeight(format);
        return (height >= 144 && height <= 680) ||
            (height >= 720 && height <= 1260) ||
            (height >= 1440 && height <= 4320);
    });
    // Separate tracks are a global last resort: use them only if no muxed
    // format can populate Standard, HD or 2K. Never mix tracks to fill one
    // missing category while another category already has a muxed quality.
    return hasMuxedQualityInAnyCategory ? muxed : candidates.filter(isMergeFallbackVideoFormat);
}
function isSelectableVideoFormat(format, allFormats = [format]) {
    return getSelectableVideoFormats(allFormats).some(candidate =>
        String(candidate.formatId) === String(format?.formatId));
}
function selectQualityCategories(formats, unresolvedCandidates = formats, platform = '') {
    const allCandidates = Array.isArray(unresolvedCandidates) ? unresolvedCandidates : [];
    const available = getSelectableVideoFormats(formats);
    const unresolved = allCandidates.filter(mayContainMuxedVideo);
    const definitions = [
        { key: 'standard', min: 144, max: 480, fallbackMin: 481, fallbackMax: 680 },
        { key: 'hd', min: 720, max: 1080, fallbackMin: 1081, fallbackMax: 1260 },
        { key: 'twoK', min: 1440, max: 4320 }
    ];
    const result = {};
    for (const definition of definitions) {
        const main = available.filter(format => {
            const height = getQualityHeight(format);
            return height >= definition.min && height <= definition.max;
        }).sort((a, b) => compareFormats(a, b, platform));
        let selected = main[0] || null;
        let expanded = false;
        let selectedRange = selected ? 'main' : '';
        if (!selected && Number.isInteger(definition.fallbackMin)) {
            const fallback = available.filter(format => {
                const height = getQualityHeight(format);
                return height >= definition.fallbackMin && height <= definition.fallbackMax;
            }).sort((a, b) => compareFormats(a, b, platform));
            selected = fallback[0] || null;
            expanded = Boolean(selected);
            selectedRange = selected ? 'fallback' : '';
        }
        if (!selected) continue;

        const selectedHeight = getQualityHeight(selected);
        const unresolvedCouldBeatSelection = unresolved.some(candidate => {
            const height = getCandidateQualityHeight(candidate);
            if (!height) return true;
            if (definition.key === 'twoK') return height >= 1440 && height >= selectedHeight;
            if (selectedRange === 'main') {
                return height >= definition.min && height <= definition.max && height >= selectedHeight;
            }
            if (height >= definition.min && height <= definition.max) return true;
            return height >= definition.fallbackMin && height <= definition.fallbackMax && height >= selectedHeight;
        });
        if (unresolvedCouldBeatSelection) continue;

        result[definition.key] = {
            ...selected, qualityHeight: selectedHeight,
            category: definition.key, expanded
        };
    }
    return result;
}
function selectExactVideoFormat(formats, requestedHeight, requestedFormatId = '', platform = '') {
    const height = Number(requestedHeight);
    const token = String(requestedFormatId || '');
    if (!Number.isInteger(height) || height < 1 || height > 4320) {
        const error = new TypeError('La resolución solicitada no es válida.');
        error.code = 'INVALID_REQUESTED_QUALITY';
        throw error;
    }
    const available = getSelectableVideoFormats(formats);
    if (token) {
        const selected = available.find(format =>
            String(format.formatId) === token && Number(format.height) === height
        ) || null;
        if (!selected) {
            const error = new Error('La pista seleccionada ya no está disponible o no contiene audio integrado.');
            error.code = 'SELECTED_FORMAT_UNAVAILABLE';
            throw error;
        }
        return selected;
    }
    const selected = available.filter(format => Number(format.height) === height)
        .sort((a, b) => compareFormats(a, b, platform))[0] || null;
    if (!selected) {
        const error = new Error('No hay un archivo combinado disponible en la calidad solicitada.');
        error.code = 'EXACT_QUALITY_UNAVAILABLE';
        throw error;
    }
    return selected;
}
function isFormatInQualityCategory(format, category, allFormats = [format]) {
    if (!isSelectableVideoFormat(format, allFormats)) return false;
    const height = getQualityHeight(format);
    if (category === 'standard') return height >= 144 && height <= 680;
    if (category === 'hd') return height >= 720 && height <= 1260;
    if (category === 'twoK') return height >= 1440 && height <= 4320;
    return false;
}

module.exports = {
    getQualityHeight, hasEmbeddedAudio, isAdvertisableVideoFormat,
    isMergeFallbackVideoFormat, mayContainMuxedVideo, getSelectableVideoFormats, isSelectableVideoFormat,
    selectExactVideoFormat, selectQualityCategories, isFormatInQualityCategory
};
