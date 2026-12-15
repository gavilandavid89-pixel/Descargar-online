'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertDeliveredVideoHeight } = require('../media-quality');

test('validates resolution tiers by height for landscape and portrait files', () => {
    assert.equal(assertDeliveredVideoHeight(1080, 1080).qualityHeight, 1080);
    assert.equal(assertDeliveredVideoHeight(1920, 1920, 0, 1080).qualityHeight, 1920);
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

test('rejects a file whose actual height is below the selected tier, regardless of width', () => {
    assert.throws(() => assertDeliveredVideoHeight(1080, 720, 0, 1920), error =>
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
