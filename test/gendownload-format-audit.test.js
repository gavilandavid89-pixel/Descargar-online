'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { auditGenDownloadFormats, getGenDownloadFormatHeight } = require('../gendownload-format-audit');

const allowedVideoUrl = 'https://dl.gendownload.com/api/stream?t=diagnostic&i=0';
const allowedAudioUrl = 'https://dl.gendownload.com/api/stream?t=diagnostic&i=1';

test('counts video and audio links as usable even when labels and quality metadata are absent', () => {
    const result = auditGenDownloadFormats([
        { type: 'video', ext: 'mp4', url: allowedVideoUrl },
        { type: 'audio', ext: 'm4a', url: allowedAudioUrl }
    ]);
    assert.equal(result.totalFormats, 2);
    assert.equal(result.usableFormatCount, 2);
    assert.equal(result.usableVideoFormatCount, 1);
    assert.equal(result.usableAudioFormatCount, 1);
    assert.equal(result.missingLabelCount, 2);
    assert.equal(result.missingVideoDimensionsCount, 1);
    assert.equal(result.missingExactAndApproxSizeCount, 2);
});

test('does not count an unknown or unallowlisted format URL as usable', () => {
    const result = auditGenDownloadFormats([
        { type: 'video', ext: 'mp4', url: 'https://unknown-cdn.example/video.mp4' },
        { url: allowedVideoUrl }
    ]);
    assert.equal(result.usableFormatCount, 0);
    assert.equal(result.unknownTypeCount, 1);
    assert.equal(result.rejectedUrlCount, 1);
    assert.equal(result.urlRejections['unknown-cdn.example:host_not_allowlisted'], 1);
});

test('recognizes usable unlabeled video from its extension or codec without inventing a quality label', () => {
    const result = auditGenDownloadFormats([
        { ext: 'mp4', vcodec: 'h264', url: allowedVideoUrl }
    ]);
    assert.equal(result.usableVideoFormatCount, 1);
    assert.equal(result.missingLabelCount, 1);
    assert.equal(result.missingVideoCodecCount, 0);
});

test('reports missing URLs and rejects non-standard ports', () => {
    const result = auditGenDownloadFormats([
        { type: 'video', ext: 'mp4' },
        { type: 'video', ext: 'mp4', url: 'https://dl.gendownload.com:8443/api/stream?t=x&i=0' }
    ]);
    assert.equal(result.missingUrlCount, 1);
    assert.equal(result.rejectedUrlCount, 2);
    assert.equal(result.urlRejections['missing_url'], 1);
    assert.equal(result.urlRejections['dl.gendownload.com:port_not_allowed'], 1);
});

test('selects explicit or labeled height without mistaking width for height', () => {
    assert.equal(getGenDownloadFormatHeight({ height: 720, label: '2160p' }), 720);
    assert.equal(getGenDownloadFormatHeight({ label: '1920x1080' }), 1080);
    assert.equal(getGenDownloadFormatHeight({ label: '2160p' }), 2160);
    assert.equal(getGenDownloadFormatHeight({ label: '4K video' }), 2160);
    assert.equal(getGenDownloadFormatHeight({ label: 'unlabeled video' }), 0);
});

test('does not count unknown codec placeholders as codec metadata', () => {
    const result = auditGenDownloadFormats([
        { type: 'video', ext: 'mp4', vcodec: 'unknown', url: allowedVideoUrl },
        { type: 'audio', ext: 'm4a', acodec: 'none', url: allowedAudioUrl }
    ]);
    assert.equal(result.usableFormatCount, 2);
    assert.equal(result.missingVideoCodecCount, 1);
    assert.equal(result.missingAudioCodecCount, 1);
});

test('accepts fractional positive bitrate values while requiring integer dimensions', () => {
    const result = auditGenDownloadFormats([
        { type: 'video', ext: 'mp4', url: allowedVideoUrl, width: 1920, height: 1080, bitrateKbps: 128.5 }
    ]);
    assert.equal(result.missingBitrateCount, 0);
    assert.equal(result.missingVideoDimensionsCount, 0);
});
