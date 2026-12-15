'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getVideoResolutionLabel, getVideoResolutionAxis } = require('../public/video-resolution');

test('uses height as the primary resolution dimension in portrait and landscape', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920 }), '1920p');
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 1080 }), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 720, height: 1280 }), '1280p');
    assert.equal(getVideoResolutionLabel({ width: 1280, height: 720 }), '720p');
    assert.equal(getVideoResolutionAxis({ width: 1080, height: 1920 }), '');
});

test('uses width only when height is missing and marks the fallback axis', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080 }), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080 }), 'W');
    assert.equal(getVideoResolutionLabel({ providerReportedWidth: 1280 }), '1280p');
    assert.equal(getVideoResolutionAxis({ providerReportedWidth: 1280 }), 'W');
    assert.equal(getVideoResolutionLabel({ providerReportedHeight: 720, providerReportedWidth: 1280 }), '720p');
    assert.equal(getVideoResolutionAxis({ providerReportedHeight: 720, providerReportedWidth: 1280 }), '');
});

test('uses the height encoded in provider dimension strings', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1920×1080' }), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: '720x1280' }), '1280p');
    assert.equal(getVideoResolutionAxis({ width: 1920, quality: '1920x1080' }), '');
});

test('uses provider quality tiers or text when dimensions are unavailable', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1080p' }), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: '1080p · MP4 · 4.5 Mbps' }), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: 'Archivo original · Cobalt' }), 'Archivo original · Cobalt');
    assert.equal(getVideoResolutionLabel({}), '');
});

test('verified or provider-reported height takes precedence over width and provider text', () => {
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 720, quality: '1080p' }), '720p');
    assert.equal(getVideoResolutionLabel({ providerReportedWidth: 1920, providerReportedHeight: 720, quality: '1080p' }), '720p');
});
