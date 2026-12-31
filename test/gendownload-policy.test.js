'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isAllowedGenDownloadStreamUrl } = require('../gendownload-policy');

test('accepts signed GenDownload stream URLs only on the exact endpoint', () => {
    assert.equal(isAllowedGenDownloadStreamUrl('https://gendownload.com/api/stream?t=abc&i=12'), true);
    assert.equal(isAllowedGenDownloadStreamUrl('https://dl.gendownload.com/api/stream?t=abc&i=0'), true);
    assert.equal(isAllowedGenDownloadStreamUrl('https://gendownload.com/other?t=abc&i=12'), false);
    assert.equal(isAllowedGenDownloadStreamUrl('https://gendownload.com/api/stream?t=abc&i=x'), false);
});

test('accepts direct HTTPS URLs from known media CDNs', () => {
    assert.equal(isAllowedGenDownloadStreamUrl('https://video.xx.fbcdn.net/path/video.mp4'), true);
    assert.equal(isAllowedGenDownloadStreamUrl('https://v16-webapp.tiktokcdn.com/path/video.mp4'), true);
    assert.equal(isAllowedGenDownloadStreamUrl('https://rr.googlevideo.com/videoplayback'), true);
    assert.equal(isAllowedGenDownloadStreamUrl('https://scontent.cdninstagram.com/path/video.mp4'), true);
});

test('rejects untrusted hosts, protocols, credentials and malformed URLs', () => {
    for (const url of [
        'http://gendownload.com/api/stream?t=abc&i=12',
        'https://example.com/video.mp4',
        'https://gendownload.com.evil.example/api/stream?t=abc&i=12',
        'https://evil.gendownload.com/untrusted/path',
        'https://user:pass@fbcdn.net/video.mp4',
        'not a URL'
    ]) assert.equal(isAllowedGenDownloadStreamUrl(url), false, url);
});


test('inspects rejected URLs without exposing signed paths or query strings', () => {
    const { inspectGenDownloadStreamUrl } = require('../gendownload-policy');
    const result = inspectGenDownloadStreamUrl('https://unknown-cdn.example/private/file.mp4?token=secret');
    assert.deepEqual(result, { allowed: false, host: 'unknown-cdn.example', protocol: 'https:', reason: 'host_not_allowlisted' });
    assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('recognizes explicit media MIME types and safe metadata aliases', () => {
    const { getGenDownloadFormatType } = require('../gendownload-policy');
    assert.equal(getGenDownloadFormatType({ mime_type: 'video/mp4' }), 'video');
    assert.equal(getGenDownloadFormatType({ contentType: 'audio/mp4' }), 'audio');
    assert.equal(getGenDownloadFormatType({ type: 'Video' }), 'video');
    assert.equal(getGenDownloadFormatType({ vcodec: 'h264' }), 'video');
    assert.equal(getGenDownloadFormatType({ acodec: 'aac' }), 'audio');
    assert.equal(getGenDownloadFormatType({ ext: 'mp4' }), 'video');
    assert.equal(getGenDownloadFormatType({ ext: 'm4a' }), 'audio');
    assert.equal(getGenDownloadFormatType({ url: 'https://dl.gendownload.com/api/stream?t=x&i=1' }), '');
});


test('recognizes a valid dimension alias when an earlier field is zero', () => {
    const { getGenDownloadFormatType } = require('../gendownload-policy');
    assert.equal(getGenDownloadFormatType({ width: 0, videoWidth: 1280, height: 0, videoHeight: 720 }), 'video');
});

test('normalizes incomplete GenDownload format shapes without inventing unsupported media types', () => {
    const { getGenDownloadFormatType } = require('../gendownload-policy');
    const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'gendownload-format-shapes.json'), 'utf8'));
    for (const fixture of fixtures) {
        assert.equal(getGenDownloadFormatType(fixture.format), fixture.expected, fixture.name);
    }
});

test('rejects non-standard ports on otherwise allowlisted GenDownload media hosts', () => {
    const { inspectGenDownloadStreamUrl } = require('../gendownload-policy');
    const result = inspectGenDownloadStreamUrl('https://dl.gendownload.com:8443/api/stream?t=x&i=0');
    assert.equal(result.allowed, false);
    assert.equal(result.reason, 'port_not_allowed');
});
