'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PLATFORM_PROVIDER_POLICIES, getPlatformProviderPolicy, getProviderForOption } = require('../platform-provider-policy');

test('Opción 1 siempre selecciona yt-dlp y Opción 2 siempre selecciona GenDownload', () => {
    for (const platform of [...Object.keys(PLATFORM_PROVIDER_POLICIES), 'unknown-platform']) {
        assert.equal(getProviderForOption(platform, 1), 'yt-dlp', platform);
        assert.equal(getProviderForOption(platform, 2), 'gendownload', platform);
    }
    assert.equal(getProviderForOption('youtube', 0), null);
    assert.equal(getProviderForOption('youtube', 3), null);
});

test('la política por plataforma solo ordena calidades y no define proveedores principales ni respaldos', () => {
    for (const policy of Object.values(PLATFORM_PROVIDER_POLICIES)) {
        assert.equal(Object.hasOwn(policy, 'primary'), false);
        assert.equal(Object.hasOwn(policy, 'fallbacks'), false);
    }
    assert.equal(Object.hasOwn(getPlatformProviderPolicy('unknown-platform'), 'primary'), false);
});
