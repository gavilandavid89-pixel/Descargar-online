'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isAdvertisableVideoFormat, selectExactVideoFormat } = require('../download-quality-policy');

test('a GenDownload format with unknown dimensions or audio stays hidden until verified', () => {
    const unknown = {
        formatId: 'gendownload-4', height: 0, width: null,
        quality: 'Video', qualityUnverified: true, hasAudio: null
    };
    assert.equal(isAdvertisableVideoFormat(unknown), false);
    assert.equal(selectExactVideoFormat([unknown], 0, 'gendownload-4'), unknown, 'un enlace válido con calidad desconocida sigue siendo seleccionable');
    assert.throws(
        () => selectExactVideoFormat([unknown], 1080, 'gendownload-4'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE'
    );
    const verified = {
        ...unknown, height: 720, width: 1280,
        qualityUnverified: false, metadataVerified: true, hasAudio: true
    };
    assert.equal(isAdvertisableVideoFormat(verified), true);
    assert.equal(selectExactVideoFormat([verified], 720, 'gendownload-4'), verified);
});

test('unknown-resolution selection is never permitted without a verified exact format', () => {
    assert.throws(
        () => selectExactVideoFormat([{ formatId: 'gendownload-4', height: 0, qualityUnverified: true }], 0),
        error => error.code === 'INVALID_REQUESTED_QUALITY'
    );
});


test('Opción 2 publica las etiquetas originales de GenDownload como opciones independientes', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /providerOption === 2 && selectedProvider === 'gendownload'/);
    assert.match(server, /selectionMode: 'provider-format', category: 'provider', height: 0/);
    assert.match(server, /rawLabel: label, rawExt: ext, rawType: 'video'/);
    assert.match(server, /currentLabel !== String\(requestedTokenEntry\.rawLabel/);
    assert.match(server, /currentExt !== String\(requestedTokenEntry\.rawExt/);
    assert.match(ui, /const providerOptions = Array\.isArray\(data\.providerOptions\)/);
    assert.match(ui, /ejecutarDescargaDirecta\(0, format\.formatId, 'provider'\)/);
    assert.match(ui, /label\.textContent = String\(format\.label \|\| format\.quality/);
});

test('Opción 2 no inventa resolución ni audio para formatos originales incompletos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /height > 0 \? \(height \+ 'p'\) : 'Formato del proveedor'/);
    assert.match(server, /const hasAudio = typeof internalFormat\.hasAudio === 'boolean'/);
    assert.match(server, /if \(format\.hasAudio === false\) details\.push\('Sin audio'\)/);
    assert.match(server, /selected\.providerRawCanMerge = false/);
    assert.match(server, /selected\.providerRawSelection = true/);
    assert.match(server, /if \(videoFile\.audio \|\| selected\.providerRawSelection === true\)/);
    assert.match(server, /!videoFile\.audio && !audioFile &&[\s\S]*?selected\.providerRawCanMerge === true/);
    assert.match(server, /provider-raw-audio-validation/);
});

test('GenDownload puede entregar directamente un vídeo mudo si el enlace es seguro y progresivo', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const directStart = server.indexOf('async function getBrowserDirectDecision(');
    const directEnd = server.indexOf('if (context.providerName === \'yt-dlp\')', directStart);
    const directBlock = server.slice(directStart, directEnd);
    assert.doesNotMatch(directBlock, /audio_presence_unverified/);
    assert.match(directBlock, /providerFormat\.rawType|providerFormat\.url/);
    assert.match(directBlock, /sequential_stream_endpoint_requires_server_delivery/);
    assert.match(server, /res\.redirect\(302, browserDirectUrl\)/);
});


test('Opción 2 no vuelve a categorías si GenDownload no entrega formatos originales', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /providerOptions,[\s\S]*?Esta opción no entregó enlaces de descarga\. Por favor, prueba otra opción\./);
    assert.match(ui, /if \(Array\.isArray\(data\.providerOptions\)\)/);
});


test('Opción 2 conserva variantes con la misma etiqueta si difieren sus metadatos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /rawFingerprint/);
    assert.match(server, /currentFingerprint !== String\(requestedTokenEntry\.rawFingerprint/);
    assert.match(ui, /filter\(key => !\['formatId', 'permissionExpiresAt', 'providerUrlExpiresAt'\]\.includes\(key\)\)/);
    assert.match(ui, /details\.push\(width \+ '×' \+ height \+ ' px'\)/);
    assert.match(ui, /details\.push\(Number\(format\.fps\) \+ ' fps'\)/);
    assert.match(ui, /format\.videoCodec/);
    assert.match(ui, /format\.audioBitrateKbps/);
});
