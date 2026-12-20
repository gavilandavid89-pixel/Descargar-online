'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    MIN_TEMP_DOWNLOAD_PERMISSION_TTL_MS,
    normalizeExpiryTimestamp,
    getProviderUrlExpiresAt,
    getTemporaryPermissionExpiresAt
} = require('../download-expiration');

test('temporary permissions never last less than five minutes', () => {
    const now = 1_800_000_000_000;
    assert.equal(getTemporaryPermissionExpiresAt(now, 60_000), now + 5 * 60 * 1000);
    assert.equal(getTemporaryPermissionExpiresAt(now, 0), now + MIN_TEMP_DOWNLOAD_PERMISSION_TTL_MS);
});

test('longer permissions are preserved rather than shortened', () => {
    const now = 1_800_000_000_000;
    assert.equal(getTemporaryPermissionExpiresAt(now, 30 * 60 * 1000), now + 30 * 60 * 1000);
});

test('provider expiration accepts explicit Unix seconds, milliseconds and ISO timestamps', () => {
    assert.equal(normalizeExpiryTimestamp(1_800_000_000), 1_800_000_000_000);
    assert.equal(normalizeExpiryTimestamp(1_800_000_000_000), 1_800_000_000_000);
    assert.equal(normalizeExpiryTimestamp('2030-01-01T00:00:00.000Z'), Date.parse('2030-01-01T00:00:00.000Z'));
    assert.equal(getProviderUrlExpiresAt({ expires_at: '1800000000' }), 1_800_000_000_000);
});

test('unknown, malformed and arbitrary URL data do not become guessed expirations', () => {
    assert.equal(normalizeExpiryTimestamp(1234), null);
    assert.equal(normalizeExpiryTimestamp('not-a-date'), null);
    assert.equal(getProviderUrlExpiresAt({ url: 'https://cdn.example/video?expire=1800000000' }), null);
    assert.equal(getProviderUrlExpiresAt(null), null);
});
