'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getYoutubeFallbackCriteria, matchesYoutubeFallbackFormat, selectYoutubeFallbackFormat } = require('../youtube-format-policy');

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


test('fallback preserves selected audio state and chooses the strongest exact variant', () => {
    const candidates = [
        { width: 1920, height: 1080, hasAudio: true, videoBitrateKbps: 2500, fps: 30, formatId: 'a' },
        { width: 1920, height: 1080, hasAudio: true, videoBitrateKbps: 5000, fps: 60, formatId: 'b' },
        { width: 1920, height: 1080, hasAudio: false, videoBitrateKbps: 8000, fps: 60, canCombineAudio: true, formatId: 'c' }
    ];
    assert.equal(selectYoutubeFallbackFormat({ height: 1080, width: 1920, hasAudio: true }, candidates).formatId, 'b');
    const silent = selectYoutubeFallbackFormat({
        height: 1080, width: 1920, hasAudio: false, canCombineAudio: false
    }, candidates);
    assert.equal(silent.formatId, 'c');
    assert.equal(silent.canCombineAudio, false);
});

test('fallback combines audio only when the selected GenDownload track allowed it', () => {
    const candidates = [{
        width: 1920, height: 1080, hasAudio: false, canCombineAudio: true, formatId: 'video-only'
    }];
    assert.equal(selectYoutubeFallbackFormat({
        width: 1920, height: 1080, hasAudio: false, canCombineAudio: true
    }, candidates).canCombineAudio, true);
    assert.equal(selectYoutubeFallbackFormat({
        width: 1920, height: 1080, hasAudio: false, canCombineAudio: false
    }, candidates).canCombineAudio, false);
});


test('4K and 2K labels provide exact short-edge fallback criteria', () => {
    assert.equal(getYoutubeFallbackCriteria({ quality: '4K' }).value, 2160);
    assert.equal(matchesYoutubeFallbackFormat({ quality: '4K' }, { width: 3840, height: 2160 }), true);
    assert.equal(getYoutubeFallbackCriteria({ quality: '2K' }).value, 1440);
    assert.equal(matchesYoutubeFallbackFormat({ quality: '2K' }, { width: 2560, height: 1440 }), true);
});
