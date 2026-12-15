'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildYtDlpProviderSnapshot } = require('../yt-dlp-provider-diagnostics');

test('snapshot includes top-level metadata and every reported format field', () => {
    const snapshot = buildYtDlpProviderSnapshot({
        id: 'abc', title: 'TikTok video', duration: 12,
        formats: [{ format_id: '720p', width: 720, height: 1280, fps: 30, vcodec: 'h264', tbr: 1200, protocol: 'https' }]
    });
    assert.deepEqual(snapshot.topLevelKeys, ['id', 'title', 'duration', 'formats']);
    assert.equal(snapshot.metadata.title, 'TikTok video');
    assert.equal(snapshot.formats[0].fields.width, 720);
    assert.equal(snapshot.formats[0].fields.protocol, 'https');
});

test('snapshot redacts URLs, cookies, headers, and signed credentials', () => {
    const snapshot = buildYtDlpProviderSnapshot({
        thumbnail: 'https://cdn.example/thumb.jpg?token=secret',
        http_headers: { Cookie: 'session=secret', Authorization: 'Bearer secret' },
        formats: [{ url: 'https://cdn.example/video.mp4?sig=secret', url_key: 'v0900_h264_720p_1500000', format_id: 'x', cookie: 'session=secret' }]
    });
    assert.equal(snapshot.metadata.thumbnail, '[URL REDACTED]');
    assert.equal(snapshot.metadata.http_headers, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.url, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.cookie, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.url_key, 'v0900_h264_720p_1500000');
    const nullSensitiveFields = buildYtDlpProviderSnapshot({
        url: null, cookies: null, http_headers: null,
        formats: [{ url: null, cookie: null, http_headers: null }]
    });
    assert.equal(nullSensitiveFields.metadata.url, null);
    assert.equal(nullSensitiveFields.metadata.cookies, null);
    assert.equal(nullSensitiveFields.metadata.http_headers, null);
    assert.equal(nullSensitiveFields.formats[0].fields.url, null);
    assert.equal(nullSensitiveFields.formats[0].fields.cookie, null);
    assert.equal(nullSensitiveFields.formats[0].fields.http_headers, null);

    assert.equal(JSON.stringify(snapshot).includes('secret'), false);
});

test('snapshot preserves explicit nulls, deeply nested values, long strings, large arrays, objects and all formats', () => {
    const longValue = 'x'.repeat(1200);
    const manyItems = Array.from({ length: 45 }, (_, index) => ({ index, nullable: index % 2 ? null : 'value' }));
    const manyKeys = Object.fromEntries(Array.from({ length: 125 }, (_, index) => ['field_' + index, index]));
    const deepValue = { level1: { level2: { level3: { level4: { level5: { level6: { value: null } } } } } } };
    const formats = Array.from({ length: 130 }, (_, index) => ({
        format_id: 'format-' + index,
        width: null,
        height: index,
        optional: null
    }));
    const snapshot = buildYtDlpProviderSnapshot({
        nullable: null, longValue, manyItems, manyKeys, deepValue, formats
    });
    assert.equal(snapshot.metadata.nullable, null);
    assert.equal(snapshot.metadata.longValue, longValue);
    assert.equal(snapshot.metadata.manyItems.length, 45);
    assert.equal(snapshot.metadata.manyItems[44].nullable, null);
    assert.equal(Object.keys(snapshot.metadata.manyKeys).length, 125);
    assert.equal(snapshot.metadata.deepValue.level1.level2.level3.level4.level5.level6.value, null);
    assert.equal(snapshot.formatCount, 130);
    assert.equal(snapshot.formats.length, 130);
    assert.equal(snapshot.formats[129].fields.width, null);
    assert.equal(snapshot.formats[129].fields.optional, null);
    assert.equal(snapshot.omittedFormats, 0);
});

test('snapshot retains safe URL-related metadata while redacting actual URLs and secrets', () => {
    const snapshot = buildYtDlpProviderSnapshot({
        webpage_url_domain: 'www.tiktok.com',
        webpage_url_basename: 'video/123456',
        channel_url: 'https://www.tiktok.com/@creator',
        formats: [{ url: 'https://cdn.example/video.mp4?token=secret', url_key: 'v0900_h264_720p_1500000' }]
    });
    assert.equal(snapshot.metadata.webpage_url_domain, 'www.tiktok.com');
    assert.equal(snapshot.metadata.webpage_url_basename, 'video/123456');
    assert.equal(snapshot.metadata.channel_url, '[REDACTED]');
    const withInlineUrl = buildYtDlpProviderSnapshot({ description: 'caption before https://cdn.example/signed?token=secret after caption' });
    assert.equal(withInlineUrl.metadata.description, 'caption before [URL REDACTED] after caption');

    assert.equal(snapshot.formats[0].fields.url, '[REDACTED]');
    assert.equal(snapshot.formats[0].fields.url_key, 'v0900_h264_720p_1500000');
});

test('snapshot preserves a null or non-array formats field instead of silently replacing it', () => {
    const nullFormats = buildYtDlpProviderSnapshot({ id: 'null-formats', formats: null });
    assert.equal(nullFormats.metadata.formats, null);
    assert.equal(nullFormats.formatCount, 0);
    const unexpectedFormats = buildYtDlpProviderSnapshot({ formats: { reason: null } });
    assert.deepEqual(unexpectedFormats.metadata.formats, { reason: null });
    assert.equal(unexpectedFormats.formatCount, 0);
});
