'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the /api/formats route embeds the matching GenDownload audio URL in its encrypted selection token', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.post('/api/formats'");
    assert.notEqual(start, -1, 'formats route exists');
    const nextRoute = source.indexOf("\napp.", start + 1);
    const route = source.slice(start, nextRoute === -1 ? source.length : nextRoute);

    assert.match(route, /providerContext\?\.providerAudioFormats\?\.find/);
    assert.match(route, /String\(item\.formatId\) === String\(format\.formatId\)/);
    assert.match(route, /toPublicAudioFormat\(format, url, providerAudioFormat, data\.title\)/);
    assert.doesNotMatch(route, /toPublicAudioFormat\(format, url\)\s*\)/);
});
