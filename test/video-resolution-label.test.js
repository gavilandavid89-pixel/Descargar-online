'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getVideoResolutionLabel, getVideoResolutionAxis, getVideoResolutionScore, sortVideoFormatsByQuality } = require('../public/video-resolution');

test('YouTube usa H en horizontal y W en vertical', () => {
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 1080 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1920, height: 1080 }, 'youtube'), '');
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080, height: 1920 }, 'youtube'), '');
    assert.equal(getVideoResolutionLabel({ width: 1280, height: 720 }, 'youtube'), '720p');
    assert.equal(getVideoResolutionLabel({ width: 720, height: 1280 }, 'youtube'), '720p');
});

test('YouTube cuadrado puede usar cualquiera de los dos ejes sin insignia', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1080 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080, height: 1080 }, 'youtube'), '');
});

test('YouTube usa la dimensión disponible y la identifica como respaldo', () => {
    assert.equal(getVideoResolutionLabel({ width: 1920 }, 'youtube'), '1920p');
    assert.equal(getVideoResolutionAxis({ width: 1920 }, 'youtube'), 'W');
    assert.equal(getVideoResolutionLabel({ height: 1920 }, 'youtube'), '1920p');
    assert.equal(getVideoResolutionAxis({ height: 1920 }, 'youtube'), 'H');
    assert.equal(getVideoResolutionLabel({ providerReportedWidth: 1280 }, 'youtube'), '1280p');
    assert.equal(getVideoResolutionAxis({ providerReportedWidth: 1280 }, 'youtube'), 'W');
    assert.equal(getVideoResolutionLabel({ providerReportedHeight: 720 }, 'youtube'), '720p');
    assert.equal(getVideoResolutionAxis({ providerReportedHeight: 720 }, 'youtube'), 'H');
});

test('YouTube interpreta las dimensiones de texto en el mismo orden ancho × alto', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1920×1080' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: '720x1280' }, 'youtube'), '720p');
    assert.equal(getVideoResolutionAxis({ quality: '720x1280' }, 'youtube'), '');
});

test('YouTube conserva una etiqueta explícita cuando no hay dimensiones', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1080p' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: 'Archivo original' }, 'youtube'), 'Archivo original');
    assert.equal(getVideoResolutionLabel({}, 'youtube'), '');
});

test('las demás plataformas conservan la política anterior del lado corto', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920 }, 'tiktok'), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 1080 }, 'instagram'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080, height: 1920 }, 'tiktok'), '');
    assert.equal(getVideoResolutionLabel({ height: 1920 }, 'tiktok'), 'Alto: 1920 px');
    assert.equal(getVideoResolutionLabel({ width: 1080 }, 'instagram'), 'Ancho: 1080 px');
});

test('las dimensiones verificadas prevalecen sobre etiquetas contradictorias', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920, quality: '720p' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 720, quality: '1080p' }, 'youtube'), '720p');
});


test('el orden usa la misma calidad normalizada que la etiqueta', () => {
    assert.equal(getVideoResolutionScore({ width: 1080, height: 1920 }, 'youtube'), 1080 ** 2);
    assert.equal(getVideoResolutionScore({ width: 1920, height: 1080 }, 'youtube'), 1080 ** 2);
    assert.equal(getVideoResolutionScore({ width: 1080, height: 1920 }, 'tiktok'), 1080 * 1920);
    assert.equal(getVideoResolutionScore({ providerReportedWidth: 720 }, 'youtube'), 720 ** 2);
    assert.equal(getVideoResolutionScore({ providerReportedHeight: 1080 }, 'youtube'), 1080 ** 2);
    assert.equal(getVideoResolutionScore({ quality: '1920x1080' }, 'youtube'), 1080 ** 2);
    assert.equal(getVideoResolutionScore({ quality: '1080p' }, 'youtube'), 1080 ** 2);
    assert.equal(getVideoResolutionScore({}, 'youtube'), 0);
});

test('el helper respeta los límites de dimensiones que acepta FFprobe', () => {
    assert.equal(getVideoResolutionLabel({ width: 8000, height: 1080 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 8000, height: 1080 }, 'youtube'), 'H');
    assert.equal(getVideoResolutionScore({ width: 8000, height: 1080 }, 'youtube'), 1080 ** 2);
});


