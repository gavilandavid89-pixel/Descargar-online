'use strict';

/* global Response, FormData */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { enabledProviders, runProvider, transcribeWithProviders } = require('../transcription/providers');

const envKeys = ['GROQ_API_KEY', 'GROQ_TRANSCRIPTION_MODEL', 'GROQ_TRANSCRIPTION_LANGUAGE',
    'SPEECHMATICS_API_KEY', 'SPEECHMATICS_REGION', 'SPEECHMATICS_LANGUAGE',
    'SPEECHMATICS_MODEL', 'SPEECHMATICS_JOB_TIMEOUT_MS'];

async function withCleanEnv(fn) {
    const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    for (const key of envKeys) delete process.env[key];
    try { return await fn(); }
    finally {
        for (const key of envKeys) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
    }
}

test('Groq se habilita solo con su clave y tiene prioridad sobre Speechmatics', () => withCleanEnv(() => {
    assert.deepEqual(enabledProviders(), []);
    process.env.SPEECHMATICS_API_KEY = 'speech-test';
    assert.deepEqual(enabledProviders(), ['speechmatics']);
    process.env.GROQ_API_KEY = 'groq-test';
    assert.deepEqual(enabledProviders(), ['groq', 'speechmatics']);
}));

test('Groq envía WAV, modelo turbo e idioma español y devuelve el texto', () => withCleanEnv(async () => {
    process.env.GROQ_API_KEY = 'secret-test-key';
    const originalFetch = global.fetch;
    let captured;
    global.fetch = async (url, options) => {
        captured = { url: String(url), options };
        return new Response(JSON.stringify({ text: '  Hola desde Groq  ' }), { status: 200 });
    };
    try {
        assert.equal(await runProvider('groq', Buffer.from('fake-wav')), 'Hola desde Groq');
        assert.equal(captured.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
        assert.equal(captured.options.method, 'POST');
        assert.equal(captured.options.headers.Authorization, 'Bearer secret-test-key');
        assert.ok(captured.options.body instanceof FormData);
        assert.equal(captured.options.body.get('model'), 'whisper-large-v3-turbo');
        assert.equal(captured.options.body.get('language'), 'es');
        assert.equal(captured.options.body.get('response_format'), 'json');
        assert.equal(captured.options.body.get('temperature'), '0');
        assert.equal(captured.options.body.get('file').name, 'audio.wav');
    } finally { global.fetch = originalFetch; }
}));

test('Groq rechaza texto vacío y errores HTTP', () => withCleanEnv(async () => {
    process.env.GROQ_API_KEY = 'test-key';
    const originalFetch = global.fetch;
    try {
        global.fetch = async () => new Response(JSON.stringify({ text: '  ' }), { status: 200 });
        await assert.rejects(() => runProvider('groq', Buffer.from('audio')), /groq_empty_transcript/);
        global.fetch = async () => new Response('unauthorized', { status: 401 });
        await assert.rejects(() => runProvider('groq', Buffer.from('audio')),
            error => error.message === 'groq_http_401' && error.status === 401);
    } finally { global.fetch = originalFetch; }
}));

test('Groq omite audios superiores al límite conservador de 25 MB', () => withCleanEnv(async () => {
    process.env.GROQ_API_KEY = 'test-key';
    await assert.rejects(() => runProvider('groq', Buffer.alloc(25 * 1024 * 1024 + 1)), /groq_file_too_large/);
}));

test('el flujo intenta Groq primero y devuelve su transcripción', () => withCleanEnv(async () => {
    process.env.GROQ_API_KEY = 'test-key';
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'groq-provider-test-'));
    const audioPath = path.join(directory, 'audio.wav');
    await fs.writeFile(audioPath, Buffer.from('wav-test'));
    const originalFetch = global.fetch;
    const attempts = [];
    global.fetch = async () => new Response(JSON.stringify({ text: 'Transcripción de prueba' }), { status: 200 });
    try {
        const result = await transcribeWithProviders({ audioPath, onAttempt: name => attempts.push(name) });
        assert.deepEqual(attempts, ['groq']);
        assert.deepEqual(result, { text: 'Transcripción de prueba', provider: 'groq' });
    } finally {
        global.fetch = originalFetch;
        await fs.rm(directory, { recursive: true, force: true });
    }
}));
