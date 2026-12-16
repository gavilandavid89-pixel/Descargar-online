'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAnalysisMetrics } = require('./analysis-metrics');

test('counts a usable extraction as analyzed even when auxiliary FFprobe fails', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'v1', quality: '720p' }, { formatId: 'v2', quality: '480p' }],
    elapsedMs: 1800,
    providerElapsedMs: 1200,
    enrichment: { total: 2, completed: 2, failed: 2, elapsedMs: 9000 }
  });
  assert.equal(result.outcome, 'analyzed');
  assert.equal(result.usableFormats, 2);
  assert.equal(result.enrichmentOutcome, 'failed');
  assert.equal(result.failureCode, null);
});

test('keeps partial metadata separate from a successful format extraction', () => {
  const result = buildAnalysisMetrics({
    formats: [
      { formatId: 'v1', quality: '1080p', metadataVerified: true, width: 1080, height: 1920 },
      { formatId: 'v2', quality: '720p', qualityUnverified: true }
    ],
    elapsedMs: 2200,
    enrichment: { total: 2, completed: 1, failed: 1, elapsedMs: 5000 }
  });
  assert.equal(result.outcome, 'analyzed');
  assert.equal(result.verifiedFormats, 1);
  assert.equal(result.unverifiedFormats, 1);
  assert.equal(result.enrichmentOutcome, 'incomplete');
});

test('reports a partial extraction only when some returned entries are unusable', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'v1', quality: '720p' }, {}],
    elapsedMs: 700
  });
  assert.equal(result.outcome, 'partial');
  assert.equal(result.usableFormats, 1);
  assert.equal(result.returnedFormats, 2);
});

test('reports no result and retains the internal failure reason', () => {
  const result = buildAnalysisMetrics({
    formats: [],
    elapsedMs: 60000,
    providerElapsedMs: 59000,
    failureCode: 'LOGIN_REQUIRED',
    failureReason: 'YouTube requires login'
  });
  assert.equal(result.outcome, 'no_result');
  assert.equal(result.failureCode, 'LOGIN_REQUIRED');
  assert.equal(result.failureReason, 'YouTube requires login');
});

test('does not mark platforms without enrichment probes as failed', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'ig-1', quality: '720p' }],
    elapsedMs: 900
  });
  assert.equal(result.outcome, 'analyzed');
  assert.equal(result.enrichmentOutcome, 'not_applicable');
  assert.equal(result.enrichmentElapsedMs, null);
});

test('preserves zero-duration timings and distinguishes completed enrichment', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'v1', metadataVerified: true, width: 1920, height: 1080 }],
    elapsedMs: 0,
    providerElapsedMs: 0,
    enrichment: { total: 1, completed: 1, failed: 0, elapsedMs: 0 }
  });
  assert.equal(result.elapsedMs, 0);
  assert.equal(result.providerElapsedMs, 0);
  assert.equal(result.enrichmentOutcome, 'complete');
});

test('does not convert unavailable timings into zero milliseconds', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'v1', quality: '720p' }],
    elapsedMs: null,
    providerElapsedMs: undefined
  });
  assert.equal(result.elapsedMs, null);
  assert.equal(result.providerElapsedMs, null);
});

test('reports completed remote probes separately from first useful response', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'v1', quality: '720p' }, { formatId: 'v2', quality: '480p' }],
    elapsedMs: 1800,
    providerElapsedMs: 1200,
    enrichment: { total: 2, completed: 2, verified: 2, failed: 0, elapsedMs: 3000 },
    totalAnalysisElapsedMs: 6000
  });
  assert.equal(result.firstUsefulResponseMs, 1800);
  assert.equal(result.totalAnalysisElapsedMs, 6000);
  assert.equal(result.metadataVerifiedFormats, 0);
  assert.equal(result.enrichmentVerifiedFormats, 2);
  assert.equal(result.enrichmentFailedFormats, 0);
  assert.equal(result.enrichmentOutcome, 'complete');
});

test('classifies partially successful remote verification as partial', () => {
  const result = buildAnalysisMetrics({
    formats: [{ formatId: 'v1', quality: '720p' }, { formatId: 'v2', quality: '480p' }],
    enrichment: { total: 2, completed: 2, verified: 1, failed: 1, elapsedMs: 2500 }
  });
  assert.equal(result.enrichmentOutcome, 'partial');
  assert.equal(result.enrichmentVerifiedFormats, 1);
  assert.equal(result.enrichmentFailedFormats, 1);
});
