'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { enabledProviders, runProvider } = require('../transcription/providers');

const SAMPLE_URL = 'https://www.archive.org/download/cuentosdehadas_1701_librivox/cuentosdehadas_03_perrault_64kb.mp3';
const SAMPLE_START_SECONDS = 62.197;
const SAMPLE_DURATION_SECONDS = 26.65;
const REFERENCE = 'No temas, le dijo Júpiter, tantas son tus quejas, que quiero convencerte de su falta de fundamento. No olvides mis palabras, verás realizados tus tres primeros deseos, sea lo que fuere lo que desees. Elige lo que pueda hacerte dichoso.';

function normalizeWords(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
}

function wordErrorRate(reference, hypothesis) {
    const a = normalizeWords(reference), b = normalizeWords(hypothesis);
    const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    let prior = previous;
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            current[j] = Math.min(current[j - 1] + 1, prior[j] + 1, prior[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prior = current;
    }
    return { errors: prior[b.length], referenceWords: a.length, hypothesisWords: b.length, wer: a.length ? Number((prior[b.length] / a.length).toFixed(4)) : null };
}

function run(binary, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-3000); });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg_exit_' + code + ':' + stderr.slice(-1000))));
    });
}

async function downloadSample(destination) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
        const response = await fetch(SAMPLE_URL, { signal: controller.signal, redirect: 'follow' });
        if (!response.ok || !response.body) throw new Error('sample_download_http_' + response.status);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error('sample_download_size_invalid');
        await fs.writeFile(destination, bytes);
        return bytes.length;
    } finally {
        clearTimeout(timer);
    }
}

async function runGroqSmokeTest() {
    const startedAt = Date.now();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mediagrab-groq-smoke-'));
    try {
        if (!enabledProviders().includes('groq')) {
            console.warn('[groq-smoke-test] skipped', JSON.stringify({ reason: 'groq_not_enabled' }));
            return;
        }
        const source = path.join(directory, 'sample.mp3');
        const wav = path.join(directory, 'sample.wav');
        const sourceBytes = await downloadSample(source);
        await run(process.env.FFMPEG_BINARY || 'ffmpeg', [
            '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
            '-ss', String(SAMPLE_START_SECONDS), '-i', source,
            '-t', String(SAMPLE_DURATION_SECONDS), '-vn', '-ac', '1', '-ar', '16000',
            '-c:a', 'pcm_s16le', wav
        ]);
        const audio = await fs.readFile(wav);
        if (!audio.length || audio.length > 25 * 1024 * 1024) throw new Error('sample_wav_size_invalid');
        console.info('[groq-smoke-test] request_started', JSON.stringify({
            provider: 'groq', model: process.env.GROQ_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo',
            language: process.env.GROQ_TRANSCRIPTION_LANGUAGE || 'es',
            sourceBytes, audioBytes: audio.length, audioDurationSeconds: SAMPLE_DURATION_SECONDS
        }));
        const providerStartedAt = Date.now();
        const transcript = await runProvider('groq', audio);
        const providerElapsedMs = Date.now() - providerStartedAt;
        const quality = wordErrorRate(REFERENCE, transcript);
        console.info('[groq-smoke-test] success', JSON.stringify({
            provider: 'groq', model: process.env.GROQ_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo',
            audioBytes: audio.length, audioDurationSeconds: SAMPLE_DURATION_SECONDS,
            providerElapsedMs, totalElapsedMs: Date.now() - startedAt,
            transcriptCharacters: transcript.length, quality, transcript
        }));
    } catch (error) {
        console.error('[groq-smoke-test] failed', JSON.stringify({
            stage: error.message?.startsWith('sample_download_') ? 'sample_download' :
                error.message?.startsWith('ffmpeg_') ? 'audio_conversion' : 'groq_provider',
            code: error.message || 'unknown_error',
            httpStatus: error.status || null,
            elapsedMs: Date.now() - startedAt
        }));
    } finally {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

module.exports = { runGroqSmokeTest };
