'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    isSameGenDownloadAudioTrack,
    shouldRefreshGenDownloadAudioUrl,
    downloadGenDownloadAudioWithRefresh
} = require('../gendownload-audio-policy');

const selected = {
    formatId: 'gendownload-audio-7',
    ext: 'm4a',
    audioCodec: 'aac',
    bitrateKbps: 128,
    sampleRateHz: 44100,
    bitDepth: null,
    channels: 2
};

test('accepts only the same GenDownload audio format and technical track', () => {
    assert.equal(isSameGenDownloadAudioTrack(selected, { ...selected }), true);
    assert.equal(isSameGenDownloadAudioTrack(selected, { ...selected, url: 'https://cdn.example/audio' }), true);
});

test('rejects a different format ID even when the technical metadata matches', () => {
    assert.equal(isSameGenDownloadAudioTrack(selected, { ...selected, formatId: 'gendownload-audio-8' }), false);
});

test('rejects a changed extension or any changed audio property', () => {
    assert.equal(isSameGenDownloadAudioTrack(selected, { ...selected, ext: 'mp3' }), false);
    for (const key of ['audioCodec', 'bitrateKbps', 'sampleRateHz', 'bitDepth', 'channels']) {
        const changed = { ...selected, [key]: key === 'bitDepth' ? 24 : (selected[key] || 1) + 1 };
        assert.equal(isSameGenDownloadAudioTrack(selected, changed), false, key);
    }
});

test('does not treat absent metadata as an invented value', () => {
    const withoutChannels = { ...selected };
    delete withoutChannels.channels;
    assert.equal(isSameGenDownloadAudioTrack(selected, withoutChannels), false);
});

test('refreshes signed URLs for authorization, expiry and upstream server failures', () => {
    for (const status of [401, 403, 404, 410, 500, 502, 503, 599]) {
        assert.equal(shouldRefreshGenDownloadAudioUrl({ status }), true, String(status));
    }
});

test('refreshes on transport timeouts but not on permanent local validation errors', () => {
    assert.equal(shouldRefreshGenDownloadAudioUrl({ name: 'AbortError' }), true);
    assert.equal(shouldRefreshGenDownloadAudioUrl({ code: 'GENDOWNLOAD_HEADERS_TIMEOUT' }), true);
    assert.equal(shouldRefreshGenDownloadAudioUrl({ code: 'ABORT_ERR', message: 'The operation was aborted' }), true);
    assert.equal(shouldRefreshGenDownloadAudioUrl({ message: 'URL no permitida' }), false);
    assert.equal(shouldRefreshGenDownloadAudioUrl({ status: 413 }), false);
});

test('refreshes an expired GenDownload URL once on any platform and downloads the same audio track', async () => {
    const refreshedTrack = { ...selected, url: 'https://cdn.example/fresh-audio' };
    const attempts = [];
    let refreshCalls = 0;
    let cachePrepared = false;
    const outcome = await downloadGenDownloadAudioWithRefresh({
        platform: 'xvideos',
        selected,
        initialFormat: { ...selected, url: 'https://cdn.example/expired-audio' },
        isAllowed: value => String(value || '').startsWith('https://cdn.example/'),
        download: async format => {
            attempts.push(format.url);
            if (attempts.length === 1) {
                const error = new Error('HTTP 403');
                error.status = 403;
                throw error;
            }
            assert.equal(cachePrepared, true);
            return { bytes: 12345, sourceHost: 'cdn.example' };
        },
        refresh: async () => {
            refreshCalls++;
            return { providerAudioFormats: [refreshedTrack] };
        },
        onRefreshed: async () => { await Promise.resolve(); cachePrepared = true; }
    });
    assert.equal(refreshCalls, 1);
    assert.deepEqual(attempts, ['https://cdn.example/expired-audio', 'https://cdn.example/fresh-audio']);
    assert.equal(outcome.refreshed, true);
    assert.equal(outcome.format, refreshedTrack);
    assert.equal(outcome.result.bytes, 12345);
});

test('does not silently substitute a different audio track during refresh on a fallback platform', async () => {
    let downloadCalls = 0;
    await assert.rejects(downloadGenDownloadAudioWithRefresh({
        platform: 'xvideos',
        selected,
        initialFormat: { ...selected, url: 'https://cdn.example/expired-audio' },
        isAllowed: () => true,
        download: async () => {
            downloadCalls++;
            const error = new Error('HTTP 403');
            error.status = 403;
            throw error;
        },
        refresh: async () => ({
            providerAudioFormats: [{ ...selected, bitrateKbps: 256, url: 'https://cdn.example/other-track' }]
        })
    }), /misma pista de audio/);
    assert.equal(downloadCalls, 1);
});

test('does not refresh a permanent local validation failure', async () => {
    let refreshCalls = 0;
    const validationError = new Error('URL no permitida');
    await assert.rejects(downloadGenDownloadAudioWithRefresh({
        platform: 'youtube', selected,
        initialFormat: { ...selected, url: 'https://cdn.example/audio' },
        download: async () => { throw validationError; },
        refresh: async () => { refreshCalls++; return { providerAudioFormats: [] }; },
        isAllowed: () => true
    }), error => error === validationError);
    assert.equal(refreshCalls, 0);
});

test('uses the audio URL captured during analysis without a second provider lookup', async () => {
    let refreshCalls = 0;
    const attempts = [];
    const initialFormat = { ...selected, url: 'https://cdn.example/audio-from-analysis' };
    const outcome = await downloadGenDownloadAudioWithRefresh({
        platform: 'youtube',
        selected,
        initialFormat,
        isAllowed: value => String(value || '').startsWith('https://cdn.example/'),
        download: async format => {
            attempts.push(format.url);
            return { bytes: 1234, sourceHost: 'cdn.example' };
        },
        refresh: async () => {
            refreshCalls++;
            return { providerAudioFormats: [] };
        }
    });
    assert.deepEqual(attempts, ['https://cdn.example/audio-from-analysis']);
    assert.equal(refreshCalls, 0);
    assert.equal(outcome.refreshed, false);
    assert.equal(outcome.result.bytes, 1234);
});
