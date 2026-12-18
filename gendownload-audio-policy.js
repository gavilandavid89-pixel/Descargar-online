'use strict';

const AUDIO_IDENTITY_FIELDS = Object.freeze([
    'audioCodec',
    'bitrateKbps',
    'sampleRateHz',
    'bitDepth',
    'channels'
]);

function isSameGenDownloadAudioTrack(selected, candidate) {
    if (!selected || !candidate) return false;
    if (String(selected.formatId || '') !== String(candidate.formatId || '')) return false;
    if (String(selected.ext || '').toLowerCase() !== String(candidate.ext || '').toLowerCase()) return false;
    return AUDIO_IDENTITY_FIELDS.every(key => {
        const expected = selected[key] == null ? null : selected[key];
        const actual = candidate[key] == null ? null : candidate[key];
        return expected === actual;
    });
}

function shouldRefreshGenDownloadAudioUrl(error) {
    const status = Number(error?.status || 0);
    if ([401, 403, 404, 410].includes(status) || (status >= 500 && status <= 599)) return true;
    const detail = [error?.name, error?.code, error?.message].map(value => String(value || '')).join(' ');
    return /AbortError|TimeoutError|timed out|tiempo límite|GENDOWNLOAD_.*TIMEOUT/i.test(detail);
}

module.exports = { isSameGenDownloadAudioTrack, shouldRefreshGenDownloadAudioUrl };
