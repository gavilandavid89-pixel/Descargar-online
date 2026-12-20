'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tryIndependentProviderFallback } = require('../provider-fallback');

const blockedProviderErrors = [
    ['HTTP 403', Object.assign(new Error('HTTP 403 Forbidden'), { status: 403 })],
    ['HTTP 429', Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429 })],
    ['login required', Object.assign(new Error('login required'), { code: 'LOGIN_REQUIRED' })],
    ['verification required', Object.assign(new Error('verification required'), { code: 'VERIFICATION_REQUIRED' })],
    ['audience restriction', Object.assign(new Error('audience restricted'), { code: 'AUDIENCE_RESTRICTED' })],
    ['private content', Object.assign(new Error('private video'), { code: 'PRIVATE_VIDEO' })]
];

for (const [label, primaryError] of blockedProviderErrors) {
    test('un fallo independiente de yt-dlp (' + label + ') invoca realmente GenDownload', async () => {
        const calls = [];
        const result = await tryIndependentProviderFallback({
            platform: 'tiktok',
            primaryError,
            fallback: async reason => {
                calls.push(reason);
                return { provider: 'gendownload', formats: [{ formatId: 'fallback-1' }] };
            }
        });
        assert.equal(calls.length, 1, 'el segundo proveedor debe ejecutarse exactamente una vez');
        assert.equal(calls[0], primaryError.message);
        assert.equal(result.provider, 'gendownload');
        assert.equal(result.formats.length, 1);
    });
}

test('el fallback respeta la política exclusiva de YouTube', async () => {
    let calls = 0;
    const result = await tryIndependentProviderFallback({
        platform: 'youtube',
        primaryError: new Error('GenDownload failed'),
        fallback: async () => { calls += 1; return { provider: 'yt-dlp' }; }
    });
    assert.equal(result, null);
    assert.equal(calls, 0);
});

test('una plataforma sin fallback configurado no invoca otro proveedor', async () => {
    let calls = 0;
    const result = await tryIndependentProviderFallback({
        platform: 'unknown',
        primaryError: new Error('provider blocked'),
        fallback: async () => { calls += 1; return { provider: 'gendownload' }; }
    });
    assert.equal(result, null);
    assert.equal(calls, 0);
});

test('la cancelación del cliente nunca inicia un proveedor secundario', async () => {
    const controller = new AbortController();
    controller.abort(new Error('client disconnected'));
    let calls = 0;
    await assert.rejects(
        tryIndependentProviderFallback({
            platform: 'instagram',
            primaryError: new Error('HTTP 403'),
            signal: controller.signal,
            fallback: async () => { calls += 1; return {}; }
        }),
        /HTTP 403/
    );
    assert.equal(calls, 0);
});

test('un fallo del proveedor secundario se propaga al llamador para su clasificación', async () => {
    const fallbackError = new Error('GenDownload HTTP 429');
    await assert.rejects(
        tryIndependentProviderFallback({
            platform: 'facebook',
            primaryError: new Error('yt-dlp HTTP 403'),
            fallback: async () => { throw fallbackError; }
        }),
        error => error === fallbackError
    );
});

test('getInfo conecta el helper ejecutable en errores, restricciones de disponibilidad y formatos vacíos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("require('./provider-fallback')"));
    assert.ok(server.includes('tryIndependentProviderFallback({'));
    const getInfoStart = server.indexOf('async function getInfo(');
    const getInfoEnd = server.indexOf("app.get('/api/download-status", getInfoStart);
    const getInfo = server.slice(getInfoStart, getInfoEnd);
    assert.ok(getInfo.includes('primaryError, signal'));
    assert.ok(getInfo.includes('primaryError: error, signal'));
    assert.ok(getInfo.includes("primaryError: new Error('yt-dlp returned no usable formats')"));
    assert.ok(getInfo.includes("fallback: reason => tryGenDownloadProvider(reason)"));
    assert.ok(getInfo.includes('throw createProviderUnavailableError(primaryError)'));
    assert.ok(getInfo.includes('throw createProviderUnavailableError(error)'));
    assert.ok(getInfo.includes('throw createProviderUnavailableError(new Error('));
});