test('does not combine partial verified dimensions with contradictory provider labels', () => {
    assert.equal(getVideoResolutionLabel({ width: 1080, quality: '1920x1080' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080, quality: '1920x1080' }, 'youtube'), 'W');
    assert.equal(getVideoResolutionLabel({ height: 1080, quality: '1080x1920' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ height: 1080, quality: '1080x1920' }, 'youtube'), 'H');
});


test('normalizes provider tiers that include FPS suffixes without losing the original label', () => {
    const { getVideoResolutionLabel, getVideoResolutionScore } = require('../public/video-resolution');
    assert.equal(getVideoResolutionLabel({ quality: '1080p60' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionLabel({ quality: '720p30fps' }, 'youtube'), '720p');
    assert.equal(getVideoResolutionScore({ quality: '1080p60' }, 'youtube'), 1080 ** 2);
});


test('non-YouTube keeps FPS-suffixed provider labels unchanged', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1080p60' }, 'tiktok'), '1080p60');
    assert.equal(getVideoResolutionScore({ quality: '1080p60' }, 'tiktok'), 0);
});


test('uses a separate resolution field when the provider quality label is only a p-tier', () => {
    assert.equal(getVideoResolutionLabel({ quality: '1080p', resolution: '1080x1920' }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ quality: '1080p', resolution: '1080x1920' }, 'youtube'), '');
});


test('YouTube labels portrait 8K by W while preserving horizontal 8K by H', () => {
    assert.equal(getVideoResolutionLabel({ width: 4320, height: 7680 }, 'youtube'), '4320p');
    assert.equal(getVideoResolutionAxis({ width: 4320, height: 7680 }, 'youtube'), '');
    assert.equal(getVideoResolutionLabel({ width: 7680, height: 4320 }, 'youtube'), '4320p');
    assert.equal(getVideoResolutionScore({ width: 4320, height: 7680 }, 'youtube'), 4320 ** 2);
});


test('invalid oversized YouTube dimension strings do not receive a resolution sort score', () => {
    assert.equal(getVideoResolutionScore({ quality: '7680x7680' }, 'youtube'), 0);
});


test('YouTube 4K category labels normalize to their p tier', () => {
    assert.equal(getVideoResolutionLabel({ quality: '4K' }, 'youtube'), '2160p');
    assert.equal(getVideoResolutionScore({ quality: '4K' }, 'youtube'), 2160 ** 2);
});


test('ambiguous YouTube 2K labels remain literal until dimensions are known', () => {
    assert.equal(getVideoResolutionLabel({ quality: '2K' }, 'youtube'), '2K');
    assert.equal(getVideoResolutionScore({ quality: '2K' }, 'youtube'), 0);
});

test('TikTok uses yt-dlp provider priority order, highest-priority format first', () => {
    const formats = [
        { formatId: 'provider-low', providerIndex: 0, width: 360, height: 640, bitrateKbps: 900 },
        { formatId: 'provider-middle', providerIndex: 1, width: 720, height: 1280, bitrateKbps: 1800 },
        { formatId: 'provider-high', providerIndex: 2, width: 540, height: 960, bitrateKbps: 1200 }
    ];
    assert.deepEqual(sortVideoFormatsByQuality(formats, 'tiktok').map(f => f.formatId),
        ['provider-high', 'provider-middle', 'provider-low']);
});

test('TikTok keeps the own web extractor fallback order unchanged', () => {
    const formats = [
        { formatId: 'fallback-best', height: 1080, bitrateKbps: 4000 },
        { formatId: 'fallback-next', height: 720, bitrateKbps: 2000 }
    ];
    assert.deepEqual(sortVideoFormatsByQuality(formats, 'tiktok').map(f => f.formatId),
        ['fallback-best', 'fallback-next']);
});

test('Facebook and Instagram preserve yt-dlp provider order without quality re-sorting', () => {
    const formats = [
        { formatId: 'provider-first', providerIndex: 0, width: 720, height: 540, bitrateKbps: 300 },
        { formatId: 'provider-second', providerIndex: 1, width: 960, height: 720, bitrateKbps: 1800 },
        { formatId: 'provider-third', providerIndex: 2, width: 1440, height: 1080, bitrateKbps: 900 }
    ];
    for (const platform of ['facebook', 'instagram']) {
        assert.deepEqual(sortVideoFormatsByQuality(formats, platform).map(f => f.formatId),
            ['provider-first', 'provider-second', 'provider-third']);
    }
});
