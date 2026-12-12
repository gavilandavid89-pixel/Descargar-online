'use strict';

/* global Response, FormData */

const test = require('node:test');
const assert = require('node:assert/strict');
const { enabledProviders, runProvider, transcribeWithProviders } = require('../transcription/providers');

const providerEnv = [
    'SPEECHMATICS_API_KEY', 'SPEECHMATICS_REGION', 'SPEECHMATICS_LANGUAGE',
    'SPEECHMATICS_MODEL', 'SPEECHMATICS_JOB_TIMEOUT_MS'
];

function withCleanProviderEnv(fn) {
    const previous = Object.fromEntries(providerEnv.map(key => [key, process.env[key]]));
    for (const key of providerEnv) delete process.env[key];
    try { return fn(); }
    finally {
        for (const key of providerEnv) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
    }
}

test('solo habilita Speechmatics cuando existe su clave', () => withCleanProviderEnv(() => {
    assert.deepEqual(enabledProviders(), []);
    process.env.SPEECHMATICS_API_KEY = 'test-key';
    assert.deepEqual(enabledProviders(), ['speechmatics']);
}));

test('no intenta proveedores externos cuando falta la clave', async () => withCleanProviderEnv(async () => {
    assert.deepEqual(enabledProviders(), []);
    assert.equal(await transcribeWithProviders({ audioPath: '/path/that/does/not/exist' }), null);
}));

test('envía audio a Speechmatics, espera el trabajo y recupera el TXT', async () => withCleanProviderEnv(async () => {
    process.env.SPEECHMATICS_API_KEY = 'test-key';
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        if (options.method === 'POST') {
            assert.equal(options.headers.Authorization, 'Bearer test-key');
            assert.ok(options.body instanceof FormData);
            assert.equal(options.body.get('config'), JSON.stringify({
                type: 'transcription',
                transcription_config: { language: 'es', operating_point: 'standard' }
            }));
            return new Response(JSON.stringify({ id: 'job-test' }), { status: 201 });
        }
        if (String(url).endsWith('/v2/jobs/job-test')) {
            return new Response(JSON.stringify({ job: { status: 'done' } }), { status: 200 });
        }
        if (String(url).includes('/v2/jobs/job-test/transcript?format=txt')) {
            return new Response('Hola mundo', { status: 200, headers: { 'Content-Type': 'text/plain' } });
        }
        throw new Error('unexpected_request');
    };
    try {
        const result = await runProvider('speechmatics', Buffer.from('fake-wav'));
        assert.equal(result, 'Hola mundo');
        assert.equal(calls.length, 3);
    } finally {
        global.fetch = originalFetch;
    }
}));

test('rechaza una región no admitida antes de llamar a la API', async () => withCleanProviderEnv(async () => {
    process.env.SPEECHMATICS_API_KEY = 'test-key';
    process.env.SPEECHMATICS_REGION = 'unknown';
    await assert.rejects(() => runProvider('speechmatics', Buffer.from('audio')), /speechmatics_invalid_region/);
}));

test('rechaza trabajos que Speechmatics marca como rechazados', async () => withCleanProviderEnv(async () => {
    process.env.SPEECHMATICS_API_KEY = 'test-key';
    const originalFetch = global.fetch;
    global.fetch = async (_url, options = {}) => options.method === 'POST'
        ? new Response(JSON.stringify({ id: 'job-rejected' }), { status: 201 })
        : new Response(JSON.stringify({ job: { status: 'rejected' } }), { status: 200 });
    try {
        await assert.rejects(() => runProvider('speechmatics', Buffer.from('audio')), /speechmatics_job_rejected/);
    } finally {
        global.fetch = originalFetch;
    }
}));
