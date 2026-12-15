'use strict';

function positiveDimension(value, maximum) {
    const dimension = Number(value);
    return Number.isInteger(dimension) && dimension > 0 && dimension <= maximum ? dimension : 0;
}

// A provider's "1080p" is a quality tier, not a physical height.
// Only explicit W/H fields or a full "width x height" string are dimensions.
function getGenDownloadReportedDimensions(format = {}) {
    const label = String(format.label || format.quality || format.resolution || format.format_note || format.format || '');
    const match = label.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
    const explicitWidth = positiveDimension(format.width || format.resolutionWidth || format.videoWidth, 7680);
    const explicitHeight = positiveDimension(format.height || format.resolutionHeight || format.videoHeight, 4320);
    return {
        width: explicitWidth || (match ? positiveDimension(match[1], 7680) : 0),
        height: explicitHeight || (match ? positiveDimension(match[2], 4320) : 0)
    };
}

module.exports = { getGenDownloadReportedDimensions };
