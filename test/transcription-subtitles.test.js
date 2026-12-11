'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseSubtitleText, tryExtractSubtitles } = require('../transcription/subtitles');

test('normaliza VTT y SRT a texto sin marcas de tiempo ni etiquetas', () => {
    const input = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Speaker>Hola &amp; bienvenidos</v>\n\n2\n00:00:02,000 --> 00:00:03,000\nHola &amp; bienvenidos\n\n00:00:03.000 --> 00:00:04.000\nEste es otro bloque';
    assert.equal(parseSubtitleText(input), 'Hola & bienvenidos\nEste es otro bloque');
});

test('usa el extractor genérico de yt-dlp para fuentes de distintos sitios', async () => {
    for (const sourceUrl of ['https://vimeo.com/123456789', 'https://www.tiktok.com/@sample/video/123456789']) {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'subtitle-generic-'));
        try {
            let invokedArgs;
            const result = await tryExtractSubtitles({
                sourceUrl, outputDirectory: directory, binary: 'fake-yt-dlp',
                runProcess: async (_binary, args) => {
                    invokedArgs = args;
                    await fs.writeFile(path.join(directory, 'captions.es.vtt'),
                        'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nTexto de prueba para este sitio');
                }
            });
            assert.ok(result);
            assert.equal(result.language, 'es');
            assert.match(result.text, /Texto de prueba/);
            assert.ok(invokedArgs.includes('--write-subs'));
            assert.ok(invokedArgs.includes('--write-auto-subs'));
            assert.ok(invokedArgs.includes('all'));
            assert.equal(invokedArgs.at(-1), sourceUrl);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    }
});

test('si el sitio no ofrece subtítulos, permite continuar con reconocimiento de voz', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'subtitle-none-'));
    try {
        const result = await tryExtractSubtitles({
            sourceUrl: 'https://example.org/video/123', outputDirectory: directory, runProcess: async () => {}
        });
        assert.equal(result, null);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('un error del extractor de subtítulos no cancela la transcripción de audio', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'subtitle-error-'));
    try {
        const result = await tryExtractSubtitles({
            sourceUrl: 'https://example.org/video/123', outputDirectory: directory,
            runProcess: async () => { throw new Error('extractor unavailable'); }
        });
        assert.equal(result, null);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('rechaza URLs no web o con credenciales antes de invocar yt-dlp', async () => {
    let invoked = false;
    const result = await tryExtractSubtitles({
        sourceUrl: 'file:///etc/passwd', outputDirectory: '/tmp/not-used',
        runProcess: async () => { invoked = true; }
    });
    assert.equal(result, null);
    assert.equal(invoked, false);
});
