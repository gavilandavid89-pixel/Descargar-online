'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PROVIDER_ATTEMPT_TIMEOUT_MS, getAuditProviderPlan } = require('./provider-audit-policy');
test('each provider receives an independent 120-second attempt budget', () => {
  assert.equal(PROVIDER_ATTEMPT_TIMEOUT_MS, 120000);
  assert.deepEqual(getAuditProviderPlan('x'), ['yt-dlp', 'gendownload']);
  assert.deepEqual(getAuditProviderPlan('tube8'), ['yt-dlp', 'gendownload']);
  for (const platform of ['redtube', 'youporn', 'spankbang', 'eporner', 'tnaflix', 'xnxx']) {
    assert.deepEqual(getAuditProviderPlan(platform), ['yt-dlp', 'gendownload'], platform);
  }
});
test('YouTube audit is exclusive to GenDownload', () => {
  assert.deepEqual(getAuditProviderPlan('youtube'), ['gendownload']);
});
test('audit harnesses record separate provider budgets and independent capability modes', () => {
  const download = fs.readFileSync(require.resolve('./platform-download-audit'), 'utf8');
  const metadata = fs.readFileSync(require.resolve('./platform-metadata-audit'), 'utf8');
  assert.match(download, /independent_capability_audit/);
  assert.match(download, /mediaBudgetMs = Math\.max\(1, GEN_MEDIA_TIMEOUT - \(Date\.now\(\) - attemptStartedAt\)\)/);
  assert.match(metadata, /independent_capability_audit/);
  assert.match(metadata, /YTDLP_TIMEOUT = Number\(process\.env\.YTDLP_METADATA_TIMEOUT_MS\) \|\| PROVIDER_ATTEMPT_TIMEOUT_MS/);
});
test('workflow audit timeouts are 120 seconds per provider', () => {
  for (const path of ['../.github/workflows/platform-download-audit.yml', '../.github/workflows/platform-metadata-audit.yml']) {
    const workflow = fs.readFileSync(require.resolve(path), 'utf8');
    assert.match(workflow, /GEN_DOWNLOAD_AUDIT_TIMEOUT_MS: 120000/);
    assert.match(workflow, /YTDLP_(?:DOWNLOAD|METADATA)_TIMEOUT_MS: 120000/);
  }
});
