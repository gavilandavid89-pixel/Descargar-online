'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertDeliveredVideoHeight } = require('../media-quality');

test('accepts landscape and portrait files when the selected resolution tier matches', () => {
    assert.equal(assertDeliveredVideoHeight(1600, 1600).qualityHeight, 1600);
    assert.equal(assertDeliveredVideoHeight(1080, 1920, 0, 1080).qualityHeight, 1080);
});

test('validates exact dimensions when the provider supplies width and height', () => {
    assert.equal(assertDeliveredVideoHeight(1280, 1280, 720, 720).verified, true);
    assert.throws(() => assertDeliveredVideoHeight(1280, 1920, 720, 1080), error => error.code === 'PROVIDER_QUALITY_MISMATCH');
});

test('rejects a provider that labels 800p as 1600p', () => {
    assert.throws(() => assertDeliveredVideoHeight(1600, 800), error =>
        error.code === 'PROVIDER_QUALITY_MISMATCH' && error.expectedHeight === 1600 &&
        error.actualHeight === 800 && /1600p/.test(error.message) && /800p/.test(error.message));
});

test('rejects a portrait file whose effective resolution is below the selected tier', () => {
    assert.throws(() => assertDeliveredVideoHeight(1080, 1920, 0, 720), error =>
        error.code === 'PROVIDER_QUALITY_MISMATCH' && error.actualHeight === 720);
});

test('rejects unknown or invalid dimensions instead of silently delivering them', () => {
    for (const actual of [0, -1, NaN, Infinity, 4321, null, undefined]) {
        assert.throws(() => assertDeliveredVideoHeight(1080, actual), TypeError);
    }
});

test('rejects invalid selected heights', () => {
    for (const expected of [0, -1, NaN, Infinity, 4321, null, undefined]) {
        assert.throws(() => assertDeliveredVideoHeight(expected, 1080), TypeError);
    }
});


test('YouTube validates a lone physical H as H instead of treating it as the short edge', () => {
    const { assertDeliveredVideoHeight } = require('../media-quality');
    assert.equal(assertDeliveredVideoHeight(1080, 1080, 0, 1920, 'youtube').qualityHeight, 1080);
    assert.throws(() => assertDeliveredVideoHeight(1920, 1920, 0, 1080, 'youtube'), error => error.code === 'PROVIDER_QUALITY_MISMATCH');
    assert.throws(() => assertDeliveredVideoHeight(1080, 1080, 0, 0, 'youtube'), error => error.code === 'PROVIDER_QUALITY_MISMATCH');
    assert.throws(
        () => assertDeliveredVideoHeight(1920, 1280, 0, 720, 'youtube'),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});

test('non-YouTube download validation keeps the previous short-edge behavior', () => {
    const { assertDeliveredVideoHeight } = require('../media-quality');
    assert.throws(
        () => assertDeliveredVideoHeight(1920, 1920, 0, 1080, 'tiktok'),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH'
    );
});


test('YouTube mismatch errors report the normalized vertical quality, not physical H', () => {
    const { assertDeliveredVideoHeight } = require('../media-quality');
    assert.throws(
        () => assertDeliveredVideoHeight(1920, 1280, 1080, 720, 'youtube'),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH' &&
            error.expectedHeight === 1920 && error.expectedQualityHeight === 1080 &&
            /declaró 1080p/.test(error.message) && /720p/.test(error.message)
    );
});


test('YouTube download validation accepts 8K vertical and horizontal dimensions', () => {
    const { assertDeliveredVideoHeight } = require('../media-quality');
    assert.equal(assertDeliveredVideoHeight(7680, 7680, 4320, 4320, 'youtube').qualityHeight, 4320);
    assert.equal(assertDeliveredVideoHeight(4320, 4320, 7680, 7680, 'youtube').qualityHeight, 4320);
    assert.throws(() => assertDeliveredVideoHeight(7680, 7680, 7680, 7680, 'youtube'), TypeError);
});


test('YouTube derives portrait and landscape quality from FFprobe when the provider tier has no verified axis', () => {
    const { assertDetectedVideoDimensions } = require('../media-quality');
    const portrait = assertDetectedVideoDimensions(1920, 1080, { quality: '1920p', platform: 'youtube' });
    assert.equal(portrait.qualityHeight, 1080);
    assert.equal(portrait.verificationMode, 'detected-dimensions-provider-tier-unverified');
    assert.equal(portrait.providerQualityTier, 1920);
    const landscape = assertDetectedVideoDimensions(1080, 1920, { quality: '1080p', platform: 'youtube' });
    assert.equal(landscape.qualityHeight, 1080);
    assert.equal(landscape.verificationMode, 'detected-dimensions-provider-tier-unverified');
});
