'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    isSameGenDownloadAudioTrack,
    shouldRefreshGenDownloadAudioUrl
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
    assert.equal(shouldRefreshGenDownloadAudioUrl({ message: 'URL no permitida' }), false);
    assert.equal(shouldRefreshGenDownloadAudioUrl({ status: 413 }), false);
});
