'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { audioFormatFingerprint } = require('../audio-format-fingerprint');

test('audio fingerprints are fixed-size and stable across object key order', () => {
    const first = audioFormatFingerprint({ ext: 'm4a', codec: 'aac', details: { channels: 2, rate: 48000 } });
    const reordered = audioFormatFingerprint({ details: { rate: 48000, channels: 2 }, codec: 'aac', ext: 'm4a' });
    assert.equal(first.length, 64);
    assert.equal(first, reordered);
});

test('audio fingerprints ignore public permission metadata but retain media identity', () => {
    const first = audioFormatFingerprint({
        formatId: 'audio-1', ext: 'm4a', codec: 'aac',
        providerUrlExpiresAt: 100, permissionExpiresAt: 200
    });
    const refreshed = audioFormatFingerprint({
        formatId: 'audio-2', ext: 'm4a', codec: 'aac',
        providerUrlExpiresAt: 300, permissionExpiresAt: 400
    });
    assert.equal(first, refreshed);
    assert.notEqual(first, audioFormatFingerprint({ ext: 'mp3', codec: 'aac' }));
});

test('large provider metadata produces a compact fingerprint', () => {
    const value = { ext: 'm4a', url: 'https://cdn.example.test/' + 'x'.repeat(12000) };
    assert.equal(audioFormatFingerprint(value).length, 64);
});

test('large audio metadata still produces a readable encrypted selection token', () => {
    const { createSelectionToken, readSelectionToken } = require('../selection-token');
    const secret = 'selection-test-secret-with-more-than-32-bytes';
    const fingerprint = audioFormatFingerprint({
        ext: 'm4a',
        url: 'https://cdn.example.test/' + 'x'.repeat(12000)
    });
    const payload = {
        type: 'audio',
        sourceUrl: 'https://www.example.test/video',
        formatId: 'audio-1',
        fingerprint,
        expiresAt: Date.now() + 60_000
    };
    const token = createSelectionToken(payload, secret);
    assert.ok(token.length < 4096);
    assert.deepEqual(readSelectionToken(token, secret, 'audio'), payload);
});
