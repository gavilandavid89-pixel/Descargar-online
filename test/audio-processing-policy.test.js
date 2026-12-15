'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getMp3ProcessingMode } = require('../audio-processing-policy');

test('evita FFmpeg cuando el origen ya es un MP3 válido', () => {
    assert.equal(getMp3ProcessingMode({ audio: true, audioCodec: 'mp3', formatName: 'mp3' }, '.mp3'), 'passthrough');
});

test('usa stream copy cuando el audio MP3 está dentro de otro contenedor', () => {
    assert.equal(getMp3ProcessingMode({ audio: true, audioCodec: 'mp3', formatName: 'mov,mp4,m4a,3gp,3g2,mj2' }, '.m4a'), 'stream-copy');
});

test('recodifica a MP3 solo cuando el códec de origen es distinto', () => {
    for (const codec of ['aac', 'opus', 'vorbis', 'flac', '']) {
        assert.equal(getMp3ProcessingMode({ audio: true, audioCodec: codec, formatName: 'matroska,webm' }, '.webm'), 'transcode');
    }
});

test('rechaza una fuente sin audio validado', () => {
    assert.throws(() => getMp3ProcessingMode({ audio: false }, '.mp3'), TypeError);
});
