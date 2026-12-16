'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('YouTube tries yt-dlp first, then GenDownload sequentially, without racing providers', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const policy = fs.readFileSync(path.join(__dirname, '..', 'platform-provider-policy.js'), 'utf8');

  assert.doesNotMatch(source, /require\(['"]\.\/provider-race['"]\)/);
  assert.doesNotMatch(source, /raceProviders\s*\(/);
  assert.match(policy, /youtube:[\s\S]*?primary: 'yt-dlp',[\s\S]*?fallbacks: Object\.freeze\(\['gendownload'\]\)/);

  const youtubeStart = source.indexOf('async function getInfo(');
  const ytDlpPrimary = source.indexOf('const result = await runYtDlp(extractArgs', youtubeStart);
  const genDownloadFallback = source.indexOf("tryGenDownloadProvider('YouTube bloqueó yt-dlp con un desafío anti-bot'", ytDlpPrimary);
  const alternatePlayer = source.indexOf("youtube:player_client=ios,web_safari", genDownloadFallback);

  assert.ok(youtubeStart >= 0 && ytDlpPrimary > youtubeStart, 'yt-dlp must be the first YouTube extractor');
  assert.ok(genDownloadFallback > ytDlpPrimary, 'GenDownload must only run after the yt-dlp challenge');
  assert.ok(alternatePlayer > genDownloadFallback, 'the alternate player is attempted only after GenDownload');
});
