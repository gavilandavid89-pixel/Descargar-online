'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyMediaPrefix } = require('../media-response-signature');

test('identifies an HLS manifest even when the provider labels it as MP4', () => {
    const manifest = Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:8\n#EXTINF:8.0,\nsegment.ts\n');
    assert.deepEqual(classifyMediaPrefix(manifest), { kind: 'hls-manifest', marker: 'EXTM3U' });
});

test('identifies HTML and JSON error bodies instead of accepting them as media', () => {
    assert.equal(classifyMediaPrefix('<!doctype html><title>Denied</title>').kind, 'non-media-response');
    assert.equal(classifyMediaPrefix('{"error":"unavailable"}').kind, 'non-media-response');
});

test('recognizes ISO BMFF and other common media signatures without reading full files', () => {
    assert.equal(classifyMediaPrefix(Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])).kind, 'iso-bmff');
    assert.equal(classifyMediaPrefix(Buffer.from('RIFF')).kind, 'riff');
    assert.equal(classifyMediaPrefix(Buffer.from('OggS')).kind, 'ogg');
    assert.equal(classifyMediaPrefix(Buffer.from('fLaC')).kind, 'flac');
});

test('leaves unknown binary prefixes unclassified rather than guessing a media type', () => {
    assert.deepEqual(classifyMediaPrefix(Buffer.from([0, 1, 2, 3, 4])), { kind: 'unknown', marker: null });
});
