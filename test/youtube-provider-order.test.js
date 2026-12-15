'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('YouTube uses GenDownload first and never races yt-dlp', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

  assert.doesNotMatch(source, /require\(['"]\.\/provider-race['"]\)/);
  assert.doesNotMatch(source, /raceProviders\s*\(/);

  const youtubePrimary = source.indexOf("if (platform === 'youtube' && providerPolicy.primary === 'gendownload')");
  const genDownloadAttempt = source.indexOf("tryGenDownloadProvider('proveedor principal de YouTube'", youtubePrimary);
  const sequentialYtDlpFallback = source.indexOf('await runYtDlp(extractArgs', youtubePrimary);

  assert.ok(youtubePrimary >= 0, 'YouTube must have an explicit GenDownload-primary branch');
  assert.ok(genDownloadAttempt > youtubePrimary, 'GenDownload must run in the YouTube primary branch');
  assert.ok(sequentialYtDlpFallback > genDownloadAttempt, 'yt-dlp may only run after the GenDownload attempt');
  assert.match(source.slice(youtubePrimary, sequentialYtDlpFallback), /primary-sequential-no-race/);
});
