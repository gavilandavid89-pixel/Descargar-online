'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sanitizeMetadataRecord,
    sanitizeProviderRecord,
    redactDiagnosticText
} = require('../diagnostic-sanitizer');

test('redacts camelCase signed URL, token, and header fields in metadata', () => {
    const result = sanitizeMetadataRecord({
        videoUrl: 'https://cdn.example/video.mp4?sig=private',
        accessToken: 'secret-token',
        licenseKey: 'license-secret',
        urlList: ['https://cdn.example/segment.m3u8?sig=private'],
        requestHeaders: { Authorization: 'Bearer secret', Cookie: 'session=private' },
        downloadUrls: ['https://cdn.example/audio.m4a?token=secret'],
        title: 'Public title'
    });
    assert.deepEqual(result.videoUrl, { redacted: true, protocol: 'https:', host: 'cdn.example' });
    assert.equal(result.accessToken, '[redacted]');
    assert.equal(result.licenseKey, '[redacted]');
    assert.deepEqual(result.urlList, [{ redacted: true, protocol: 'https:', host: 'cdn.example' }]);
    assert.equal(result.requestHeaders, '[redacted]');
    assert.deepEqual(result.downloadUrls, [{ redacted: true, protocol: 'https:', host: 'cdn.example' }]);
    assert.equal(result.title, 'Public title');
    assert.doesNotMatch(JSON.stringify(result), /private|secret|Bearer|session=|license-secret/);
});

test('redacts camelCase signed URL and credentials in provider payloads', () => {
    const result = sanitizeProviderRecord({
        videoUrl: 'https://cdn.example/video.mp4?sig=private',
        refreshToken: 'secret-token',
        headers: { authorization: 'Bearer secret' },
        formats: [{ url: 'https://cdn.example/720.mp4?token=private', label: '720p' }]
    });
    assert.equal(result.videoUrl, 'https://cdn.example/video.mp4?[query-redacted]');
    assert.equal(result.refreshToken, '[redacted]');
    assert.equal(result.headers, '[redacted]');
    assert.equal(result.formats[0].url, 'https://cdn.example/720.mp4?[query-redacted]');
    assert.doesNotMatch(JSON.stringify(result), /private|secret|Bearer/);
});

test('redacts URL queries and credential assignments inside error text', () => {
    const result = redactDiagnosticText('failed https://cdn.example/file?signature=abc token=secret licenseKey=license-secret');
    assert.doesNotMatch(result, /signature=abc|token=secret|licenseKey=license-secret/);
    assert.match(result, /query-redacted/);
});

test('redacts long token-like path segments as well as signed query strings', () => {
    const result = sanitizeProviderRecord({
        streamUrl: 'https://cdn.example/api/stream/abcdefghijklmnopqrstuvwxyz0123456789?expires=1'
    });
    assert.equal(result.streamUrl, 'https://cdn.example/api/stream/[path-segment-redacted]?[query-redacted]');
});
