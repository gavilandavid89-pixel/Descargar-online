'use strict';

const fs = require('node:fs/promises');

const REQUEST_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_JOB_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 1500;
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
    return process.env.SPEECHMATICS_API_KEY ? ['speechmatics'] : [];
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
        try {
            return body ? JSON.parse(body) : {};
        } catch {
            throw new Error('speechmatics_invalid_response');
        }
    } finally {
        clearTimeout(timer);
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function runSpeechmatics(audio) {
    const config = speechmaticsConfig();
    if (!config.apiKey) throw new Error('speechmatics_missing_api_key');
    if (!audio?.length) throw new Error('empty_audio');

    const form = new FormData();
    form.append('data_file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav');
    form.append('config', JSON.stringify({
        type: 'transcription',
        transcription_config: {
            language: config.language,
            operating_point: config.model
        }
    }));

    const headers = { Authorization: 'Bearer ' + config.apiKey };
    const created = await request(config.baseUrl + '/v2/jobs', {
        method: 'POST',
        headers,
        body: form
    }, 'json', UPLOAD_TIMEOUT_MS);
    const jobId = created.id;
    if (typeof jobId !== 'string' || !jobId) throw new Error('speechmatics_missing_job_id');

    const configuredTimeout = Number.parseInt(process.env.SPEECHMATICS_JOB_TIMEOUT_MS || '', 10);
    const jobTimeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? Math.min(configuredTimeout, DEFAULT_JOB_TIMEOUT_MS)
        : DEFAULT_JOB_TIMEOUT_MS;
    const deadline = Date.now() + jobTimeoutMs;

    while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        const statusData = await request(config.baseUrl + '/v2/jobs/' + encodeURIComponent(jobId), {
            headers
        });
        const job = statusData.job || statusData;
        if (job.status === 'done') {
            const transcript = await request(
                config.baseUrl + '/v2/jobs/' + encodeURIComponent(jobId) + '/transcript?format=txt',
                { headers: { ...headers, Accept: 'text/plain' } },
                'text'
            );
            const text = String(transcript || '').trim();
            if (!text) throw new Error('speechmatics_empty_transcript');
            return text;
        }
        if (['rejected', 'deleted', 'expired'].includes(job.status)) {
            throw new Error('speechmatics_job_' + job.status);
        }
        if (!['running', 'queued', 'created', undefined].includes(job.status)) {
            throw new Error('speechmatics_unknown_job_status');
        }
    }

    throw new Error('speechmatics_job_timeout');
}

async function runProvider(name, audio) {
    if (name !== 'speechmatics') throw new Error('unknown_provider');
    return runSpeechmatics(audio);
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
            // Never expose credentials, URLs, or provider diagnostics to the visitor.
            console.warn('[transcription-provider]', name, 'unavailable:', error.status || error.message || 'error');
        }
    }
    return null;
}

module.exports = { enabledProviders, transcribeWithProviders, runProvider };
