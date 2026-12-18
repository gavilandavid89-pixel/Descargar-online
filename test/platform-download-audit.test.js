'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const audit = fs.readFileSync(path.join(__dirname, 'platform-download-audit.js'), 'utf8');

test('download audit covers the 12 configured non-YouTube sample sites', () => {
    for (const platform of [
        'x', 'xhamster', 'pornhub', 'xvideos', 'redgifs', 'redtube',
        'youporn', 'tube8', 'spankbang', 'eporner', 'tnaflix', 'xnxx'
    ]) {
        assert.match(audit, new RegExp("\\\\['" + platform + "',"));
    }
    assert.doesNotMatch(audit, /youtube/i);
    assert.match(audit, /view_video\\.php\\?viewkey=648719015'/);
});

test('download audit skips GenDownload after a classified source access restriction', () => {
    assert.match(audit, /classifyExtractionFailure\\(platform, ytDlp\\.error/);
    assert.match(audit, /shouldSkipProviderFallback\\(primaryFailure\\)/);
    assert.match(audit, /notAttempted: true, reason: primaryFailure\\?\\.code/);
});

test('one failed sample is never enough to recommend platform removal', () => {
    assert.match(audit, /item\\.removalCandidate = false/);
    assert.match(audit, /insufficient_evidence_single_sample/);
});
