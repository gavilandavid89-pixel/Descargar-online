'use strict';

function positiveDimension(value, maximum) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= maximum ? dimension : 0;
}

function getQualityTier(value) {
    const label = String(value || '');
    const match = label.match(/\b(\d{3,4})p(?:\d{1,3}(?:fps)?)?\b/i);
    if (match) return Number(match[1]);
    if (/\b4k\b/i.test(label)) return 2160;
    return 0;
}

function getVideoDimensions(format = {}, platform = '') {
    const quality = String(format.quality || format.resolution || format.formatNote || '').trim();
    if (String(platform).toLowerCase() !== 'youtube') {
        // Mantiene la lectura original de W/H para las demás plataformas.
        const width = Number(format.width || 0);
        const height = Number(format.height || 0);
        return {
            width: Number.isFinite(width) && width > 0 ? width : 0,
            height: Number.isFinite(height) && height > 0 ? height : 0,
            quality
        };
    }

    const dimensionText = [format.quality, format.resolution, format.formatNote]
        .map(value => String(value || ''))
        .find(value => {
            const dimensions = /(\d{3,5})\s*[x×]\s*(\d{3,5})/i.exec(value);
            if (!dimensions) return false;
            const width = positiveDimension(dimensions[1], 7680);
            const height = positiveDimension(dimensions[2], 7680);
            return width > 0 && height > 0 && width * height <= 7680 * 4320;
        }) || quality;
    const match = dimensionText.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    const explicitWidth = positiveDimension(format.width, 7680) || positiveDimension(format.providerReportedWidth, 7680);
    const explicitHeight = positiveDimension(format.height, 7680) || positiveDimension(format.providerReportedHeight, 7680);
    const parsedWidth = match ? positiveDimension(match[1], 7680) : 0;
    const parsedHeight = match ? positiveDimension(match[2], 7680) : 0;
    const explicitPairValid = !(explicitWidth > 0 && explicitHeight > 0) || explicitWidth * explicitHeight <= 7680 * 4320;
    const parsedPairValid = !(parsedWidth > 0 && parsedHeight > 0) || parsedWidth * parsedHeight <= 7680 * 4320;
    const dimensionsAgree = (!explicitWidth || !parsedWidth || explicitWidth === parsedWidth) &&
        (!explicitHeight || !parsedHeight || explicitHeight === parsedHeight) && parsedPairValid;
    return {
        width: explicitPairValid ? (explicitWidth || (dimensionsAgree ? parsedWidth : 0)) : 0,
        height: explicitPairValid ? (explicitHeight || (dimensionsAgree ? parsedHeight : 0)) : 0,
        quality
    };
}

function getYoutubeResolutionAxis(format = {}) {
    const { width, height } = getVideoDimensions(format, 'youtube');
    if (width > 0 && height > 0) return width < height ? 'W' : 'H';
    if (width > 0) return 'W';
    if (height > 0) return 'H';
    return '';
}

function getVideoResolutionAxis(format = {}, platform = '') {
    if (String(platform).toLowerCase() !== 'youtube') return '';
    const { width, height } = getVideoDimensions(format, platform);
    if (width > 0 && height > 0) return '';
    return width > 0 || height > 0 ? (width > 0 ? 'W' : 'H') : '';
}

function getVideoResolutionScore(format = {}, platform = '') {
    const { width, height, quality } = getVideoDimensions(format, platform);
    if (String(platform).toLowerCase() === 'youtube') {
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
            const tier = getQualityTier(quality);
            if (dimensions) {
                const dimensionWidth = positiveDimension(dimensions[1], 7680);
                const dimensionHeight = positiveDimension(dimensions[2], 7680);
                resolution = dimensionWidth > 0 && dimensionHeight > 0 && dimensionWidth * dimensionHeight <= 7680 * 4320
                    ? Math.min(dimensionWidth, dimensionHeight)
                    : 0;
            } else {
                resolution = tier;
            }
        }
        return resolution > 0 ? resolution ** 2 : 0;
    }

    // No-YouTube: conserva el orden anterior por área de píxeles.
    if (width > 0 && height > 0) return width * height;
    const dimensions = quality.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
    const tier = quality.match(/\b(\d{3,4})p\b/i);
    if (dimensions) return Number(dimensions[1]) * Number(dimensions[2]);
    if (tier) return Number(tier[1]) ** 2;
    return Math.max(width, height);
}

function sortVideoFormatsByQuality(formats, platform = '') {
    const ordered = Array.isArray(formats) ? formats.slice() : [];
    const platformKey = String(platform).toLowerCase();
    // Facebook e Instagram conservan el orden de prioridad entregado por yt-dlp.
    // No se vuelve a ordenar por dimensiones, bitrate, FPS ni tamaño.
    if (platformKey === 'facebook' || platformKey === 'instagram') return ordered;
    if (platformKey === 'tiktok') {
        const providerOrdered = ordered.length > 0 && ordered.every(format => Number.isInteger(format?.providerIndex));
        if (providerOrdered) return ordered.sort((a, b) => b.providerIndex - a.providerIndex);
        return ordered;
    }
    const resolutionScore = format => getVideoResolutionScore(format, platform);
    const videoRate = format => {
        const directKbps = Number(format.videoBitrateKbps || format.bitrateKbps || 0);
        if (directKbps > 0) return directKbps;
        const publicBps = Number(format.rateBps || 0);
        return publicBps > 0 ? publicBps / 1000 : 0;
    };
    return ordered.sort((a, b) =>
        resolutionScore(b) - resolutionScore(a) ||
        videoRate(b) - videoRate(a) ||
        Number(b.totalBitrateKbps || 0) - Number(a.totalBitrateKbps || 0) ||
        Number(b.fps || 0) - Number(a.fps || 0) ||
        Number(b.filesize || 0) - Number(a.filesize || 0)
    );
}

function getVideoResolutionLabel(format = {}, platform = '') {
    const { width, height, quality } = getVideoDimensions(format, platform);
    if (String(platform).toLowerCase() === 'youtube') {
        const axis = getYoutubeResolutionAxis(format);
        if (axis === 'W' && width > 0) return width + 'p';
        if (axis === 'H' && height > 0) return height + 'p';
        const tier = getQualityTier(quality);
        return tier ? tier + 'p' : quality;
    }

    // Otras plataformas conservan su etiqueta previa y su normalización anterior.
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
    module.exports = { getVideoResolutionLabel, getVideoResolutionAxis, getVideoResolutionScore, getQualityTier, sortVideoFormatsByQuality };
}
if (typeof globalThis !== 'undefined') {
    globalThis.getVideoResolutionLabel = getVideoResolutionLabel;
    globalThis.getVideoResolutionAxis = getVideoResolutionAxis;
    globalThis.getVideoResolutionScore = getVideoResolutionScore;
    globalThis.getQualityTier = getQualityTier;
    globalThis.sortVideoFormatsByQuality = sortVideoFormatsByQuality;
}
