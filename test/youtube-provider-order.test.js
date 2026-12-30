'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getProviderForOption, getPlatformProviderPolicy } = require('../platform-provider-policy');

test('YouTube permite ambas opciones y cada una conserva su proveedor explícito', () => {
    assert.equal(getProviderForOption('youtube', 1), 'yt-dlp');
    assert.equal(getProviderForOption('youtube', 2), 'gendownload');
    assert.equal(Object.hasOwn(getPlatformProviderPolicy('youtube'), 'primary'), false);
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /id="providerOption1"/);
    assert.match(ui, /id="providerOption2"/);
    assert.doesNotMatch(ui, /youtubeOnly|option2\.hidden = youtubeOnly/);
});

test('la extracción no cambia de proveedor y las descargas reutilizan la extracción original', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('async function getInfo(');
    const end = server.indexOf("\\napp.get('/api/download-status", start);
    const getInfo = server.slice(start, end);
    assert.match(getInfo, /selectedProvider \|\| 'yt-dlp'/);
    assert.match(getInfo, /if \(provider === 'gendownload'\)/);
    assert.doesNotMatch(getInfo, /tryGenDownloadProvider|tryIndependentProviderFallback|shouldFallback/);
    assert.match(server, /rememberProviderContext\(diagnosticId, data, context\)/);
    assert.match(server, /providerContextByDiagnosticId\.get/);
});
