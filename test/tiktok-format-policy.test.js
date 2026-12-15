'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseTikTokUrlKey,
    getTikTokVariantDimensions,
    sortTikTokFallbackFormats
} = require('../tiktok-format-policy');

test('parses TikTok UrlKey codec, quality rank, and bitrate', () => {
    assert.deepEqual(parseTikTokUrlKey('v0900_h264_720p_1500000'), {
        codec: 'h264', resolution: '720p', qualityRank: 2, bitrateKbps: 1500
    });
    assert.equal(parseTikTokUrlKey('not-a-tiktok-key'), null);
});

test('interprets the URL key resolution as width for portrait and height for landscape', () => {
    const key = parseTikTokUrlKey('v0900_h264_720p_1500000');
    assert.deepEqual(getTikTokVariantDimensions({}, { width: 720, height: 1280 }, key),
        { width: 720, height: 1280 });
    assert.deepEqual(getTikTokVariantDimensions({}, { width: 1280, height: 720 }, key),
        { width: 1280, height: 720 });
});

test('applies yt-dlp TikTok 540p to 576 dimension correction', () => {
    const key = parseTikTokUrlKey('v0900_h264_540p_900000');
    assert.deepEqual(getTikTokVariantDimensions({}, { width: 576, height: 1024 }, key),
        { width: 576, height: 1024 });
});

test('fallback ranks by web-default fields and returns best first', () => {
    const sorted = sortTikTokFallbackFormats([
        { id: 'lower-quality', qualityRank: 1, width: 576, height: 1024, fps: 60, codecPriority: 9, filesize: 900, bitrateKbps: 3000 },
        { id: 'higher-quality', qualityRank: 2, width: 720, height: 1280, fps: 30, codecPriority: 5, filesize: 500, bitrateKbps: 1000 },
        { id: 'same-quality-higher-res', qualityRank: 2, width: 1080, height: 1920, fps: 30, codecPriority: 5, filesize: 500, bitrateKbps: 1000 }
    ]);
    assert.deepEqual(sorted.map(item => item.id), ['same-quality-higher-res', 'higher-quality', 'lower-quality']);
});
