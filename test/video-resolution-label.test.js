'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getVideoResolutionLabel } = require('../public/video-resolution');

test('uses the short edge for portrait and landscape resolution labels', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920 }), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 1080 }), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 720, height: 1280 }), '720p');
    assert.equal(getVideoResolutionLabel({ width: 1280, height: 720 }), '720p');
});

test('uses the provider tier when pixel dimensions are unavailable', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1080p' }), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: 'Archivo original · Cobalt', height: 720 }), 'Archivo original · Cobalt');
});

test('normalizes dimensions found in a provider label', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1920×1080' }), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: '720x1280' }), '720p');
});

test('does not invent a p-tier from only one dimension', () => {
    assert.equal(getVideoResolutionLabel({ height: 1920, quality: '1920p' }), 'H: 1920 px');
    assert.equal(getVideoResolutionLabel({ width: 1920, quality: '1920p' }), 'W: 1920 px');
    assert.equal(getVideoResolutionLabel({}), '');
});
