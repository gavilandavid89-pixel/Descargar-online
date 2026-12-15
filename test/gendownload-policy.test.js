'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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
