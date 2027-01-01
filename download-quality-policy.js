'use strict';

const { getPlatformProviderPolicy } = require('./platform-provider-policy');

// Only advertise complete, already-muxed files. Unknown audio metadata is not
// enough to claim that a video format contains an audio stream.
function getQualityHeight(format) {
    const width = Number(format?.width || format?.providerReportedWidth || format?.reportedWidth || 0);
    const height = Number(format?.height || format?.providerReportedHeight || format?.reportedHeight || 0);
    const validWidth = Number.isInteger(width) && width >= 1 && width <= 7680;
    const validHeight = Number.isInteger(height) && height >= 1 && height <= 4320;
    // Width alone is never reported as height. The width-only tier is derived
    // conservatively in getQualityCategory and verified after the file is downloaded.
    if (validWidth && validHeight) return Math.min(width, height);
    if (validHeight) return height;
    return 0;
}
function getQualityCategory(format) {
    const width = Number(format?.width || format?.providerReportedWidth || format?.reportedWidth || 0);
    const height = Number(format?.height || format?.providerReportedHeight || format?.reportedHeight || 0);
    const validWidth = Number.isInteger(width) && width >= 1 && width <= 7680;
    const validHeight = Number.isInteger(height) && height >= 1 && height <= 4320;
    const metric = validWidth && validHeight ? Math.min(width, height) : (validHeight ? height : 0);
    if (metric >= 144 && metric <= 699) return 'standard';
    if (metric >= 700 && metric <= 1439) return 'hd';
    if (metric >= 1440 && metric <= 4320) return 'twoK';
    if (!validHeight && validWidth) {
        if (width >= 2560) return 'twoK';
        if (width >= 1080) return 'hd';
        if (width >= 144) return 'standard';
    }
    const label = [format?.quality, format?.qualityLabel, format?.resolution, format?.formatNote, format?.format_note, format?.label]
        .filter(Boolean).join(' ').trim().toLowerCase().replace(/[._-]+/g, ' ');
    const dimensions = label.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/);
    const numericHeight = label.match(/\b(\d{3,4})p(?:\d{2,3})?\b/);
    const labeledHeight = dimensions
        ? Math.min(Number(dimensions[1]), Number(dimensions[2]))
        : numericHeight ? Number(numericHeight[1]) : 0;
    if (labeledHeight >= 144 && labeledHeight <= 699) return 'standard';
    if (labeledHeight >= 700 && labeledHeight <= 1439) return 'hd';
    if (labeledHeight >= 1440 && labeledHeight <= 4320) return 'twoK';
    if (/\b(?:sd|standard|standard definition)\b/.test(label)) return 'standard';
    if (/\b(?:full\s*hd|fhd|hd)\b/.test(label)) return 'hd';
    if (/\b(?:2k|qhd|4k|uhd)\b/.test(label)) return 'twoK';
    return null;
}

