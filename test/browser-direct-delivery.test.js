'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getSafeProgressiveDirectUrl,
    getProgressiveDirectDecision,
    getBestProgressiveDirectFormat,
    isBrowserManagedHeader
} = require('../browser-direct-delivery');

const base = {
    url: 'https://cdn.example.test/video.mp4?signature=opaque',
    protocol: 'https',
    vcodec: 'avc1.640028',
    acodec: 'mp4a.40.2',
    ext: 'mp4',
    height: 720,
    format_id: 'selected'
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

test('rejects fragmented, HLS/DASH and non-browser header-dependent formats', () => {
    assert.equal(getProgressiveDirectDecision({ ...base, fragments: [{ url: base.url }] }).reason, 'fragmented');
    assert.equal(getProgressiveDirectDecision({ ...base, protocol: 'm3u8_native' }).reason, 'unsupported_protocol');
    assert.equal(getProgressiveDirectDecision({ ...base, http_headers: { Referer: 'https://example.test' } }).reason, 'requires_headers:referer');
    assert.equal(getProgressiveDirectDecision({ ...base, http_headers: { Authorization: 'Bearer secret' } }).reason, 'requires_headers:authorization');
});

test('allows only headers that browsers supply automatically for navigation', () => {
    const format = {
        ...base,
        http_headers: {
            Accept: '*/*',
            'Accept-Language': 'es-AR,es;q=0.9',
            'User-Agent': 'yt-dlp',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-CH-UA': '"Chromium"'
        }
    };
    assert.equal(getProgressiveDirectDecision(format).reason, 'eligible_progressive_https');
    assert.equal(isBrowserManagedHeader('sec-fetch-site'), true);
    assert.equal(isBrowserManagedHeader('cookie'), false);
    assert.equal(isBrowserManagedHeader('referer'), false);
    assert.equal(isBrowserManagedHeader('origin'), false);
});

test('never replaces the selected winner with another same-height progressive format', () => {
    const selected = { formatId: 'dash-video-only', height: 720 };
    const formats = [
        { ...base, format_id: 'dash-video-only', height: 720, acodec: 'none', protocol: 'https' },
        { ...base, format_id: 'progressive-720', height: 720, tbr: 950, url: 'https://cdn.example.test/720.mp4' },
        { ...base, format_id: 'progressive-1080', height: 1080, tbr: 1800, url: 'https://cdn.example.test/1080.mp4' }
    ];
    const decision = getBestProgressiveDirectFormat(formats, selected);
    assert.equal(decision.url, null);
    assert.equal(decision.formatId, 'dash-video-only');
    assert.equal(decision.usedAlternateFormat, false);
    assert.equal(decision.reason, 'missing_embedded_audio');
    assert.deepEqual(decision.candidateReasons, [{ formatId: 'dash-video-only', reason: 'missing_embedded_audio' }]);
});

test('direct delivery resolves only the exact selected format identity', () => {
    const selected = { formatId: 'selected', height: 720 };
    const formats = [
        { ...base, format_id: 'same-height-alternative', height: 720, url: 'https://cdn.example.test/720.mp4' },
        { ...base, format_id: 'selected', height: 720, http_headers: { Referer: 'https://source.test' } }
    ];
    const decision = getBestProgressiveDirectFormat(formats, selected);
    assert.equal(decision.url, null);
    assert.equal(decision.formatId, 'selected');
    assert.equal(decision.reason, 'requires_headers:referer');
    assert.equal(decision.usedAlternateFormat, false);
});
test('does not downgrade to another resolution or accept an ineligible candidate', () => {
    const selected = { formatId: 'selected', height: 720 };
    const formats = [
        { ...base, format_id: 'selected', height: 720, http_headers: { Referer: 'https://source.test' } },
        { ...base, format_id: '1080', height: 1080, url: 'https://cdn.example.test/1080.mp4' }
    ];
    const decision = getBestProgressiveDirectFormat(formats, selected);
    assert.equal(decision.url, null);
    assert.equal(decision.reason, 'no_eligible_progressive_format_at_selected_height');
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
