'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertDeliveredVideoHeight } = require('../media-quality');

test('accepts a file only when FFprobe confirms the selected height', () => {
    assert.deepEqual(assertDeliveredVideoHeight(1600, 1600), {
        expectedHeight: 1600,
        actualHeight: 1600,
        verified: true
    });
});

test('rejects a provider that labels 800p as 1600p', () => {
    assert.throws(
        () => assertDeliveredVideoHeight(1600, 800),
        error => error.code === 'PROVIDER_QUALITY_MISMATCH' &&
            error.expectedHeight === 1600 &&
            error.actualHeight === 800 &&
            /1600p/.test(error.message) &&
            /800p/.test(error.message)
    );
});

test('rejects unknown or invalid actual heights instead of silently delivering them', () => {
    for (const actual of [0, -1, NaN, Infinity, 4321, null, undefined]) {
        assert.throws(() => assertDeliveredVideoHeight(1080, actual), TypeError);
    }
});

test('rejects invalid selected heights', () => {
    for (const expected of [0, -1, NaN, Infinity, 4321, null, undefined]) {
        assert.throws(() => assertDeliveredVideoHeight(expected, 1080), TypeError);
    }
});
