'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getGenDownloadReportedDimensions } = require('../gendownload-format-metadata');

test('a p-tier label is not misclassified as a physical height', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080p' }, 'youtube'), { width: 0, height: 0 });
    assert.deepEqual(getGenDownloadReportedDimensions({ label: '720p60 HDR' }, 'youtube'), { width: 0, height: 0 });
});

test('explicit width and height fields are retained as physical dimensions', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 1080, height: 1920, quality: '1080p' }, 'youtube'), {
        width: 1080, height: 1920
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ height: 720 }, 'youtube'), { width: 0, height: 720 });
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 720 }, 'youtube'), { width: 720, height: 0 });
});

test('full dimension strings are parsed in width-by-height order', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080×1920' }, 'youtube'), {
        width: 1080, height: 1920
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ label: '1920x1080 60fps' }, 'youtube'), {
        width: 1920, height: 1080
    });
});

test('explicit fields take precedence and invalid axes are ignored independently', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 720, height: 1280, label: '1920x1080' }, 'youtube'), {
        width: 720, height: 1280
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 9000, height: 5000 }, 'youtube'), {
        width: 0, height: 5000
    });
});


test('does not combine a partial explicit dimension with a conflicting label', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ width: 1080, label: '1920x1080' }, 'youtube'), {
        width: 1080, height: 0
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ height: 1080, label: '1080x1920' }, 'youtube'), {
        width: 0, height: 1080
    });
});


test('reads physical dimensions from a separate resolution field even when quality is only 1080p', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080p', resolution: '1080x1920' }, 'youtube'), {
        width: 1080, height: 1920
    });
});


test('other platforms keep the legacy GenDownload p-tier height interpretation', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ quality: '1080p' }, 'tiktok'), {
        width: 0, height: 1080
    });
});


test('YouTube provider parser accepts portrait 8K but rejects dimensions above the pixel budget', () => {
    assert.deepEqual(getGenDownloadReportedDimensions({ resolution: '4320x7680' }, 'youtube'), {
        width: 4320, height: 7680
    });
    assert.deepEqual(getGenDownloadReportedDimensions({ resolution: '7680x7680' }, 'youtube'), {
        width: 0, height: 0
    });
});


test('YouTube tier-only and single-axis formats remain recognized as video choices', () => {
    const { hasYoutubeFormatEvidence } = require('../gendownload-format-metadata');
    assert.equal(hasYoutubeFormatEvidence({ quality: '1080p60' }), true);
    assert.equal(hasYoutubeFormatEvidence({ label: '720p' }), true);
    assert.equal(hasYoutubeFormatEvidence({ width: 1080 }, { width: 1080 }), true);
    assert.equal(hasYoutubeFormatEvidence({ height: 1920 }, { height: 1920 }), true);
    assert.equal(hasYoutubeFormatEvidence({ label: 'Original' }), false);
    assert.equal(hasYoutubeFormatEvidence({ resolution: '7680x7680' }), false);
    assert.equal(hasYoutubeFormatEvidence({ label: '7680x7680', resolution: '4320x7680' }), true);
    assert.equal(hasYoutubeFormatEvidence({ hasVideo: true }), true);
    assert.equal(hasYoutubeFormatEvidence({ vcodec: 'avc1' }), true);
});
