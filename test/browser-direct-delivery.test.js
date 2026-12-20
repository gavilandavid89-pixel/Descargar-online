'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getSafeProgressiveDirectUrl, getProgressiveDirectDecision } = require('../browser-direct-delivery');

const base = {
    url: 'https://cdn.example.test/video.mp4?signature=opaque',
    protocol: 'https',
    vcodec: 'avc1.640028',
    acodec: 'mp4a.40.2',
    ext: 'mp4'
};

test('accepts a complete HTTPS progressive format', () => {
    assert.equal(getSafeProgressiveDirectUrl(base), base.url);
    assert.equal(getProgressiveDirectDecision(base).reason, 'eligible_progressive_https');
});

test('rejects HTTP and malformed URLs with explicit reasons', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, url: 'http://cdn.example.test/video.mp4' }).reason, 'https_required');
    assert.equal(getProgressiveDirectDecision({ ...base, url: 'not-a-url' }).reason, 'invalid_url');
});

test('rejects separate video/audio and DRM formats', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, acodec: 'none' }).reason, 'missing_embedded_audio');
    assert.equal(getProgressiveDirectDecision({ ...base, has_drm: true }).reason, 'drm');
});

test('rejects fragmented, HLS/DASH and header-dependent formats', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, fragments: [{ url: base.url }] }).reason, 'fragmented');
    assert.equal(getProgressiveDirectDecision({ ...base, protocol: 'm3u8_native' }).reason, 'unsupported_protocol');
    assert.equal(getProgressiveDirectDecision({ ...base, http_headers: { Referer: 'https://example.test' } }).reason, 'requires_headers:referer');
});

test('rejects URLs containing credentials or local hostnames', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, url: 'https://user:pass@cdn.example.test/file.mp4' }).reason, 'url_credentials');
    assert.equal(getProgressiveDirectDecision({ ...base, url: 'https://localhost/file.mp4' }).reason, 'local_host');
});

test('rejects formats with no source codecs instead of trusting normalized metadata', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, vcodec: '' }).reason, 'missing_video_codec');
    assert.equal(getProgressiveDirectDecision({ ...base, acodec: '' }).reason, 'missing_embedded_audio');
});

test('rejects IP-literal destinations even when the address is public-looking', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, url: 'https://127.0.0.1/video.mp4' }).reason, 'ip_literal_not_allowed');
    assert.equal(getProgressiveDirectDecision({ ...base, url: 'https://[::1]/video.mp4' }).reason, 'ip_literal_not_allowed');
});
