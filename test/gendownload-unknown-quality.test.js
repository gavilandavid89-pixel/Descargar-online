'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isAdvertisableVideoFormat, selectExactVideoFormat } = require('../download-quality-policy');

test('a GenDownload format with unknown dimensions or audio stays hidden until verified', () => {
    const unknown = {
        formatId: 'gendownload-4', height: 0, width: null,
        quality: 'Video', qualityUnverified: true, hasAudio: null
    };
    assert.equal(isAdvertisableVideoFormat(unknown), false);
    assert.throws(
        () => selectExactVideoFormat([unknown], 0, 'gendownload-4'),
        error => error.code === 'INVALID_REQUESTED_QUALITY'
    );
    assert.throws(
        () => selectExactVideoFormat([unknown], 1080, 'gendownload-4'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE'
    );
    const verified = {
        ...unknown, height: 720, width: 1280,
        qualityUnverified: false, metadataVerified: true, hasAudio: true
    };
    assert.equal(isAdvertisableVideoFormat(verified), true);
    assert.equal(selectExactVideoFormat([verified], 720, 'gendownload-4'), verified);
});

test('unknown-resolution selection is never permitted without a verified exact format', () => {
    assert.throws(
        () => selectExactVideoFormat([{ formatId: 'gendownload-4', height: 0, qualityUnverified: true }], 0),
        error => error.code === 'INVALID_REQUESTED_QUALITY'
    );
});
