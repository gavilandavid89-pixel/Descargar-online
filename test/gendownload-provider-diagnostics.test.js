'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGenDownloadProviderSnapshot } = require('../gendownload-provider-diagnostics');

test('snapshot includes every top-level field and every provider format field', () => {
    const snapshot = buildGenDownloadProviderSnapshot({
        title: 'Public video',
        duration: 12,
        views: 45,
        formats: [{ type: 'video', label: '720p', width: 720, height: 1280, fps: 30, bitrate: 1200 }]
    });
    assert.deepEqual(snapshot.topLevelKeys, ['title', 'duration', 'views', 'formats']);
    assert.equal(snapshot.metadata.title, 'Public video');
    assert.equal(snapshot.formats[0].providerIndex, 0);
    assert.equal(snapshot.formats[0].fields.width, 720);
    assert.equal(snapshot.formats[0].fields.height, 1280);
    assert.equal(snapshot.formats[0].fields.bitrate, 1200);
    assert.equal(snapshot.omittedFormats, 0);
});

test('snapshot redacts signed URLs and credentials but preserves explicit nulls', () => {
    const snapshot = buildGenDownloadProviderSnapshot({
        thumbnail: 'https://cdn.example/thumb.jpg?token=secret',
        access_token: 'secret',
        formats: [{
            url: 'https://cdn.example/video.mp4?sig=secret',
            cookie: 'session=secret',
            authorization: 'Bearer secret',
            width: null,
            height: 720,
            optional: null
        }]
    });
    assert.equal(snapshot.metadata.thumbnail, '[URL REDACTED]');
    assert.equal(snapshot.metadata.access_token, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.url, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.cookie, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.authorization, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.width, null);
    assert.equal(snapshot.formats[0].fields.optional, null);
    assert.equal(JSON.stringify(snapshot).includes('secret'), false);
});

test('snapshot preserves nested nulls, long values, all formats and non-sensitive UrlKey metadata', () => {
    const formats = Array.from({ length: 130 }, (_, index) => ({
        format_id: 'format-' + index,
        UrlKey: 'v0900_h264_720p_1500000',
        nested: { absent: null, index }
    }));
    const snapshot = buildGenDownloadProviderSnapshot({
        longValue: 'x'.repeat(1500),
        formats
    });
    assert.equal(snapshot.metadata.longValue.length, 1500);
    assert.equal(snapshot.formatCount, 130);
    assert.equal(snapshot.formats.length, 130);
    assert.equal(snapshot.formats[129].fields.nested.absent, null);
    assert.equal(snapshot.formats[0].fields.UrlKey, 'v0900_h264_720p_1500000');
    assert.equal(snapshot.omittedFormats, 0);
});

test('snapshot handles missing, null and malformed formats without hiding metadata', () => {
    const missing = buildGenDownloadProviderSnapshot({ title: 'missing' });
    assert.equal(missing.formatCount, 0);
    assert.equal(missing.metadata.title, 'missing');
    const nullFormats = buildGenDownloadProviderSnapshot({ title: 'null', formats: null });
    assert.equal(nullFormats.metadata.formats, null);
    assert.equal(nullFormats.formatCount, 0);
    const malformed = buildGenDownloadProviderSnapshot({ formats: { reason: null } });
    assert.deepEqual(malformed.metadata.formats, { reason: null });
    assert.equal(malformed.formatCount, 0);
});
