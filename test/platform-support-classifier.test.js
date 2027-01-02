'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { providerFailureClass, classifyPlatformSupport, fingerprintDistinctUrl } = require('../platform-support-classifier');

const unsupported = { status: 'error', error: 'Unsupported URL: no suitable extractor found' };
const supported = { status: 'ok', metadata: { title: 'Public sample', formats: [{ format_id: 'video-1' }] } };
const temporary = { status: 'http_error', httpStatus: 502, metadata: { message: 'upstream unavailable' } };

test('requires two distinct links rejected as unsupported by both providers', () => {
    const result = classifyPlatformSupport([
        { inputUrl: 'https://example.test/a', ytDlp: unsupported, genDownload: { status: 'http_error', httpStatus: 422, metadata: { error: 'Unsupported platform' } } },
        { inputUrl: 'https://example.test/b', ytDlp: unsupported, genDownload: { status: 'error', error: 'This site is not supported' } }
    ]);
    assert.equal(result.status, 'unsupported');
    assert.equal(result.qualifyingDistinctLinks, 2);
});

test('does not count repeated copies of the same link twice', () => {
    const result = classifyPlatformSupport([
        { inputUrl: 'https://example.test/a', ytDlp: unsupported, genDownload: { status: 'error', error: 'Unsupported site' } },
        { inputUrl: 'https://example.test/a#duplicate', ytDlp: unsupported, genDownload: { status: 'error', error: 'Unsupported site' } }
    ]);
    assert.equal(result.status, 'inconclusive');
    assert.equal(result.qualifyingDistinctLinks, 1);
});

test('short-link and canonical URLs for the same platform post count as one sample', () => {
    assert.equal(
        fingerprintDistinctUrl('https://youtu.be/abc123XYZ89'),
        fingerprintDistinctUrl('https://www.youtube.com/shorts/abc123XYZ89')
    );
    assert.equal(
        fingerprintDistinctUrl('https://twitter.com/creator/status/1234567890123456789'),
        fingerprintDistinctUrl('https://x.com/creator/status/1234567890123456789')
    );
});

test('mirror domains and alternate paths for the same video ID count as one sample', () => {
    assert.equal(
        fingerprintDistinctUrl('https://www.xvideos.com/video4588838/biker_takes_his_girl'),
        fingerprintDistinctUrl('https://fr.xvideos.es/video4588838/biker_takes_his_girl')
    );
    assert.equal(
        fingerprintDistinctUrl('https://xhamster.com/videos/femaleagent-shy-beauty-takes-the-bait-1509445'),
        fingerprintDistinctUrl('https://xhamster.one/videos/femaleagent-shy-beauty-takes-the-bait-1509445')
    );
});

test('tracking parameters and fragments do not make one content URL count twice', () => {
    assert.equal(
        fingerprintDistinctUrl('https://example.test/watch?v=abc&utm_source=one#share'),
        fingerprintDistinctUrl('https://example.test/watch?utm_campaign=two&v=abc')
    );
    const result = classifyPlatformSupport([
        { urlFingerprint: fingerprintDistinctUrl('https://example.test/watch?v=abc&utm_source=one'), ytDlp: unsupported, genDownload: unsupported },
        { urlFingerprint: fingerprintDistinctUrl('https://example.test/watch?utm_campaign=two&v=abc'), ytDlp: unsupported, genDownload: unsupported }
    ]);
    assert.equal(result.status, 'inconclusive');
});

test('one inconclusive or supported sample prevents a platform-wide unsupported classification', () => {
    const conclusiveA = { inputUrl: 'https://example.test/a', ytDlp: unsupported, genDownload: unsupported };
    const conclusiveB = { inputUrl: 'https://example.test/b', ytDlp: unsupported, genDownload: unsupported };
    const inconclusiveC = { inputUrl: 'https://example.test/c', ytDlp: unsupported, genDownload: temporary };
    assert.equal(classifyPlatformSupport([conclusiveA, conclusiveB, inconclusiveC]).status, 'inconclusive');
    assert.equal(classifyPlatformSupport([conclusiveA, conclusiveB, { ...conclusiveB, inputUrl: 'https://example.test/d', ytDlp: supported }]).status, 'supported');
});

