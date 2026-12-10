'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('public/index.html', 'utf8');
const start = html.indexOf('            const fingerprint = value => {');
const endMarker = '            const availableFormats = receivedFormats.filter(format => {';
const endStart = html.indexOf(endMarker, start);
assert.notEqual(start, -1, 'La interfaz debe contener la función fingerprint');
assert.notEqual(endStart, -1, 'La interfaz debe filtrar formatos usando fingerprint');
const end = html.indexOf('            });', endStart);
assert.notEqual(end, -1, 'Debe cerrar el filtro de formatos');
const implementation = html.slice(start, end + '            });'.length);

const realApiFormats = [
  {
    "formatId": "h264_540p_508864-0",
    "provider": "yt-dlp",
    "quality": "576×1006",
    "ext": "mp4",
    "protocol": null,
    "width": 576,
    "height": 1006,
    "fps": 0,
    "rateBps": 508000,
    "rateApproximate": true,
    "rateScope": "unknown",
    "filesize": 592191,
    "videoCodec": "h264",
    "audioCodec": "aac"
  },
  {
    "formatId": "h264_540p_508864-1",
    "provider": "yt-dlp",
    "quality": "576×1006",
    "ext": "mp4",
    "protocol": null,
    "width": 576,
    "height": 1006,
    "fps": 0,
    "rateBps": 508000,
    "rateApproximate": true,
    "rateScope": "unknown",
    "filesize": 592191,
    "videoCodec": "h264",
    "audioCodec": "aac"
  },
  {
    "formatId": "h264_540p_1186582-0",
    "provider": "yt-dlp",
    "quality": "576×1006",
    "ext": "mp4",
    "protocol": null,
    "width": 576,
    "height": 1006,
    "fps": 0,
    "rateBps": 1186000,
    "rateApproximate": true,
    "rateScope": "unknown",
    "filesize": 1380885,
    "videoCodec": "h264",
    "audioCodec": "aac"
  },
  {
    "formatId": "h264_540p_1186582-1",
    "provider": "yt-dlp",
    "quality": "576×1006",
    "ext": "mp4",
    "protocol": null,
    "width": 576,
    "height": 1006,
    "fps": 0,
    "rateBps": 1186000,
    "rateApproximate": true,
    "rateScope": "unknown",
    "filesize": 1380885,
    "videoCodec": "h264",
    "audioCodec": "aac"
  }
];

function runDeduplication(input) {
  const context = { receivedFormats: input, Set, JSON, Array, Object };
  vm.runInNewContext(implementation + '\nresult = availableFormats;', context);
  return Array.from(context.result);
}

test('elimina duplicados exactos ignorando solo formatId y conserva el primer ID', () => {
  const result = runDeduplication(realApiFormats);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map(format => format.formatId), [
    'h264_540p_508864-0',
    'h264_540p_1186582-0'
  ]);
});

test('conserva variantes que difieren en cualquier atributo distinto de formatId', () => {
  const base = realApiFormats[0];
  const variants = [
    base,
    {...base, formatId:'different-id-only'},
    {...base, formatId:'different-bitrate', rateBps:600000},
    {...base, formatId:'different-size', filesize:700000},
    {...base, formatId:'different-codec', videoCodec:'av1'},
    {...base, formatId:'different-fps', fps:60},
    {...base, formatId:'different-container', ext:'webm'},
    {...base, formatId:'different-protocol', protocol:'https'}
  ];
  const result = runDeduplication(variants);
  assert.equal(result.length, 7);
  assert.deepEqual(result.map(format => format.formatId), [
    'h264_540p_508864-0',
    'different-bitrate',
    'different-size',
    'different-codec',
    'different-fps',
    'different-container',
    'different-protocol'
  ]);
});

test('no altera el objeto original ni el formatId de las opciones retenidas', () => {
  const input = realApiFormats.map(format => ({...format}));
  const before = JSON.stringify(input);
  const result = runDeduplication(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(result[0].formatId, input[0].formatId);
  assert.equal(result[1].formatId, input[2].formatId);
});
