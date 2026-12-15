'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertDetectedVideoDimensions } = require('../media-quality');

test('accepts actual portrait and landscape dimensions discovered after download', () => {
    assert.deepEqual(assertDetectedVideoDimensions(1920, 1080), {
        expectedHeight: null, actualHeight: 1920, actualWidth: 1080,
        qualityHeight: 1920, verified: true,
        verificationMode: 'detected-after-download'
    });
    assert.equal(assertDetectedVideoDimensions(1080, 1920).qualityHeight, 1080);
});

test('rejects files whose dimensions remain unavailable or invalid', () => {
    for (const [height, width] of [[0, 0], [1080, 0], [0, 1920], [-1, 720], [5000, 720], [1080, 9000]]) {
        assert.throws(() => assertDetectedVideoDimensions(height, width), TypeError);
    }
});