test('403, 429, 502, timeouts and restricted content are not unsupported evidence', () => {
    assert.equal(providerFailureClass({ status: 'http_error', httpStatus: 403 }), 'temporary_or_content_restricted');
    assert.equal(providerFailureClass({ status: 'http_error', httpStatus: 429 }), 'temporary_or_content_restricted');
    assert.equal(providerFailureClass({ status: 'http_error', httpStatus: 404, error: 'Unsupported site' }), 'temporary_or_content_restricted');
    assert.equal(providerFailureClass(temporary), 'temporary_or_content_restricted');
    assert.equal(providerFailureClass({ status: 'error', error: 'login required' }), 'temporary_or_content_restricted');
    assert.equal(classifyPlatformSupport([
        { inputUrl: 'https://example.test/a', ytDlp: unsupported, genDownload: temporary },
        { inputUrl: 'https://example.test/b', ytDlp: unsupported, genDownload: temporary }
    ]).status, 'inconclusive');
});

test('real-download successes count as support, but no-format results remain inconclusive', () => {
    assert.equal(providerFailureClass({ status: 'downloaded', ok: true }), 'supported');
    assert.equal(providerFailureClass({ extractionStatus: 'ok', downloadStatus: 'downloaded' }), 'supported');
    assert.equal(providerFailureClass({ extractionStatus: 'ok', downloadStatus: 'no_video_format' }), 'unknown');
});

test('a successful provider keeps the platform supported', () => {
    assert.equal(classifyPlatformSupport([
        { inputUrl: 'https://example.test/a', ytDlp: supported, genDownload: unsupported },
        { inputUrl: 'https://example.test/b', ytDlp: unsupported, genDownload: unsupported }
    ]).status, 'supported');
});

test('overall support does not imply GenDownload support when only yt-dlp succeeds', () => {
    const result = classifyPlatformSupport([
        { inputUrl: 'https://example.test/a', ytDlp: supported, genDownload: temporary },
        { inputUrl: 'https://example.test/b', ytDlp: supported, genDownload: temporary }
    ]);
    assert.equal(result.status, 'supported');
    assert.equal(result.providerClassifications.ytDlp.status, 'supported');
    assert.equal(result.providerClassifications.genDownload.status, 'inconclusive');
    assert.equal(result.providerClassifications.genDownload.counts.temporary_or_content_restricted, 2);
});

test('each provider is unsupported only after two distinct links are explicitly rejected by that provider', () => {
    const result = classifyPlatformSupport([
        { inputUrl: 'https://example.test/a', ytDlp: unsupported, genDownload: temporary },
        { inputUrl: 'https://example.test/b', ytDlp: unsupported, genDownload: temporary }
    ]);
    assert.equal(result.providerClassifications.ytDlp.status, 'unsupported');
    assert.equal(result.providerClassifications.genDownload.status, 'inconclusive');
});

test('GenDownload HTTP 200 with only unusable formats is not classified as provider support', () => {
    assert.equal(providerFailureClass({
        status: 'ok',
        metadata: { formats: [{ type: 'video', url: 'https://unknown-cdn.example/video.mp4' }] },
        formatAudit: { totalFormats: 1, usableFormatCount: 0, rejectedUrlCount: 1 }
    }), 'unknown');
    assert.equal(providerFailureClass({
        status: 'ok',
        metadata: { formats: [{ type: 'video', url: 'https://dl.gendownload.com/api/stream?t=x&i=0' }] },
        formatAudit: { totalFormats: 1, usableFormatCount: 1 }
    }), 'supported');
});
