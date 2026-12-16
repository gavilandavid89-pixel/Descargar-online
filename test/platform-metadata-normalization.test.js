'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
    getPlatformProviderPolicy,
    canUseFallback
} = require('../platform-provider-policy');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function extractFunction(name) {
    const start = server.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `Debe existir ${name}`);
    const nextFunction = server.indexOf('\nfunction ', start + 1);
    const nextAsyncFunction = server.indexOf('\nasync function ', start + 1);
    const ends = [nextFunction, nextAsyncFunction].filter(index => index !== -1);
    const end = ends.length ? Math.min(...ends) : server.length;
    return server.slice(start, end).trim();
}

const normalizers = [
    'getFormatHeight',
    'getFormatWidth',
    'normalizeFormats',
    'normalizeAudioFormats'
].map(extractFunction).join('\n');

function normalize(input, platform) {
    const context = { input, platform, Number, String, Boolean, Array, Object };
    vm.runInNewContext(
        normalizers + '\nresult = normalizeFormats(input, platform); audio = normalizeAudioFormats(input);',
        context
    );
    return {
        formats: JSON.parse(JSON.stringify(context.result)),
        audio: JSON.parse(JSON.stringify(context.audio))
    };
}

const remainingPlatforms = [
    'x', 'douyin', 'reddit',
    'xhamster', 'pornhub', 'xvideos', 'redgifs', 'adult_extra',
    'generic'
];

test('las plataformas restantes tienen prioridad explícita y no heredan respaldos por accidente', () => {
    for (const platform of remainingPlatforms) {
        const policy = getPlatformProviderPolicy(platform);
        assert.equal(policy.primary, 'yt-dlp', platform);
        assert.equal(policy.metadataProvider, 'yt-dlp', platform);
    }
    for (const platform of ['reddit', 'xhamster', 'pornhub', 'xvideos', 'redgifs', 'adult_extra', 'generic']) {
        assert.deepEqual(getPlatformProviderPolicy(platform).fallbacks, [], platform);
        assert.equal(canUseFallback(platform, 'gendownload'), false, platform);
        assert.equal(canUseFallback(platform, 'cobalt'), false, platform);
    }
    for (const platform of ['x', 'douyin']) {
        assert.deepEqual(getPlatformProviderPolicy(platform).fallbacks, ['gendownload'], platform);
        assert.equal(canUseFallback(platform, 'gendownload'), true, platform);
    }
});

test('normaliza formatos de cada plataforma restante aunque falten metadatos opcionales', () => {
    for (const platform of remainingPlatforms) {
        const raw = {
            formats: [
                null,
                undefined,
                [],
                {},
                {
                    format_id: 'video-720',
                    height: 720,
                    width: null,
                    fps: null,
                    ext: null,
                    vcodec: 'h264',
                    acodec: null,
                    filesize: null,
                    filesize_approx: null,
                    tbr: null,
                    vbr: null,
                    abr: null
                }
            ]
        };
        const result = normalize(raw, platform);
        assert.equal(result.formats.length, 1, platform);
        assert.equal(result.formats[0].formatId, 'video-720', platform);
        assert.equal(result.formats[0].height, 720, platform);
        assert.equal(result.formats[0].width, null, platform);
        assert.equal(result.formats[0].fps, null, platform);
        assert.equal(result.formats[0].ext, '', platform);
        assert.equal(result.formats[0].filesize, null, platform);
        assert.equal(result.formats[0].hasAudio, null, platform);
        assert.equal(result.formats[0].bitrateKbps, 0, platform);
    }
});

test('tolera respuesta nula, formatos ausentes, null y arrays vacíos', () => {
    for (const input of [null, undefined, {}, { formats: null }, { formats: [] }, { formats: [null, undefined, {}, []] }]) {
        const result = normalize(input, 'reddit');
        assert.deepEqual(result.formats, []);
        assert.deepEqual(result.audio, []);
    }
});

test('conserva pista de audio separada y trata metadatos nulos como desconocidos', () => {
    const result = normalize({
        formats: [
            null,
            { format_id: 'video', height: 1080, width: 1920, vcodec: 'avc1', acodec: 'none', ext: 'mp4' },
            { format_id: 'audio', vcodec: 'none', acodec: 'opus', ext: 'webm', abr: null, asr: null, audio_channels: null, filesize: null }
        ]
    }, 'douyin');
    assert.equal(result.formats.length, 1);
    assert.equal(result.formats[0].canCombineAudio, true);
    assert.equal(result.formats[0].hasAudio, false);
    assert.equal(result.audio.length, 1);
    assert.equal(result.audio[0].audioCodec, 'opus');
    assert.equal(result.audio[0].bitrateKbps, null);
    assert.equal(result.audio[0].sampleRateHz, null);
    assert.equal(result.audio[0].channels, null);
    assert.equal(result.audio[0].filesize, null);
});

test('las comprobaciones de disponibilidad adulta toleran un objeto de extracción nulo', () => {
    const adultCheckStart = server.indexOf('if (isAdultVideoPlatform(platform)) {', server.indexOf('async function getInfo('));
    const adultCheckEnd = server.indexOf('const formats = normalizeFormats(output, platform);', adultCheckStart);
    assert.ok(adultCheckStart >= 0);
    assert.ok(adultCheckEnd > adultCheckStart);
    const adultCheck = server.slice(adultCheckStart, adultCheckEnd);
    assert.match(adultCheck, /output\?\.availability/);
    assert.match(adultCheck, /Array\.isArray\(output\?\.formats\)/);
    assert.doesNotMatch(adultCheck, /output\.formats/);
});
