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

test('Douyin and SpankBang receive an independent GenDownload capability probe after yt-dlp blocks', () => {
    assert.ok(audit.includes("new Set(['douyin', 'spankbang'])"));
    assert.ok(audit.includes("item.genDownload.providerMode = 'independent_capability_probe'"));
    assert.ok(audit.includes('primary_blocked_gen_probe_inconclusive'));
    assert.ok(audit.includes('7672709256164634612'));
    assert.ok(audit.includes('8ynaa/video'));
});

test('download audit skips GenDownload after a classified source access restriction for all other platforms', () => {
    assert.ok(audit.includes('classifyExtractionFailure(platform, ytDlp.error'));
    assert.ok(audit.includes('shouldSkipProviderFallback(primaryFailure)'));
    assert.ok(audit.includes('INDEPENDENT_GEN_PROBE_PLATFORMS.has(platform)'));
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
