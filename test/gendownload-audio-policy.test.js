'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { downloadGenDownloadAudioFromInitialUrl } = require('../gendownload-audio-policy');

test('descarga exactamente la pista y el enlace obtenidos en la extracción inicial', async () => {
    const initialFormat = {
        formatId: 'gendownload-audio-7',
        url: 'https://cdn.example/audio.m4a',
        ext: 'm4a',
        bitrateKbps: 128
    };
    const calls = [];
    const result = await downloadGenDownloadAudioFromInitialUrl({
        initialFormat,
        download: async format => {
            calls.push(format);
            return { bytes: 12345, sourceHost: 'cdn.example' };
        }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0], initialFormat);
    assert.equal(result.format, initialFormat);
    assert.equal(result.refreshed, false);
    assert.equal(result.result.bytes, 12345);
});

test('no vuelve a consultar ni renovar si falla la transferencia del enlace inicial', async () => {
    const initialFormat = { formatId: 'gendownload-audio-7', url: 'https://cdn.example/audio.m4a' };
    const failure = new Error('HTTP 403');
    let calls = 0;
    await assert.rejects(downloadGenDownloadAudioFromInitialUrl({
        initialFormat,
        download: async () => { calls++; throw failure; },
        refresh: async () => { throw new Error('no debe existir renovación'); }
    }), error => error === failure);
    assert.equal(calls, 1);
});

test('rechaza una pista sin enlace inicial', async () => {
    let calls = 0;
    await assert.rejects(downloadGenDownloadAudioFromInitialUrl({
        initialFormat: { formatId: 'gendownload-audio-7' },
        download: async () => { calls++; }
    }), /no contiene un enlace descargable/);
    assert.equal(calls, 0);
});
