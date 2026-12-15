'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isAdvertisableVideoFormat, selectExactVideoFormat } = require('../download-quality-policy');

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
