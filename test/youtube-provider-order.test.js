'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getPlatformProviderPolicy, canUseFallback } = require('../platform-provider-policy');

test('YouTube usa exclusivamente GenDownload para extraer formatos y descargar', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const policy = getPlatformProviderPolicy('youtube');
  const youtubeStart = server.indexOf('async function getInfo(');
  const primaryStart = server.indexOf("if (platform === 'youtube' && providerPolicy.primary === 'gendownload')", youtubeStart);
  const primaryEnd = server.indexOf('\n    try {', primaryStart);
  const primaryBlock = server.slice(primaryStart, primaryEnd);
  const downloadStart = server.indexOf("if (String(selected.formatId || '').startsWith('gendownload-'))");
  const downloadEnd = server.indexOf('const browserDirectUrl', downloadStart);
  const downloadBlock = server.slice(downloadStart, downloadEnd);

  assert.equal(policy.primary, 'gendownload');
  assert.deepEqual(policy.fallbacks, []);
  assert.equal(canUseFallback('youtube', 'yt-dlp'), false);
  assert.ok(primaryStart > youtubeStart);
  assert.match(primaryBlock, /tryGenDownloadProvider\('GenDownload es el proveedor exclusivo de YouTube'/);
  assert.match(primaryBlock, /if \(primaryGenDownload\) return primaryGenDownload/);
  assert.match(primaryBlock, /throw error/);
  assert.doesNotMatch(primaryBlock, /runYtDlp|yt-dlp/);
  assert.doesNotMatch(downloadBlock, /downloadYoutubeGenDownloadFallback|runYtDlp|yt-dlp/);
  assert.doesNotMatch(server, /raceProviders\s*\(/);
});

test('las plataformas distintas de YouTube usan yt-dlp y GenDownload como fallback', () => {
  const policy = require('../platform-provider-policy');
  for (const platform of Object.keys(policy.PLATFORM_PROVIDER_POLICIES).filter(name => name !== 'youtube')) {
    const entry = policy.getPlatformProviderPolicy(platform);
    assert.equal(entry.primary, 'yt-dlp', platform);
    assert.deepEqual(entry.fallbacks, ['gendownload'], platform);
  }
});
