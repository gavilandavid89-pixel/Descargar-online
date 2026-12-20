'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSelectionToken, readSelectionToken } = require('../selection-token');

const secret = 'test-selection-token-secret-0123456789abcdef';

test('selection tokens can be validated by another stateless reader', () => {
    const payload = { type: 'audio', sourceUrl: 'https://example.com/video', formatId: 'audio-1', fingerprint: '{codec:mp3}', expiresAt: 5000 };
    const token = createSelectionToken(payload, secret);
    assert.deepEqual(readSelectionToken(token, secret, 'audio', 1000), payload);
});

test('selection tokens reject tampering, the wrong token type, and expired permissions', () => {
    const payload = { type: 'video', sourceUrl: 'https://example.com/video', formatId: '720p', diagnosticId: '123456abcdef', expiresAt: 5000 };
    const token = createSelectionToken(payload, secret);
    assert.equal(readSelectionToken(token, secret, 'audio', 1000), null);
    assert.equal(readSelectionToken(token, secret, 'video', 5000), null);
    const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    assert.equal(readSelectionToken(tampered, secret, 'video', 1000), null);
});

test('selection tokens require a strong secret and bounded payload fields', () => {
    assert.throws(() => createSelectionToken({ type: 'video' }, 'short'), /at least 32 bytes/);
    assert.equal(readSelectionToken('not-a-token', secret, 'video'), null);
    const oversized = createSelectionToken({ type: 'video', sourceUrl: 'https://example.com/video', formatId: 'x'.repeat(201), expiresAt: Date.now() + 10000 }, secret);
    assert.equal(readSelectionToken(oversized, secret, 'video'), null);
});
