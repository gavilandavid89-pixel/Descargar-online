'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { getPlatformProviderPolicy, canUseFallback } = require('../platform-provider-policy');

test('YouTube remains exclusive to GenDownload', () => {
    const policy = getPlatformProviderPolicy('youtube');
    assert.equal(policy.primary, 'gendownload');
    assert.equal(policy.metadataProvider, 'gendownload');
    assert.deepEqual(policy.fallbacks, []);
});

test('known non-YouTube platforms use yt-dlp first and GenDownload only when configured', () => {
    for (const platform of ['douyin', 'reddit', 'xhamster', 'adult_extra', 'generic']) {
        const policy = getPlatformProviderPolicy(platform);
        assert.equal(policy.primary, 'yt-dlp', platform);
        assert.equal(policy.metadataProvider, 'yt-dlp', platform);
        assert.equal(canUseFallback(platform, 'gendownload'), true, platform);
    }
});

test('Tube8 keeps yt-dlp but skips GenDownload while its own support list marks it broken', () => {
    const policy = getPlatformProviderPolicy('tube8');
    assert.equal(policy.primary, 'yt-dlp');
    assert.equal(policy.metadataProvider, 'yt-dlp');
    assert.deepEqual(policy.fallbacks, []);
    assert.equal(canUseFallback('tube8', 'gendownload'), false);
});

test('server uses explicit Tube8 detection and executes only configured fallbacks', () => {
    const server = fs.readFileSync(require.resolve('../server'), 'utf8');
    assert.ok(server.includes("host === 'tube8.com'"));
    assert.ok(server.includes("host === 'tube8.fr'"));
    assert.ok(server.includes("return ['xhamster', 'pornhub', 'xvideos', 'tube8', 'adult_extra', 'redgifs'].includes"));
    assert.ok(server.includes("if (!canUseFallback(platform, 'gendownload'))"));
    assert.ok(server.includes("tryConfiguredGenDownloadFallback"));
    assert.ok(server.includes("getPlatformProviderPolicy(platform).primary === 'gendownload'"));
});
