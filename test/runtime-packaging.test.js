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
    assert.match(docker, /pip install --no-cache-dir "yt-dlp\[default,curl-cffi\]"/);
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'update-ytdlp.sh')), false);
});

test('creator-feed results are cached in the browser session, not in the server process', () => {
    const server = read('server.js');
    const browser = read('public/creator-feed.js');
    assert.doesNotMatch(server, /creatorFeedCache|CREATOR_FEED_CACHE_TTL/);
    assert.match(browser, /cache: new Map\(\)/);
    assert.match(server, /res\.setHeader\('Cache-Control', 'no-store'\)/);
});
