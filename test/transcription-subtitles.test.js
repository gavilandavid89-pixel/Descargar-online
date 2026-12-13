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

test('el manager entrega subtítulos directamente sin cargar Whisper ni convertir audio', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'subtitle-manager-'));
    const uploads = await fs.mkdtemp(path.join(os.tmpdir(), 'subtitle-upload-'));
    const source = path.join(uploads, 'source.upload');
    const fakeYtDlp = path.join(root, 'fake-yt-dlp');
    try {
        await fs.writeFile(source, 'placeholder media');
        const fakeScript = [
            '#!/usr/bin/env node',
            "const fs = require('node:fs');",
            'const args = process.argv.slice(2);',
            "const output = args[args.indexOf('--output') + 1];",
            "const target = output.replace('%(language)s', 'es').replace('%(ext)s', 'vtt');",
            "fs.writeFileSync(target, 'WEBVTT\\n\\n00:00:01.000 --> 00:00:02.000\\nTexto recuperado desde subtítulos');"
        ].join('\n');
        await fs.writeFile(fakeYtDlp, fakeScript);
        await fs.chmod(fakeYtDlp, 0o755);
        const { createTranscriptionManager } = require('../transcription/manager');
        let semaphoreReleases = 0;
        const ytDlpSemaphore = {
            acquire: async (_signal, onQueued) => {
                onQueued?.({ active: 1, queueDepth: 1, limit: 1 });
                return { queued: true, waitMs: 17, release: () => { semaphoreReleases++; } };
            },
            getStats: () => ({ active: 1, queued: 0, limit: 1 })
        };
        const manager = createTranscriptionManager({
            root: path.join(root, 'jobs'), ytDlp: fakeYtDlp, ytDlpSemaphore,
            model: path.join(root, 'missing-whisper-model'),
            ffmpeg: path.join(root, 'missing-ffmpeg'),
            ffprobe: path.join(root, 'missing-ffprobe')
        });
        const job = await manager.enqueue({
            path: source, size: 16, originalname: 'clip.mp4',
            subtitleSourceUrl: 'https://vimeo.com/123456789'
        });
        let current = job;
        for (let attempt = 0; attempt < 50; attempt++) {
            current = manager.get(job.id);
            if (current.status === 'completed' || current.status === 'failed') break;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(current.status, 'completed');
        const file = manager.getDownload(job.id);
        assert.ok(file);
        assert.match(await fs.readFile(file.path, 'utf8'), /Texto recuperado desde subtítulos/);
        const history = await manager.getTicks(job.id);
        assert.equal(semaphoreReleases, 1, 'el cupo compartido debe liberarse al terminar la extracción de subtítulos');
        assert.ok(history.ticks.some(tick => tick.type === 'yt_dlp_extractor_slot_queued'));
        assert.ok(history.ticks.some(tick => tick.type === 'yt_dlp_extractor_slot_acquired'));
        assert.ok(history.ticks.some(tick => tick.type === 'subtitle_lookup_completed'));
        assert.ok(!history.ticks.some(tick => tick.type === 'whisper_inference_started'));
        assert.ok(!history.ticks.some(tick => tick.type === 'audio_conversion_started'));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(uploads, { recursive: true, force: true });
    }
});