function getQualityLabel(format, category = getQualityCategory(format)) {
    const width = Number(format?.width || format?.providerReportedWidth || format?.reportedWidth || 0);
    const height = Number(format?.height || format?.providerReportedHeight || format?.reportedHeight || 0);
    const hasWidth = Number.isInteger(width) && width > 0 && width <= 7680;
    const hasHeight = Number.isInteger(height) && height > 0 && height <= 4320;
    if (hasWidth || hasHeight) {
        if (hasWidth && hasHeight) {
            const dimension = Math.min(width, height);
            return dimension >= 2160 ? '4K' : dimension >= 1440 ? '2K' : dimension >= 1080 ? 'Full HD' : dimension >= 700 ? 'HD' : dimension >= 144 ? 'SD' : 'Calidad no verificada';
        }
        if (hasHeight) return height >= 2160 ? '4K' : height >= 1440 ? '2K' : height >= 1080 ? 'Full HD' : height >= 700 ? 'HD' : height >= 144 ? 'SD' : 'Calidad no verificada';
        // Width-only is intentionally conservative to avoid treating a landscape
        // width as if it were the video's short edge.
        return width >= 3840 ? '4K' : width >= 2560 ? '2K' : width >= 1920 ? 'Full HD' : width >= 1080 ? 'HD' : width >= 854 ? 'SD' : width >= 144 ? 'SD' : 'Calidad no verificada';
    }
    const label = [format?.qualityLabel, format?.quality, format?.resolution, format?.formatNote, format?.format_note, format?.label]
        .filter(Boolean).join(' ').trim();
    const dimensions = label.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/);
    const numericHeight = label.match(/\b(\d{3,4})p(?:\d{2,3})?\b/);
    const labeledHeight = dimensions
        ? Math.min(Number(dimensions[1]), Number(dimensions[2]))
        : numericHeight ? Number(numericHeight[1]) : 0;
    if (labeledHeight >= 2160 && labeledHeight <= 4320) return '4K';
    if (labeledHeight >= 1440 && labeledHeight < 2160) return '2K';
    if (labeledHeight >= 1080 && labeledHeight < 1440) return 'Full HD';
    if (labeledHeight >= 700 && labeledHeight < 1080) return 'HD';
    if (labeledHeight >= 144 && labeledHeight < 700) return 'SD';
    if (/\b(?:full\s*hd|fhd)\b/i.test(label)) return 'Full HD';
    if (/\b(?:uhd|4k)\b/i.test(label)) return '4K';
    if (/\b(?:qhd|2k)\b/i.test(label)) return '2K';
    if (/\bsd\b/i.test(label)) return 'SD';
    if (/\bhd\b/i.test(label)) return 'HD';
    return category === 'standard' ? 'SD' : category === 'hd' ? 'HD' : category === 'twoK' ? '2K' : category === 'unverified' ? 'Calidad no verificada' : 'NULL';
}

