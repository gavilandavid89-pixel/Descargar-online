'use strict';

const QUALITY_IDS = ['360p', '540p', '720p', '1080p'];

function parseTikTokUrlKey(urlKey) {
    const match = String(urlKey || '').match(/v[^_]+_(?<codec>[^_]+)_(?<resolution>\d+p)_(?<bitrate>\d+)/i);
    if (!match?.groups) return null;
    const codec = match.groups.codec.toLowerCase();
    return {
        codec: codec === 'bytevc1' ? 'h265' : codec,
        resolution: match.groups.resolution,
        qualityRank: QUALITY_IDS.indexOf(match.groups.resolution),
        bitrateKbps: Number(match.groups.bitrate) / 1000
    };
}

function getTikTokVariantDimensions(candidate, video, parsedKey) {
    // yt-dlp's web extractor derives dimensions from UrlKey + the base video ratio.
    if (parsedKey?.resolution) {
        let dimension = Number.parseInt(parsedKey.resolution, 10);
        if (!Number.isInteger(dimension) || dimension <= 0 || dimension > 4320) return null;
        if (dimension === 540) dimension = 576;
        const baseWidth = Number(video?.width || 0), baseHeight = Number(video?.height || 0);
        const ratio = baseWidth > 0 && baseHeight > 0 ? baseWidth / baseHeight : 0.5625;
        if (ratio < 1) {
            const height = Math.floor(dimension / ratio);
            return { width: dimension, height: height - (height % 2) };
        }
        const width = Math.ceil(dimension * ratio);
        return { width: width + (width % 2), height: dimension };
    }
    const directWidth = Number(candidate?.Width || candidate?.width || 0);
    const directHeight = Number(candidate?.Height || candidate?.height || 0);
    if (Number.isInteger(directWidth) && directWidth > 0 && Number.isInteger(directHeight) &&
        directHeight > 0 && directWidth <= 7680 && directHeight <= 7680) {
        return { width: directWidth, height: directHeight };
    }
    const name = String(candidate?.GearName || candidate?.gearName || '').match(/(4320|2160|1440|1080|960|720|540|480|360|240|144)p?/i)?.[0];
    let dimension = Number.parseInt(String(name || '').replace(/p$/i, ''), 10);
    if (!Number.isInteger(dimension) || dimension <= 0 || dimension > 4320) {
        const fallbackHeight = Number(video?.height || 0), fallbackWidth = Number(video?.width || 0);
        return Number.isInteger(fallbackHeight) && fallbackHeight > 0 && fallbackHeight <= 4320
            ? { width: Number.isInteger(fallbackWidth) && fallbackWidth > 0 ? fallbackWidth : 0, height: fallbackHeight }
            : null;
    }
    if (dimension === 540) dimension = 576;
    const baseWidth = Number(video?.width || 0), baseHeight = Number(video?.height || 0);
    const ratio = baseWidth > 0 && baseHeight > 0 ? baseWidth / baseHeight : 0.5625;
    if (ratio < 1) {
        const height = Math.floor(dimension / ratio);
        return { width: dimension, height: height - (height % 2) };
    }
    const width = Math.ceil(dimension * ratio);
    return { width: width + (width % 2), height: dimension };
}

function getTikTokCodecPriority(codec) {
    return ({ av01: 9, 'vp9.2': 8, vp9: 7, h265: 6, h264: 5, vp8: 4, h263: 3, theora: 2 })[String(codec || '').toLowerCase()] ?? -1;
}

function compareTikTokFallbackPriority(a, b) {
    // Web extractor uses yt-dlp's default order; these are the available fields.
    return Number(a.qualityRank ?? -1) - Number(b.qualityRank ?? -1) ||
        Math.min(Number(a.width || 0), Number(a.height || 0)) - Math.min(Number(b.width || 0), Number(b.height || 0)) ||
        Number(a.fps || 0) - Number(b.fps || 0) ||
        Number(a.codecPriority ?? -1) - Number(b.codecPriority ?? -1) ||
        Number(a.filesize || 0) - Number(b.filesize || 0) ||
        Number(a.bitrateKbps || 0) - Number(b.bitrateKbps || 0) ||
        Number(a.sourceIndex || 0) - Number(b.sourceIndex || 0);
}

function sortTikTokFallbackFormats(formats) {
    return (Array.isArray(formats) ? formats : []).slice()
        .sort((a, b) => compareTikTokFallbackPriority(b, a));
}

module.exports = {
    parseTikTokUrlKey,
    getTikTokVariantDimensions,
    getTikTokCodecPriority,
    compareTikTokFallbackPriority,
    sortTikTokFallbackFormats
};
