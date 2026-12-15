'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertDetectedVideoDimensions } = require('../media-quality');

test('accepts actual portrait and landscape dimensions discovered after download', () => {
    assert.deepEqual(assertDetectedVideoDimensions(1920, 1080), {
        expectedHeight: null, actualHeight: 1920, actualWidth: 1080,
        qualityHeight: 1080, verified: true,
        verificationMode: 'detected-after-download'
    });
    assert.equal(assertDetectedVideoDimensions(1080, 1920).qualityHeight, 1080);
});

test('rejects files whose dimensions remain unavailable or invalid', () => {
    for (const [height, width] of [[0, 0], [1080, 0], [0, 1920], [-1, 720], [5000, 720], [1080, 9000]]) {
        assert.throws(() => assertDetectedVideoDimensions(height, width), TypeError);
    }
});


test('verifies an unprobed provider tier against the short edge after download', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    assert.equal(assertDetectedVideoDimensions(1920, 1080, { quality: '1080p' }).qualityHeight, 1080);
    assert.throws(
        () => assertDetectedVideoDimensions(1280, 720, { quality: '1080p' }),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});

test('verifies one reported physical axis against the matching FFprobe dimension', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    assert.equal(assertDetectedVideoDimensions(1920, 1080, { width: 1080 }).verificationMode, 'provider-reported-dimension');
    assert.equal(assertDetectedVideoDimensions(1080, 1920, { height: 1080 }).actualHeight, 1080);
    assert.throws(
        () => assertDetectedVideoDimensions(1920, 1080, { height: 1080 }),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});

test('verifies both provider dimensions exactly and rejects a mismatched format', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    assert.equal(assertDetectedVideoDimensions(1920, 1080, { width: 1080, height: 1920 }).verified, true);
    assert.throws(
        () => assertDetectedVideoDimensions(1280, 720, { width: 1080, height: 1920 }),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});


test('FPS suffixes are normalized for YouTube tiers only', () => {
    assert.equal(assertDetectedVideoDimensions(1920, 1080, {
        quality: '1080p60', platform: 'youtube'
    }).verificationMode, 'provider-quality-tier');
    assert.equal(assertDetectedVideoDimensions(1920, 1080, {
        quality: '1080p60', platform: 'tiktok'
    }).verificationMode, 'detected-after-download');
});


test('a lone YouTube H dimension is accepted only when final orientation is horizontal or square', () => {
    const result = assertDetectedVideoDimensions(1080, 1920, {
        height: 1080, platform: 'youtube'
    });
    assert.equal(result.qualityHeight, 1080);
    assert.equal(result.verificationMode, 'provider-reported-dimension');
    assert.throws(
        () => assertDetectedVideoDimensions(1920, 1080, { height: 1920, platform: 'youtube' }),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});

test('a lone YouTube W dimension is accepted only when final orientation is vertical or square', () => {
    const result = assertDetectedVideoDimensions(1920, 1080, {
        width: 1080, platform: 'youtube'
    });
    assert.equal(result.qualityHeight, 1080);
    assert.throws(
        () => assertDetectedVideoDimensions(720, 1080, { width: 1080, platform: 'youtube' }),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});


test('YouTube post-download verification accepts 8K portrait dimensions within the pixel budget', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    const result = assertDetectedVideoDimensions(7680, 4320, {
        width: 4320, height: 7680, platform: 'youtube'
    });
    assert.equal(result.qualityHeight, 4320);
    assert.throws(
        () => assertDetectedVideoDimensions(7680, 7680, {
            width: 7680, height: 7680, platform: 'youtube'
        }),
        TypeError
    );
});


test('YouTube 4K category is verified by the short edge', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    assert.equal(assertDetectedVideoDimensions(2160, 3840, {
        quality: '4K', platform: 'youtube'
    }).qualityHeight, 2160);
});


test('YouTube W-only dimensions require portrait orientation, not square or landscape', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    assert.equal(
        assertDetectedVideoDimensions(1920, 1080, { width: 1080, platform: 'youtube' }).verified,
        true
    );
    for (const [height, width] of [[1080, 1080], [720, 1080]]) {
        assert.throws(
            () => assertDetectedVideoDimensions(height, width, { width: 1080, platform: 'youtube' }),
            error => error.code === 'PROVIDER_QUALITY_MISMATCH'
        );
    }
});


test('YouTube 4K category is verified as a 2160p short-edge tier', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    assert.equal(
        assertDetectedVideoDimensions(2160, 3840, { quality: '4K', platform: 'youtube' }).qualityHeight,
        2160
    );
    assert.throws(
        () => assertDetectedVideoDimensions(1440, 2560, { quality: '4K', platform: 'youtube' }),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});
