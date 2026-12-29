'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('obsolete BgUtils PO Token sidecar and plugin are absent from the runtime image', () => {
    const docker = read('Dockerfile');
    const entrypoint = read('entrypoint.sh');
    const server = read('server.js');
    assert.doesNotMatch(docker + entrypoint + server, /bgutil|PO Token|pot-provider|player_client=mweb|playerClient: 'mweb'|logYoutubePoTokenDiagnostics|4416/i);
});

test('container startup never downloads or updates yt-dlp packages', () => {
    const entrypoint = read('entrypoint.sh');
    assert.doesNotMatch(entrypoint, /update-ytdlp\.sh|curl|pip install|deno run/i);
    assert.match(entrypoint, /exec "\$@"/);
    const docker = read('Dockerfile');
    assert.match(docker, /YTDLP_BINARY=\/app\/yt_dlp_instrumented\.py/);
    assert.doesNotMatch(docker, /yt-dlp_linux|\/usr\/local\/bin\/yt-dlp|update-ytdlp\.sh/);
    assert.match(docker, /pip install --no-cache-dir "yt-dlp\[default,curl-cffi\]==2026\.12\.12"/);
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'update-ytdlp.sh')), false);
});

test('all reusable analysis caches stay in the browser; the server keeps only request-scoped provider context', () => {
    const server = read('server.js');
    const browser = read('public/creator-feed.js');
    const downloadCache = read('public/download-cache.js');
    assert.doesNotMatch(server, /infoCache|INFO_CACHE_TTL|tiktokDirectCache|creatorFeedCache|CREATOR_FEED_CACHE_TTL/);
    assert.match(server, /const providerContextByData = new WeakMap\(\)/);
    assert.match(server, /providerContextByData\.set\(data, cacheEntry\)/);
    assert.doesNotMatch(server, /providerContextByData\.set\(analysisCacheEntry\.data/);
    assert.match(server, /providerAudioFormats: \[\]/);
    assert.doesNotMatch(server, /providerRawMetadata|rawProviderMetadata/);
    assert.match(server, /function releaseGenDownloadAnalysisProviderUrls\(job\)/);
    assert.match(server, /entry\.providerFormats = \[\]/);
    assert.match(server, /entry\.providerAudioFormats = \[\]/);
    assert.match(server, /releaseGenDownloadAnalysisProviderUrls\(job\)/);
    assert.match(server, /const info = await getInfo\(url, platform, true/);
    assert.match(server, /const providerContext = providerContextByData\.get\(info\)/);
    assert.match(server, /sourceUrl, formatId: internalId, diagnosticId, providerName, expiresAt: permissionExpiresAt/);
    assert.doesNotMatch(server, /cacheEntry:\s*tokenCacheEntry|requestedCacheEntry|tokenEntry\.cacheEntry/);
    assert.match(browser, /cache: new Map\(\)/);
    assert.match(downloadCache, /indexedDB/);
    assert.match(server, /res\.setHeader\('Cache-Control', 'no-store'\)/);
});
