'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getGenDownloadReportedDimensions } = require('../gendownload-format-metadata');

test('a p-tier label is not misclassified as a physical height', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080p' }), { width: 0, height: 0 });
    assert.deepEqual(getGenDownloadReportedDimensions({ label: '720p60 HDR' }), { width: 0, height: 0 });
});

test('explicit width and height fields are retained as physical dimensions', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 1080, height: 1920, quality: '1080p' }), {
        width: 1080, height: 1920
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ height: 720 }), { width: 0, height: 720 });
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 720 }), { width: 720, height: 0 });
});

test('full dimension strings are parsed in width-by-height order', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080×1920' }), {
        width: 1080, height: 1920
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ label: '1920x1080 60fps' }), {
        width: 1920, height: 1080
    });
});

test('explicit fields take precedence and invalid dimensions are ignored', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 720, height: 1280, label: '1920x1080' }), {
        width: 720, height: 1280
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 9000, height: 5000 }), {
        width: 0, height: 0
    });
});


test('does not combine a partial explicit dimension with a conflicting label', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 1080, label: '1920x1080' }), {
        width: 1080, height: 0
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ height: 1080, label: '1080x1920' }), {
        width: 0, height: 1080
    });
});


test('reads physical dimensions from a separate resolution field even when quality is only 1080p', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080p', resolution: '1080x1920' }), {
        width: 1080, height: 1920
    });
});
