'use strict';

const fs = require('node:fs/promises');

const REQUEST_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_JOB_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 1500;
const GROQ_TIMEOUT_MS = 10 * 60 * 1000;
const GROQ_MAX_FILE_BYTES = 25 * 1024 * 1024;
const REGIONS = {
    eu1: 'https://eu1.asr.api.speechmatics.com',
    us1: 'https://us1.asr.api.speechmatics.com',
    au1: 'https://au1.asr.api.speechmatics.com'
};

function speechmaticsConfig() {
    const region = String(process.env.SPEECHMATICS_REGION || 'eu1').toLowerCase();
    const baseUrl = REGIONS[region];
    if (!baseUrl) throw new Error('speechmatics_invalid_region');
    return {
        apiKey: process.env.SPEECHMATICS_API_KEY || '',
        baseUrl,
        language: process.env.SPEECHMATICS_LANGUAGE || 'es',
        model: process.env.SPEECHMATICS_MODEL || 'standard'
    };
}

function enabledProviders() {
    const providers = [];
    if (process.env.GROQ_API_KEY) providers.push('groq');
    if (process.env.SPEECHMATICS_API_KEY) providers.push('speechmatics');
    return providers;
}

async function request(url, options = {}, responseType = 'json', timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        const body = await response.text();
        if (!response.ok) {
            const error = new Error('speechmatics_http_' + response.status);
            error.status = response.status;
            throw error;
        }
        if (responseType === 'text') return body;
        try { return body ? JSON.parse(body) : {}; }
        catch { throw new Error('speechmatics_invalid_response'); }
    } finally { clearTimeout(timer); }
}

async function runGroq(audio) {
    const apiKey = process.env.GROQ_API_KEY || '';
    if (!apiKey) throw new Error('groq_missing_api_key');
    if (!audio?.length) throw new Error('empty_audio');
    if (audio.length > GROQ_MAX_FILE_BYTES) throw new Error('groq_file_too_large');

    const form = new FormData();
    form.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav');
    form.append('model', process.env.GROQ_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo');
    form.append('language', process.env.GROQ_TRANSCRIPTION_LANGUAGE || 'es');
    form.append('response_format', 'json');
    form.append('temperature', '0');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
    timer.unref?.();
    try {
        const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + apiKey },
            body: form,
            signal: controller.signal
        });
        if (!response.ok) {
            const error = new Error('groq_http_' + response.status);
            error.status = response.status;
            throw error;
        }
        const data = await response.json();
        const text = String(data?.text || '').trim();
        if (!text) throw new Error('groq_empty_transcript');
        return text;
    } finally { clearTimeout(timer); }
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function runSpeechmatics(audio) {
    const config = speechmaticsConfig();
    if (!config.apiKey) throw new Error('speechmatics_missing_api_key');
    if (!audio?.length) throw new Error('empty_audio');
    const form = new FormData();
    form.append('data_file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav');
    form.append('config', JSON.stringify({
        type: 'transcription',
        transcription_config: { language: config.language, operating_point: config.model }
    }));
    const headers = { Authorization: 'Bearer ' + config.apiKey };
    const created = await request(config.baseUrl + '/v2/jobs', { method: 'POST', headers, body: form }, 'json', UPLOAD_TIMEOUT_MS);
    const jobId = created.id;
    if (typeof jobId !== 'string' || !jobId) throw new Error('speechmatics_missing_job_id');
    const configuredTimeout = Number.parseInt(process.env.SPEECHMATICS_JOB_TIMEOUT_MS || '', 10);
    const jobTimeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? Math.min(configuredTimeout, DEFAULT_JOB_TIMEOUT_MS) : DEFAULT_JOB_TIMEOUT_MS;
    const deadline = Date.now() + jobTimeoutMs;
    while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        const statusData = await request(config.baseUrl + '/v2/jobs/' + encodeURIComponent(jobId), { headers });
        const job = statusData.job || statusData;
        if (job.status === 'done') {
            const transcript = await request(config.baseUrl + '/v2/jobs/' + encodeURIComponent(jobId) + '/transcript?format=txt',
                { headers: { ...headers, Accept: 'text/plain' } }, 'text');
            const text = String(transcript || '').trim();
            if (!text) throw new Error('speechmatics_empty_transcript');
            return text;
        }
        if (['rejected', 'deleted', 'expired'].includes(job.status)) throw new Error('speechmatics_job_' + job.status);
        if (!['running', 'queued', 'created', undefined].includes(job.status)) throw new Error('speechmatics_unknown_job_status');
    }
    throw new Error('speechmatics_job_timeout');
}

async function runProvider(name, audio) {
    if (name === 'groq') return runGroq(audio);
    if (name === 'speechmatics') return runSpeechmatics(audio);
    throw new Error('unknown_provider');
}

async function transcribeWithProviders({ audioPath, onAttempt = () => {} }) {
    const enabled = enabledProviders();
    if (!enabled.length) return null;
    const audio = await fs.readFile(audioPath);
    for (const name of enabled) {
        onAttempt(name);
        try {
            const text = await runProvider(name, audio);
            if (text) return { text, provider: name };
        } catch (error) {
            console.warn('[transcription-provider]', name, 'unavailable:', error.status || error.message || 'error');
        }
    }
    return null;
}

module.exports = { enabledProviders, transcribeWithProviders, runProvider };
