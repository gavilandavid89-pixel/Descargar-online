'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertDeliveredVideoHeight, assertQualityLabelCompatible } = require('../media-quality');

test('accepts landscape and portrait files when the selected resolution tier matches', () => {
    assert.equal(assertDeliveredVideoHeight(1600, 1600).qualityHeight, 1600);
    assert.equal(assertDeliveredVideoHeight(1080, 1920, 0, 1080).qualityHeight, 1080);
});

test('validates the effective quality tier and allows width variation within the same tier', () => {\n    assert.equal(assertDeliveredVideoHeight(1280, 1280, 720, 720).verified, true);\n    assert.equal(assertDeliveredVideoHeight(240, 240, 426, 300).qualityHeight, 240);\n    assert.throws(() => assertDeliveredVideoHeight(1280, 1920, 720, 1080), error => error.code === 'PROVIDER_QUALITY_MISMATCH');\n});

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


test('validates text-only provider labels against the actual downloaded dimensions', () => {
    assert.equal(assertQualityLabelCompatible('HD', 1280, 720).verified, true);
    assert.equal(assertQualityLabelCompatible('Full HD', 1920, 1080).verified, true);
    assert.equal(assertQualityLabelCompatible('2K', 2560, 1440).verified, true);
    assert.equal(assertQualityLabelCompatible('4K', 3840, 2160).verified, true);
    assert.equal(assertQualityLabelCompatible('SD', 640, 480).verified, true);
    assert.throws(() => assertQualityLabelCompatible('HD', 854, 480), error =>
        error.code === 'PROVIDER_QUALITY_LABEL_MISMATCH');
    assert.throws(() => assertQualityLabelCompatible('Full HD', 1280, 720), error =>
        error.code === 'PROVIDER_QUALITY_LABEL_MISMATCH');
    assert.throws(() => assertQualityLabelCompatible('2K', 1920, 1080), error =>
        error.code === 'PROVIDER_QUALITY_LABEL_MISMATCH');
    assert.throws(() => assertQualityLabelCompatible('4K', 1920, 1080), error =>
        error.code === 'PROVIDER_QUALITY_LABEL_MISMATCH');
});

test('unverified and NULL labels do not invent a resolution threshold', () => {
    assert.equal(assertQualityLabelCompatible('Calidad no verificada', 1280, 720).verified, true);
    assert.equal(assertQualityLabelCompatible('NULL', 640, 360).verified, true);
});
