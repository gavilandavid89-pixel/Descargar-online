'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeHealth, summarizePayload } = require('./gendownload-connectivity-probe');

test('health summary retains queue and proxy counters but redacts arbitrary internals', () => {
    const result = summarizeHealth({
        ok: true,
        status: 'healthy',
        queue: { running: 2, waiting: 4, internalUrl: 'https://private.example', secret: 'hidden' },
        proxyPool: { total: 12, healthy: 10, available: 8, endpoint: 'https://proxy.example', ip: '192.0.2.10', token: 'secret' },
        credentials: { apiKey: 'must-not-leak' }
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'healthy');
    assert.deepEqual(result.queue, { running: 2, waiting: 4 });
    assert.deepEqual(result.proxyPool, { total: 12, healthy: 10, available: 8 });
    assert.doesNotMatch(JSON.stringify(result), /private\.example|proxy\.example|192\.0\.2\.10|must-not-leak|secret/);
});

test('health summary handles missing and malformed queue/pool fields safely', () => {
    assert.deepEqual(summarizeHealth({ ok: false, queue: 'unknown', proxyPool: ['secret'] }), {
        ok: false,
        status: null,
        queue: null,
        proxyPool: null,
        diagnosticFieldsPresent: ['ok', 'status', 'queue', 'proxyPool']
    });
});

test('extract summary reports format counts and labels without exposing signed format URLs', () => {
    const result = summarizePayload({
        title: 'Public sample',
        source: 'test',
        duration: 12,
        formats: [
            { type: 'video', label: '720p', url: 'https://cdn.example/video.mp4?token=secret' },
            { type: 'audio', label: 'Audio', url: 'https://cdn.example/audio.m4a?token=secret' }
        ]
    });
    assert.equal(result.formatCount, 2);
    assert.equal(result.videoFormatCount, 1);
    assert.equal(result.audioFormatCount, 1);
    assert.deepEqual(result.formatLabels, ['720p', 'Audio']);
    assert.doesNotMatch(JSON.stringify(result), /cdn\.example|token=secret/);
});
