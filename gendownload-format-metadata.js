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

// A provider's "1080p" is a quality tier, not a physical height.
// Only explicit W/H fields or a full "width x height" string are dimensions.
function getGenDownloadReportedDimensions(format = {}) {
    const dimensionLabel = [format.label, format.quality, format.resolution, format.format_note, format.format]
        .map(value => String(value || ''))
        .find(value => /(\d{3,5})\s*[x×]\s*(\d{3,5})/i.test(value)) || '';
    const match = dimensionLabel.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    const explicitWidth = firstDimension(format, ['width', 'resolutionWidth', 'videoWidth'], 7680);
    const explicitHeight = firstDimension(format, ['height', 'resolutionHeight', 'videoHeight'], 4320);
    const parsedWidth = match ? positiveDimension(match[1], 7680) : 0;
    const parsedHeight = match ? positiveDimension(match[2], 4320) : 0;
    const dimensionsAgree = (!explicitWidth || !parsedWidth || explicitWidth === parsedWidth) &&
        (!explicitHeight || !parsedHeight || explicitHeight === parsedHeight);
    return {
        width: explicitWidth || (dimensionsAgree ? parsedWidth : 0),
        height: explicitHeight || (dimensionsAgree ? parsedHeight : 0)
    };
}

module.exports = { getGenDownloadReportedDimensions };
