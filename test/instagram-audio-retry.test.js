'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isInstagramEmptyMediaError, runAudioDownloadWithInstagramRetry } = require('../instagram-audio-retry');

const fingerprint = value => String(value?.quality || '') + ':' + String(value?.ext || '');

test('Instagram empty media response refreshes metadata and retries the same audio track once', async () => {
    const calls = [];
    const original = { formatId: 'old-id', quality: '128 kbps', ext: 'm4a' };
    const refreshed = { formatId: 'new-id', quality: '128 kbps', ext: 'm4a' };
    let attempts = 0;
    const result = await runAudioDownloadWithInstagramRetry({
        platform: 'instagram',
        selected: original,
        selectedFingerprint: fingerprint(original),
        fingerprint,
        download: async format => {
            calls.push(format.formatId);
            attempts++;
            if (attempts === 1) throw new Error('ERROR: [Instagram] Instagram sent an empty media response');
        },
        refreshInfo: async () => ({ audioFormats: [refreshed] })
    });
    assert.deepEqual(calls, ['old-id', 'new-id']);
    assert.equal(result.retried, true);
    assert.equal(result.selected.formatId, 'new-id');
});

test('Instagram retry is not used for unrelated extractor errors', async () => {
    let refreshes = 0;
    const error = new Error('HTTP Error 429: Too Many Requests');
    await assert.rejects(runAudioDownloadWithInstagramRetry({
        platform: 'instagram',
        selected: { formatId: 'a' },
        selectedFingerprint: 'a',
        fingerprint,
        download: async () => { throw error; },
        refreshInfo: async () => { refreshes++; return { audioFormats: [] }; }
    }), value => value === error);
    assert.equal(refreshes, 0);
});

test('Instagram retry preserves the original failure if the selected track disappeared', async () => {
    const primary = new Error('Instagram sent an empty media response');
    let downloads = 0;
    await assert.rejects(runAudioDownloadWithInstagramRetry({
        platform: 'instagram',
        selected: { formatId: 'old', quality: '128 kbps', ext: 'm4a' },
        selectedFingerprint: '128 kbps:m4a',
        fingerprint,
        download: async () => { downloads++; throw primary; },
        refreshInfo: async () => ({ audioFormats: [{ formatId: 'new', quality: '160 kbps', ext: 'm4a' }] })
    }), value => value === primary);
    assert.equal(downloads, 1);
});

test('Instagram retry is attempted at most once and reports the retry failure', async () => {
    let attempts = 0;
    let retryFailureLogged = false;
    const retryError = new Error('second empty response');
    await assert.rejects(runAudioDownloadWithInstagramRetry({
        platform: 'instagram',
        selected: { formatId: 'a', quality: '128 kbps', ext: 'm4a' },
        selectedFingerprint: '128 kbps:m4a',
        fingerprint,
        download: async () => {
            attempts++;
            if (attempts === 1) throw new Error('Instagram sent an empty media response');
            throw retryError;
        },
        refreshInfo: async () => ({ audioFormats: [{ formatId: 'b', quality: '128 kbps', ext: 'm4a' }] }),
        onRetryFailure: error => { retryFailureLogged = error === retryError; }
    }), value => value === retryError);
    assert.equal(attempts, 2);
    assert.equal(retryFailureLogged, true);
});

test('empty media response matching is specific and does not interpret generic exit code 137 as Instagram failure', () => {
    assert.equal(isInstagramEmptyMediaError(new Error('Instagram sent an empty media response')), true);
    assert.equal(isInstagramEmptyMediaError(Object.assign(new Error('process failed'), { code: 137 })), false);
    assert.equal(isInstagramEmptyMediaError(new Error('HTTP Error 429')), false);
});

test('non-Instagram platforms never run the Instagram-specific retry', async () => {
    let refreshes = 0;
    const error = new Error('Instagram sent an empty media response');
    await assert.rejects(runAudioDownloadWithInstagramRetry({
        platform: 'facebook',
        selected: { formatId: 'a' },
        selectedFingerprint: 'a',
        fingerprint,
        download: async () => { throw error; },
        refreshInfo: async () => { refreshes++; return { audioFormats: [] }; }
    }), value => value === error);
    assert.equal(refreshes, 0);
});
