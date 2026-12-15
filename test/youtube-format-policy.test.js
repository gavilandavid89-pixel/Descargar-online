'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getYoutubeFallbackCriteria, matchesYoutubeFallbackFormat } = require('../youtube-format-policy');

test('fallback preserves exact full dimensions when both axes are known', () => {
    const selected = { width: 1080, height: 1920 };
    assert.deepEqual(getYoutubeFallbackCriteria(selected), { width: 1080, height: 1920, tier: 0, value: 1080 });
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1080, height: 1920 }), true);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 720, height: 1280 }), false);
});

test('W-only fallback accepts only a portrait candidate with the same W', () => {
    const selected = { providerReportedWidth: 1080 };
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1080, height: 1920 }), true);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1080, height: 720 }), false);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1920, height: 1080 }), false);
});

test('H-only fallback accepts only a landscape or square candidate with the same H', () => {
    const selected = { providerReportedHeight: 1080 };
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1920, height: 1080 }), true);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1080, height: 1080 }), true);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 720, height: 1080 }), false);
});

test('tier-only fallback matches the short edge for both orientations', () => {
    const selected = { quality: '1080p60' };
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1920, height: 1080 }), true);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1080, height: 1920 }), true);
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 1280, height: 720 }), false);
});

test('fallback is disabled when no physical dimension or quality tier is known', () => {
    assert.equal(getYoutubeFallbackCriteria({ quality: 'Original' }).value, 0);
    assert.equal(matchesYoutubeFallbackFormat({ quality: 'Original' }, { width: 1920, height: 1080 }), false);
});

test('portrait 8K dimensions are supported within the existing pixel budget', () => {
    const selected = { width: 4320, height: 7680 };
    assert.equal(matchesYoutubeFallbackFormat(selected, { width: 4320, height: 7680 }), true);
    assert.equal(matchesYoutubeFallbackFormat({ quality: '4320p' }, { width: 4320, height: 7680 }), true);
    assert.equal(matchesYoutubeFallbackFormat({ quality: '4320p' }, { width: 7680, height: 7680 }), false);
});
