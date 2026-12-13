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


test('keeps a GenDownload video with no declared resolution selectable without inventing a tier', () => {
    const unknown = {
        formatId: 'gendownload-4',
        height: 0,
        width: null,
        quality: 'Video',
        qualityUnverified: true,
        hasAudio: null
    };
    assert.equal(isAdvertisableVideoFormat(unknown), true);
    assert.equal(selectExactVideoFormat([unknown], 0, 'gendownload-4').quality, 'Video');
    assert.throws(
        () => selectExactVideoFormat([unknown], 1080, 'gendownload-4'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE'
    );
    assert.throws(
        () => selectExactVideoFormat([{ ...unknown, qualityUnverified: false }], 0, 'gendownload-4'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE'
    );
});

test('does not permit unknown-resolution selection without an exact provider token', () => {
    assert.throws(
        () => selectExactVideoFormat([{ formatId: 'gendownload-4', height: 0, qualityUnverified: true }], 0),
        error => error.code === 'INVALID_REQUESTED_QUALITY'
    );
});
