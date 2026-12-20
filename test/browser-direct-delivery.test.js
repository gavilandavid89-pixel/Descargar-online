'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getSafeProgressiveDirectUrl } = require('../browser-direct-delivery');

const base = {
    url: 'https://cdn.example.test/video.mp4?signature=opaque',
    protocol: 'https',
    vcodec: 'avc1.640028',
    acodec: 'mp4a.40.2',
    ext: 'mp4'
};

test('accepts a complete HTTPS progressive format', () => {
    assert.equal(getSafeProgressiveDirectUrl(base), base.url);
});

test('rejects HTTP and malformed URLs', () => {
    assert.equal(getSafeProgressiveDirectUrl({ ...base, url: 'http://cdn.example.test/video.mp4' }), null);
    assert.equal(getSafeProgressiveDirectUrl({ ...base, url: 'not-a-url' }), null);
});

test('rejects separate video/audio and DRM formats', () => {
    assert.equal(getSafeProgressiveDirectUrl({ ...base, acodec: 'none' }), null);
    assert.equal(getSafeProgressiveDirectUrl({ ...base, has_drm: true }), null);
});

test('rejects fragmented, HLS/DASH and header-dependent formats', () => {
    assert.equal(getSafeProgressiveDirectUrl({ ...base, fragments: [{ url: base.url }] }), null);
    assert.equal(getSafeProgressiveDirectUrl({ ...base, protocol: 'm3u8_native' }), null);
    assert.equal(getSafeProgressiveDirectUrl({ ...base, http_headers: { Referer: 'https://example.test' } }), null);
});

test('rejects URLs containing credentials or local hostnames', () => {
    assert.equal(getSafeProgressiveDirectUrl({ ...base, url: 'https://user:pass@cdn.example.test/file.mp4' }), null);
    assert.equal(getSafeProgressiveDirectUrl({ ...base, url: 'https://localhost/file.mp4' }), null);
});
