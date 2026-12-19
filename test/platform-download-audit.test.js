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
    assert.ok(audit.includes('view_video.php?viewkey=648719015'));
    const { getAuditProviderPlan } = require('./provider-audit-policy');
    assert.deepEqual(getAuditProviderPlan('youtube'), ['gendownload']);
});

test('non-YouTube providers are audited independently even when yt-dlp succeeds', () => {
    assert.ok(audit.includes("item.genDownload.providerMode = 'independent_capability_audit'"));
    assert.ok(audit.includes("item.ytDlp.status === 'downloaded'"));
    assert.ok(audit.includes('7672709256164634612'));
    assert.ok(audit.includes('8ynaa/video'));
    const { getAuditProviderPlan } = require('./provider-audit-policy');
    for (const platform of ['douyin', 'spankbang', 'tube8', 'redtube', 'youporn', 'eporner', 'tnaflix', 'xnxx']) {
        assert.deepEqual(getAuditProviderPlan(platform), ['yt-dlp', 'gendownload'], platform);
    }
});

test('download audit skips GenDownload after a classified source access restriction for all other platforms', () => {
    assert.ok(audit.includes('classifyExtractionFailure(platform, primaryDetail'));
    assert.ok(audit.includes('shouldSkipProviderFallback(primaryFailure)'));
    assert.ok(audit.includes('const restriction = item.ytDlp.notAttempted ? null'));
    assert.ok(audit.includes("reason: restriction?.code || 'explicit_primary_access_restriction'"));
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

test('a primary access block plus GenDownload timeout remains inconclusive, not both-provider blocked', () => {
    assert.ok(audit.includes("if (genTimedOut && ytBlocked) return 'primary_access_block_gen_probe_inconclusive'"));
    assert.ok(audit.includes("if (genBlocked && ytBlocked) return 'both_provider_paths_explicitly_blocked'"));
    assert.ok(audit.includes("if (genTimedOut) return 'transient_gen_timeout'"));
});
test('the audit does not classify Reddit account authentication as an unknown failure', () => {
    const errors = fs.readFileSync(path.join(__dirname, '..', 'extraction-errors.js'), 'utf8');
    assert.ok(errors.includes('account authentication (?:is )?required'));
    assert.ok(errors.includes("result('LOGIN_REQUIRED', 'restricted'"));
});

test('download and metadata audits use the same Deno JS runtime and extractor retry budget as production', () => {
    const metadataAudit = fs.readFileSync(path.join(__dirname, 'platform-metadata-audit.js'), 'utf8');
    assert.ok(audit.includes("'--js-runtimes', 'deno'"));
    assert.ok(audit.includes("'--extractor-retries', '2'"));
    assert.ok(audit.includes("'--socket-timeout', '15'"));
    assert.ok(metadataAudit.includes("'--js-runtimes', 'deno'"));
    assert.ok(metadataAudit.includes("'--extractor-retries', '2'"));
    assert.ok(metadataAudit.includes("'--socket-timeout', '15'"));
});

test('failing platforms have multiple distinct public samples before any removal decision', () => {
    const counts = new Map();
    for (const line of audit.split('\n')) {
        const marker = line.indexOf("['");
        if (marker < 0 || !line.includes("'https://")) continue;
        const end = line.indexOf("'", marker + 2);
        if (end < 0) continue;
        const platform = line.slice(marker + 2, end);
        counts.set(platform, (counts.get(platform) || 0) + 1);
    }
    for (const platform of ['douyin', 'reddit', 'xhamster', 'youporn', 'tube8', 'spankbang', 'eporner']) {
        assert.ok((counts.get(platform) || 0) >= 2, platform + ' needs at least two samples');
    }
});

test('Tube8 is probed independently by both providers; no static provider exclusion remains', () => {
    const metadataAudit = fs.readFileSync(path.join(__dirname, 'platform-metadata-audit.js'), 'utf8');
    assert.doesNotMatch(audit, /GEN_DOWNLOAD_DISABLED_PLATFORMS/);
    assert.doesNotMatch(audit, /return \{[^}]*notAttempted: true[^}]*provider_marked_currently_broken/);
    assert.doesNotMatch(metadataAudit, /GEN_DOWNLOAD_DISABLED_PLATFORMS/);
    assert.doesNotMatch(metadataAudit, /PROVIDER_MARKED_CURRENTLY_BROKEN/);
});

test('a GenDownload stream failure after successful extraction is not hidden by a yt-dlp timeout', () => {
    const genStreamFailure = audit.indexOf("if (genDownload?.downloadStatus === 'failed' && genDownload?.extractionStatus === 'ok')");
    const ytDlpTimeout = audit.indexOf("if (ytTimedOut) return 'transient_ytdlp_timeout_or_network'");
    assert.ok(genStreamFailure >= 0 && ytDlpTimeout > genStreamFailure);
    assert.ok(audit.includes("provider_content_not_found_single_sample"));
});

test('audit report records unique platform count separately from sample count', () => {
    assert.ok(audit.includes('uniquePlatforms: new Set(ACTIVE_CASES.map'));
    assert.ok(audit.includes('sampleCountsByPlatform: ACTIVE_CASES.reduce'));
});

test('audit artifacts expose their provider response byte ceiling', () => {
    const metadataAudit = fs.readFileSync(path.join(__dirname, 'platform-metadata-audit.js'), 'utf8');
    assert.ok(audit.includes('maxProviderResponseBytes: DEFAULT_MAX_BYTES'));
    assert.ok(metadataAudit.includes('maxProviderResponseBytes: DEFAULT_MAX_BYTES'));
});
