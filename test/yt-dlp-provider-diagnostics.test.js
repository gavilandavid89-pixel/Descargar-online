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
    assert.equal(JSON.stringify(snapshot).includes('secret'), false);
});
