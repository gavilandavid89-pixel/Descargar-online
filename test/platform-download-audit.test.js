'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const audit = fs.readFileSync(path.join(__dirname, 'platform-download-audit.js'), 'utf8');

test('download audit covers the 14 configured non-YouTube sample sites', () => {
    for (const platform of [
        'x', 'douyin', 'reddit', 'xhamster', 'pornhub', 'xvideos', 'redgifs', 'redtube',
        'youporn', 'tube8', 'spankbang', 'eporner', 'tnaflix', 'xnxx'
    ]) {
        assert.ok(audit.includes("['" + platform + "',"));
    }
    assert.doesNotMatch(audit, /youtube/i);
    assert.ok(audit.includes('view_video.php?viewkey=648719015'));
});

test('download audit skips GenDownload after a classified source access restriction', () => {
    assert.ok(audit.includes('classifyExtractionFailure(platform, ytDlp.error'));
    assert.ok(audit.includes('shouldSkipProviderFallback(primaryFailure)'));
    assert.ok(audit.includes('notAttempted: true, reason: primaryFailure?.code'));
});

test('one failed sample is never enough to recommend platform removal', () => {
    assert.ok(audit.includes('item.removalCandidate = false'));
    assert.ok(audit.includes('insufficient_evidence_single_sample'));
});

test('metadata audit uses the same no-bypass rule and includes Douyin and Reddit', () => {
    const metadataAudit = fs.readFileSync(path.join(__dirname, 'platform-metadata-audit.js'), 'utf8');
    assert.ok(metadataAudit.includes("['douyin', 'https://v.douyin.com/"));
    assert.ok(metadataAudit.includes("['reddit', 'https://www.reddit.com/"));
    assert.ok(metadataAudit.includes('shouldSkipProviderFallback(primaryFailure)'));
    assert.ok(metadataAudit.includes('isExplicitlyRestrictedAvailability(ytDlp.metadata?.availability)'));
    assert.ok(metadataAudit.includes("status: 'not_attempted'"));
});
