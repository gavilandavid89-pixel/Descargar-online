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
    return /AbortError|ABORT_ERR|operation was aborted|TimeoutError|timed out|tiempo límite|GENDOWNLOAD_.*TIMEOUT/i.test(detail);
}

async function downloadGenDownloadAudioWithRefresh(options) {
    const {
        platform, selected, initialFormat, download, refresh,
        isAllowed, canRetry = () => true, onRefreshStart = () => {}, onRefreshed = () => {}
    } = options || {};
    try {
        return { result: await download(initialFormat), format: initialFormat, refreshed: false };
    } catch (primaryError) {
        if (platform !== 'youtube' || !shouldRefreshGenDownloadAudioUrl(primaryError) || !canRetry()) {
            throw primaryError;
        }
        onRefreshStart(primaryError);
        const refreshed = await refresh(primaryError);
        const candidates = Array.isArray(refreshed?.providerAudioFormats) ? refreshed.providerAudioFormats : [];
        const candidate = candidates.find(item =>
            String(item?.formatId || '') === String(selected?.formatId || '')
        );
        if (!isSameGenDownloadAudioTrack(selected, candidate) || !isAllowed(candidate?.url)) {
            throw new Error('GenDownload no devolvió la misma pista de audio al renovar el enlace firmado.');
        }
        await onRefreshed(refreshed, candidate);
        const result = await download(candidate);
        return { result, format: candidate, refreshed: true };
    }
}

module.exports = {
    isSameGenDownloadAudioTrack,
    shouldRefreshGenDownloadAudioUrl,
    downloadGenDownloadAudioWithRefresh
};