function hasEmbeddedAudio(format) {
    const codec = String(format?.acodec || format?.audioCodec || '').trim().toLowerCase();
    if (format?.hasAudio === false || codec === 'none') return false;
    if (format?.hasAudio === true) return true;
    return Boolean(codec && codec !== 'unknown');
}
function hasVideoTrack(format) {
    if (format?.videoEvidenceVerified === false) return false;
    if (format?.videoEvidenceVerified === true) return true;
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
        Boolean(getQualityCategory(format)) &&
        (format.qualityUnverified !== true || (getQualityHeight(format) === 0 && Boolean(getQualityCategory(format)))) &&
        format.metadataVerificationPending !== true &&
        hasVideoTrack(format) &&
        hasEmbeddedAudio(format);
}
function getQualitySortValue(format) {
    const dimension = getQualityHeight(format);
    if (dimension) return dimension;
    const width = Number(format?.width || format?.providerReportedWidth || format?.reportedWidth || 0);
    if (Number.isInteger(width) && width > 0) {
        if (width >= 3840) return 2160;
        if (width >= 2560) return 1440;
        if (width >= 1920) return 1080;
        if (width >= 1080) return 720;
        return 480;
    }
    const label = [format?.qualityLabel, format?.quality, format?.resolution, format?.formatNote, format?.format_note, format?.label].filter(Boolean).join(' ').toLowerCase();
    const dimensions = label.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/);
    if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2]));
    const numericHeight = label.match(/\b(\d{3,4})p(?:\d{2,3})?\b/);
    if (numericHeight) return Number(numericHeight[1]);
    if (/\b(?:uhd|4k)\b/.test(label)) return 2160;
    if (/\b(?:qhd|2k)\b/.test(label)) return 1440;
    if (/\b(?:full\s*hd|fhd)\b/.test(label)) return 1080;
    if (/\bhd\b/.test(label)) return 720;
    if (/\bsd\b/.test(label)) return 480;
    return 0;
}
function compareFormats(a, b, platform = '') {
    // La resolución siempre define la categoría; la plataforma solo decide
    // cómo desempatar variantes de la misma resolución.
    const heightDifference = getQualitySortValue(b) - getQualitySortValue(a);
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

// Every label uses its complete non-overlapping range. The selector publishes
// only one highest verified winner per label and withholds it if unresolved
// metadata could still reveal a higher candidate in that same range.
function getCandidateQualityHeight(format) {
    const actual = getQualityHeight(format);
    if (actual) return actual;
    const width = Number(format?.providerReportedWidth || format?.reportedWidth || format?.width || 0);
    let height = Number(format?.providerReportedHeight || format?.reportedHeight || format?.height || 0);
    if (!height) {
        const label = [format?.quality, format?.qualityLabel, format?.resolution, format?.formatNote, format?.format_note, format?.label]
            .filter(Boolean).join(' ');
        const dimensions = label.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
        const match = label.match(/\b(\d{3,4})p(?:\d{2,3})?\b/i);
        if (dimensions) height = Math.min(Number(dimensions[1]), Number(dimensions[2]));
        else if (match) height = Number(match[1]);
    }
    if (!Number.isInteger(height) || height < 1 || height > 4320) {
        return Number.isInteger(width) && width >= 1 && width <= 4320 ? width : 0;
    }
    return width > 0 ? Math.min(width, height) : height;
}
function isUnverifiedAudioVideoFormat(format) {
    if (!format || typeof format !== 'object' || !String(format.formatId || '') ||
        !hasVideoTrack(format) || format.hasAudio === true || format.hasAudio === false ||
        format.canCombineAudio === true || format.metadataVerificationPending === true) return false;
    const audioCodec = String(format.acodec || format.audioCodec || '').trim().toLowerCase();
    return !audioCodec || audioCodec === 'unknown';
}
function isNullQualityVideoFormat(format) {
    if (!format || typeof format !== 'object' || !String(format.formatId || '') ||
        !hasVideoTrack(format) || format.hasAudio === false ||
        (format.canCombineAudio === true && !hasEmbeddedAudio(format)) ||
        String(format.acodec || format.audioCodec || '').trim().toLowerCase() === 'none' ||
        format.metadataVerificationPending === true || getQualityCategory(format)) return false;
    const width = Number(format.width || format.providerReportedWidth || format.reportedWidth || 0);
    const height = Number(format.height || format.providerReportedHeight || format.reportedHeight || 0);
    const bitrate = Number(format.bitrateKbps || format.videoBitrateKbps || format.totalBitrateKbps || format.rateBps || 0);
    const label = [format.quality, format.qualityLabel, format.resolution, format.formatNote, format.format_note, format.label]
        .filter(Boolean).join(' ').trim();
    const hasDimensions = (Number.isFinite(width) && width > 0) || (Number.isFinite(height) && height > 0);
    const hasBitrate = Number.isFinite(bitrate) && bitrate > 0;
    const fps = Number(format.fps || format.frameRate || 0);
    const filesize = Number(format.filesize || format.reportedFilesize || format.filesizeBytes || 0);
    const codec = [format.vcodec, format.videoCodec, format.acodec, format.audioCodec]
        .map(value => String(value || '').trim().toLowerCase())
        .some(value => value && !['none', 'unknown', 'null'].includes(value));
    const dynamicRange = String(format.dynamicRange || format.dynamic_range || '').trim();
    const formatQuality = Number(format.formatQuality || format.qualityScore || 0);
    const hasQualityLabel = Boolean(label && !/^(?:0p|unknown|n\/a|null|not reported|undefined)$/i.test(label));
    return !hasDimensions && !hasBitrate && !(Number.isFinite(fps) && fps > 0) &&
        !(Number.isFinite(filesize) && filesize > 0) && !(Number.isFinite(formatQuality) && formatQuality > 0) &&
        !codec && !dynamicRange && !hasQualityLabel;
}
function isUnclassifiedQualityFormat(format) {
    if (!format || typeof format !== 'object' || !String(format.formatId || '') ||
        !hasVideoTrack(format) || format.hasAudio === false ||
        (format.canCombineAudio === true && !hasEmbeddedAudio(format)) ||
        format.metadataVerificationPending === true || getQualityCategory(format) ||
        isNullQualityVideoFormat(format)) return false;
    return true;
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
    const hasMuxedQualityInAnyCategory = muxed.some(format => Boolean(getQualityCategory(format)));
    // Separate tracks are a global last resort: use them only if no muxed
    // format can populate Standard, HD or Ultra. Never mix tracks to fill one
    // missing category while another category already has a muxed quality.
    const nullQuality = candidates.filter(isNullQualityVideoFormat);
    const unverifiedAudio = candidates.filter(isUnverifiedAudioVideoFormat);
    const unclassified = candidates.filter(isUnclassifiedQualityFormat);
    const selectable = hasMuxedQualityInAnyCategory ? muxed : candidates.filter(isMergeFallbackVideoFormat);
    const byId = new Map([...selectable, ...unverifiedAudio, ...unclassified, ...nullQuality].map(format => [String(format.formatId), format]));
    return [...byId.values()];
}
function isSelectableVideoFormat(format, allFormats = [format]) {
    return getSelectableVideoFormats(allFormats).some(candidate =>
        String(candidate.formatId) === String(format?.formatId));
}
function selectQualityCategories(formats, unresolvedCandidates = formats, platform = '') {
    const allCandidates = Array.isArray(unresolvedCandidates) ? unresolvedCandidates : [];
    const available = getSelectableVideoFormats(formats);
    const availableIds = new Set(available.map(format => String(format.formatId)));
    const unresolved = allCandidates.filter(format =>
        !availableIds.has(String(format.formatId)) && mayContainMuxedVideo(format));
    const definitions = [
        { key: 'standard', min: 144, max: 699 },
        { key: 'hd', min: 700, max: 1439 },
        { key: 'twoK', min: 1440, max: 4320 },
        { key: 'unverified', unverified: true },
        { key: 'null', nullQuality: true }
    ];
    const result = {};
    for (const definition of definitions) {
        // Exactly one deterministic winner per label: the highest verified
        // quality in the complete, non-overlapping range. No preferred subrange
        // may hide a higher valid candidate in the same label.
        const candidates = available.filter(format => definition.nullQuality
            ? isNullQualityVideoFormat(format)
            : definition.unverified
                ? isUnclassifiedQualityFormat(format)
                : getQualityCategory(format) === definition.key
        ).sort((a, b) => compareFormats(a, b, platform));
        const selected = candidates[0] || null;
        if (!selected) continue;

        const selectedHeight = getCandidateQualityHeight(selected);
        const unresolvedCouldBeatSelection = !definition.nullQuality && !definition.unverified && unresolved.some(candidate => {
            const candidateCategory = getQualityCategory(candidate);
            if (candidateCategory) {
                const candidateHeight = getCandidateQualityHeight(candidate);
                return candidateCategory === definition.key &&
                    (!candidateHeight || candidateHeight >= selectedHeight);
            }
            const height = getCandidateQualityHeight(candidate);
            if (!height) return true;
            return height >= definition.min && height <= definition.max && height >= selectedHeight;
        });
        if (unresolvedCouldBeatSelection) continue;

        result[definition.key] = {
            ...selected, qualityHeight: selectedHeight,
            qualityClass: definition.key,
            qualityLabel: getQualityLabel(selected, definition.key),
            category: definition.key, expanded: false
        };
    }
    return result;
}
function selectExactVideoFormat(formats, requestedHeight, requestedFormatId = '', platform = '') {
    const height = Number(requestedHeight);
    const token = String(requestedFormatId || '');
    if (!Number.isInteger(height) || height < 0 || height > 4320 || (height === 0 && !token)) {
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
    if (category === 'null') return isNullQualityVideoFormat(format);
    if (category === 'unverified') return isUnclassifiedQualityFormat(format);
    if (category === 'standard' || category === 'hd' || category === 'twoK') return getQualityCategory(format) === category;
    return false;
}

module.exports = {
    getQualityHeight, getQualityCategory, getQualityLabel, isNullQualityVideoFormat, isUnverifiedAudioVideoFormat, isUnclassifiedQualityFormat,
    hasEmbeddedAudio, isAdvertisableVideoFormat,
    isMergeFallbackVideoFormat, mayContainMuxedVideo, getSelectableVideoFormats, isSelectableVideoFormat,
    selectExactVideoFormat, selectQualityCategories, isFormatInQualityCategory
};
