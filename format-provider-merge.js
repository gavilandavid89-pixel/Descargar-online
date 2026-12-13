'use strict';
function videoFormatFingerprint(format) {
    const fields = ['width','height','fps','ext','filesize','hasAudio','canCombineAudio','bitrateKbps','videoBitrateKbps','totalBitrateKbps','audioBitrateKbps','dynamicRange','vcodec','acodec'];
    return JSON.stringify(fields.map(key => format?.[key] === undefined ? null : format[key]));
}
function mergeAlternativeVideoFormats(primaryFormats, alternativeFormats, sourceLabel = 'yt-dlp') {
    const primary = Array.isArray(primaryFormats) ? primaryFormats.slice() : [];
    const seen = new Set(primary.map(videoFormatFingerprint));
    const additions = [];
    for (const format of Array.isArray(alternativeFormats) ? alternativeFormats : []) {
        if (!format || typeof format !== 'object') continue;
        const fingerprint = videoFormatFingerprint(format);
        if (seen.has(fingerprint)) continue;
        seen.add(fingerprint);
        additions.push({ ...format, sourceLabel });
    }
    return [...primary, ...additions];
}
module.exports = { mergeAlternativeVideoFormats };
