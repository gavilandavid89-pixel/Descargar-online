'use strict';

function videoFormatFingerprint(value) {
    if (Array.isArray(value)) return '[' + value.map(videoFormatFingerprint).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value)
            .filter(k => k !== 'formatId')
            .sort()
            .map(k => JSON.stringify(k) + ':' + videoFormatFingerprint(value[k]))
            .join(',') + '}';
    }
    return JSON.stringify(value);
}

function deduplicateVideoFormats(formats) {
    const seen = new Set();
    return (Array.isArray(formats) ? formats : []).filter(format => {
        const fingerprint = videoFormatFingerprint(format);
        if (seen.has(fingerprint)) return false;
        seen.add(fingerprint);
        return true;
    });
}

function getVideoVariantRecommendations(formats, platform = '') {
    const platformKey = String(platform || '').toLowerCase();
    if (platformKey !== 'facebook' && platformKey !== 'instagram') return new Map();

    const groups = new Map();
    (Array.isArray(formats) ? formats : []).forEach((format, index) => {
        const width = Number(format?.width || 0);
        const height = Number(format?.height || 0);
        // No se comparan etiquetas p ni orientaciones: se exigen dimensiones físicas exactas.
        if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) return;

        const key = [
            width, height, format?.hasAudio, format?.canCombineAudio,
            String(format?.vcodec || format?.videoCodec || '').toLowerCase(),
            String(format?.acodec || format?.audioCodec || '').toLowerCase(),
            String(format?.ext || '').toLowerCase(),
            String(format?.dynamicRange || '').toLowerCase()
        ].join('|');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ format, index });
    });

    const getVideoRate = item => {
        const format = item.format;
        const explicitRate = Number(format.videoRateBps || 0);
        const kbps = Number(format.videoBitrateKbps || 0);
        if (explicitRate > 0) return explicitRate;
        if (kbps > 0) return kbps * 1000;
        return format.rateScope === 'video' ? Number(format.rateBps || 0) : 0;
    };
    const getTotalRate = item => {
        const format = item.format;
        const explicitRate = Number(format.totalRateBps || 0);
        return explicitRate > 0
            ? explicitRate
            : (format.rateScope === 'total' ? Number(format.rateBps || 0) : 0);
    };
    const getAudioRate = item => {
        const format = item.format;
        const explicitRate = Number(format.audioRateBps || 0);
        const kbps = Number(format.audioBitrateKbps || 0);
        return explicitRate > 0 ? explicitRate : (kbps > 0 ? kbps * 1000 : 0);
    };

    const recommendations = new Map();
    for (const group of groups.values()) {
        if (group.length < 2) continue;

        // Nunca se interpreta un dato ausente como cero ni como peor calidad.
        const allVideoRatesKnown = group.every(item => getVideoRate(item) > 0);
        const allTotalRatesKnown = group.every(item => getTotalRate(item) > 0);
        const allAudioRatesKnown = group.every(item => getAudioRate(item) > 0);
        const allFpsKnown = group.every(item => Number(item.format.fps || 0) > 0);
        const rateMode = allVideoRatesKnown ? 'video' : (allTotalRatesKnown ? 'total' : 'none');

        const ranked = group.map(item => ({
            ...item,
            videoRate: rateMode === 'video' ? getVideoRate(item) : 0,
            totalRate: rateMode === 'total' ? getTotalRate(item) : 0,
            audioRate: allAudioRatesKnown ? getAudioRate(item) : 0,
            fps: allFpsKnown ? Number(item.format.fps) : 0
        })).sort((a, b) =>
            (b.videoRate + b.totalRate) - (a.videoRate + a.totalRate) ||
            b.audioRate - a.audioRate ||
            b.fps - a.fps
        );

        const best = ranked[0];
        const second = ranked[1];
        if (best.videoRate === second.videoRate &&
            best.totalRate === second.totalRate &&
            best.audioRate === second.audioRate &&
            best.fps === second.fps) continue;

        const reason = best.videoRate !== second.videoRate || best.totalRate !== second.totalRate
            ? 'bitrate'
            : (best.audioRate !== second.audioRate ? 'audio' : 'fps');
        recommendations.set(best.index, reason);
    }
    return recommendations;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { deduplicateVideoFormats, getVideoVariantRecommendations };
}
if (typeof globalThis !== 'undefined') {
    globalThis.deduplicateVideoFormats = deduplicateVideoFormats;
    globalThis.getVideoVariantRecommendations = getVideoVariantRecommendations;
}
