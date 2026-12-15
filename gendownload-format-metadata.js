'use strict';

function positiveDimension(value, maximum) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= maximum ? dimension : 0;
}

function firstDimension(format, keys, maximum) {
    for (const key of keys) {
        const dimension = positiveDimension(format?.[key], maximum);
        if (dimension > 0) return dimension;
    }
    return 0;
}

function getGenDownloadReportedDimensions(format = {}, platform = '') {
    const isYoutube = String(platform).toLowerCase() === 'youtube';
    const label = String(format.label || format.quality || format.resolution || format.format_note || format.format || '');
    const dimensionLabel = [format.label, format.quality, format.resolution, format.format_note, format.format]
        .map(value => String(value || ''))
        .find(value => {
            const dimensions = /(\d{3,5})\s*[x×]\s*(\d{3,5})/i.exec(value);
            if (!dimensions) return false;
            const width = positiveDimension(dimensions[1], 7680);
            const height = positiveDimension(dimensions[2], isYoutube ? 7680 : 4320);
            return width > 0 && height > 0 && (!isYoutube || width * height <= 7680 * 4320);
        }) || '';
    const match = dimensionLabel.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    const explicitWidth = firstDimension(format, ['width', 'resolutionWidth', 'videoWidth'], 7680);
    const explicitHeight = firstDimension(format, ['height', 'resolutionHeight', 'videoHeight'], isYoutube ? 7680 : 4320);
    const parsedWidth = match ? positiveDimension(match[1], 7680) : 0;
    const parsedHeight = match ? positiveDimension(match[2], isYoutube ? 7680 : 4320) : 0;

    if (!isYoutube) {
        // Legacy parsing for other GenDownload fallbacks remains unchanged.
        const legacyDimensions = label.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
        const legacyWidth = legacyDimensions ? positiveDimension(legacyDimensions[1], 7680) : 0;
        const legacyHeight = legacyDimensions ? positiveDimension(legacyDimensions[2], 4320) : 0;
        const tier = /(\d{3,4})\s*p\b/i.exec(label);
        const heightFromLabel = /\b4k\b/i.test(label) ? 2160 : (/\b2k\b/i.test(label) ? 1440 : (tier ? Number(tier[1]) : 0));
        return {
            width: explicitWidth || legacyWidth,
            height: explicitHeight || legacyHeight || heightFromLabel
        };
    }

    // For YouTube, a "1080p" tier is not a physical H dimension.
    const explicitPairValid = !(explicitWidth > 0 && explicitHeight > 0) || explicitWidth * explicitHeight <= 7680 * 4320;
    const parsedPairValid = !(parsedWidth > 0 && parsedHeight > 0) || parsedWidth * parsedHeight <= 7680 * 4320;
    const dimensionsAgree = (!explicitWidth || !parsedWidth || explicitWidth === parsedWidth) &&
        (!explicitHeight || !parsedHeight || explicitHeight === parsedHeight) && parsedPairValid;
    return {
        width: explicitPairValid ? (explicitWidth || (dimensionsAgree ? parsedWidth : 0)) : 0,
        height: explicitPairValid ? (explicitHeight || (dimensionsAgree ? parsedHeight : 0)) : 0
    };
}

function hasYoutubeFormatEvidence(format = {}, dimensions = {}) {
    if (Number(dimensions.width || 0) > 0 || Number(dimensions.height || 0) > 0 ||
        format.hasVideo === true || format.video === true || format.vcodec || format.videoCodec || format.video_codec) return true;
    const providerFields = [format.label, format.quality, format.resolution, format.format_note, format.format]
        .map(value => String(value || ''));
    const providerText = providerFields.join(' ');
    if (/\b\d{3,4}p(?:\d{1,3}(?:fps)?)?\b|\b4k\b|\b2k\b/i.test(providerText)) return true;
    return providerFields.some(value => {
        const dimensions = /\b(\d{3,5})\s*[x×]\s*(\d{3,5})\b/i.exec(value);
        if (!dimensions) return false;
        const width = positiveDimension(dimensions[1], 7680);
        const height = positiveDimension(dimensions[2], 7680);
        return width > 0 && height > 0 && width * height <= 7680 * 4320;
    });
}

module.exports = { getGenDownloadReportedDimensions, hasYoutubeFormatEvidence };
