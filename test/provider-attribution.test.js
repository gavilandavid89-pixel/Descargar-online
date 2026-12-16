'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeProviderEvidence } = require('./provider-attribution');

test('does not infer a provider from opaque public format IDs', () => {
  // Public IDs are deliberately opaque and are not provider evidence.
  const result = summarizeProviderEvidence([], 'gendownload');
  assert.equal(result.primaryWorked, false);
  assert.equal(result.selectedProvider, null);
  assert.equal(result.fallbackUsed, false);
  assert.deepEqual(result.fallbackAttempts, []);
});

test('reports the selected provider only from correlated server selection evidence', () => {
  const result = summarizeProviderEvidence([
    { marker: '[provider attempt success]', provider: 'gendownload', role: 'primary', formats: 4, elapsedMs: 120 },
    { marker: '[download selection]', extractionProvider: 'gendownload' }
  ], 'gendownload');
  assert.equal(result.primaryWorked, true);
  assert.equal(result.selectedProvider, 'gendownload');
  assert.equal(result.fallbackUsed, false);
});

test('does not claim a fallback merely because an opaque format token exists', () => {
  const result = summarizeProviderEvidence([
    { marker: '[provider attempt success]', provider: 'gendownload', role: 'primary', formats: 4 },
    { marker: '[provider fallback success]', provider: 'yt-dlp', formats: 3 }
  ], 'gendownload');
  assert.equal(result.selectedProvider, null);
  assert.equal(result.fallbackUsed, false);
});

test('marks fallback as used only when server selection confirms that successful fallback', () => {
  const result = summarizeProviderEvidence([
    { marker: '[provider attempt success]', provider: 'gendownload', role: 'primary', formats: 0 },
    { marker: '[provider fallback success]', provider: 'yt-dlp', formats: 3 },
    { marker: '[download selection]', extractionProvider: 'yt-dlp' }
  ], 'gendownload');
  assert.equal(result.primaryWorked, false);
  assert.equal(result.selectedProvider, 'yt-dlp');
  assert.equal(result.fallbackUsed, true);
  assert.equal(result.fallbackProvider, 'yt-dlp');
});

test('reports a YouTube download fallback attempt even when yt-dlp is blocked', () => {
  const result = summarizeProviderEvidence([
    { marker: '[provider attempt success]', provider: 'gendownload', role: 'primary', formats: 7, elapsedMs: 77599 },
    { marker: '[youtube download fallback started]', provider: 'yt-dlp', reason: 'gendownload_stream_failed' },
    { marker: '[youtube download fallback failed]', provider: 'yt-dlp', code: 'LOGIN_REQUIRED', message: 'Sign in to confirm you are not a bot' }
  ], 'gendownload');
  assert.equal(result.primaryWorked, true);
  assert.equal(result.fallbackUsed, false);
  assert.equal(result.fallbackProvider, null);
  assert.deepEqual(result.fallbackAttempts.map(attempt => [attempt.provider, attempt.status]), [
    ['yt-dlp', 'started'],
    ['yt-dlp', 'failed']
  ]);
});

test('counts a successful YouTube download fallback as a rescue even when GenDownload extracted formats', () => {
  const result = summarizeProviderEvidence([
    { marker: '[provider attempt success]', provider: 'gendownload', role: 'primary', formats: 7 },
    { marker: '[youtube download fallback started]', provider: 'yt-dlp' },
    { marker: '[youtube download fallback success]', provider: 'yt-dlp' }
  ], 'gendownload');
  assert.equal(result.primaryWorked, true);
  assert.equal(result.fallbackUsed, true);
  assert.equal(result.fallbackProvider, 'yt-dlp');
});
