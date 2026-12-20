'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    isAdvertisableVideoFormat,
    selectExactVideoFormat
} = require('../download-quality-policy');

const formats = [
    { formatId: 'v1600', height: 1600, hasAudio: true, bitrateKbps: 9000 },
    { formatId: 'v1080', height: 1080, hasAudio: true, bitrateKbps: 5000 },
    { formatId: 'v800', height: 800, hasAudio: true, bitrateKbps: 2500 },
    { formatId: 'silent1600', height: 1600, hasAudio: false, canCombineAudio: false },
    { formatId: 'video1600+audio', height: 1600, hasAudio: false, canCombineAudio: true },
    { formatId: 'unknown1600', height: 1600, hasAudio: null, canCombineAudio: false }
];

test('provider labels retain a verifiable quality tier when dimensions are initially unknown', () => {
    const { getReportedQualityHeight } = require('../media-quality');
    assert.equal(getReportedQualityHeight('720p'), 720);
    assert.equal(getReportedQualityHeight('608p'), 608);
    assert.equal(getReportedQualityHeight('4K'), 2160);
    assert.equal(getReportedQualityHeight('2K'), 1440);
    assert.equal(getReportedQualityHeight('Video'), 0);
});

test('advertises video formats with audio, without audio, or unknown audio metadata', () => {
    assert.equal(isAdvertisableVideoFormat(formats[0]), true);
    assert.equal(isAdvertisableVideoFormat(formats[3]), true);
    assert.equal(isAdvertisableVideoFormat(formats[4]), true);
    assert.equal(isAdvertisableVideoFormat(formats[5]), true);
    assert.equal(selectExactVideoFormat(formats, 1600, 'unknown1600').formatId, 'unknown1600');
});

test('selects the requested exact height and never silently downgrades', () => {
    assert.equal(selectExactVideoFormat(formats, 1600).formatId, 'v1600');
    assert.equal(selectExactVideoFormat(formats, 1080).formatId, 'v1080');
    assert.throws(
        () => selectExactVideoFormat(formats, 1440),
        error => error.code === 'EXACT_QUALITY_UNAVAILABLE'
    );
});

test('an opaque selected format token must still match the exact height', () => {
    assert.equal(selectExactVideoFormat(formats, 1600, 'v1600').formatId, 'v1600');
    assert.throws(
        () => selectExactVideoFormat(formats, 1600, 'v800'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE'
    );
    assert.equal(selectExactVideoFormat(formats, 1600, 'silent1600').formatId, 'silent1600');
});

test('combining separate audio is allowed only when the extractor confirms it', () => {
    assert.equal(selectExactVideoFormat(formats, 1600, 'video1600+audio').formatId, 'video1600+audio');
    assert.equal(selectExactVideoFormat(formats, 1600, 'silent1600').formatId, 'silent1600');
});
