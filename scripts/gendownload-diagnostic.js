'use strict';

const https = require('node:https');
const fs = require('node:fs');

const BASE_URL = 'https://gendownload.com';
const DEFAULT_TIMEOUT_MS = Math.max(5000, Math.min(90000,
    Number.parseInt(process.env.GENDOWNLOAD_DIAGNOSTIC_TIMEOUT_MS || '45000', 10) || 45000));
const VIDEO_CASES = [
    {
        name: 'youtube-short-xgds',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_URL_1 ||
            'https://youtube.com/shorts/XGDsI4Ky1Xg?si=Doh5bREMlY2GjShb'
    },
    {
        name: 'youtube-video-ja0s',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_URL_2 ||
            'https://youtube.com/watch?v=jA0s0xSOGek'
    }
];

function elapsed(start) {
    return Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(1));
}

function requestJson(path, { method = 'GET', body = null, timeoutMs = 10000 } = {}) {
    return new Promise((resolve) => {
        const started = process.hrtime.bigint();
        const timings = {};
        let stage = 'dns_lookup';
        let responseStatus = null;
        let contentType = null;
        let bytes = 0;
        const chunks = [];
        let settled = false;
        let timeoutTimer = null;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            if (timeoutTimer) clearTimeout(timeoutTimer);
            resolve({
                ...result,
                status: responseStatus,
                contentType,
                bytes,
                timings: { ...timings, totalMs: elapsed(started) }
            });
        };
        const payload = body === null ? null : Buffer.from(JSON.stringify(body));
        const req = https.request({
            hostname: 'gendownload.com',
            path,
            method,
            agent: false,
            headers: {
                accept: 'application/json',
                ...(payload ? {
                    'content-type': 'application/json',
                    'content-length': String(payload.length)
                } : {})
            }
        }, (res) => {
            stage = 'reading_body';
            responseStatus = res.statusCode || null;
            contentType = res.headers['content-type'] || null;
            timings.ttfbMs = elapsed(started);
            res.on('data', (chunk) => {
                bytes += chunk.length;
                chunks.push(chunk);
            });
            res.on('end', () => {
                timings.bodyMs = elapsed(started) - timings.ttfbMs;
                const raw = Buffer.concat(chunks).toString('utf8');
                let json = null;
                let parseError = null;
                try { json = JSON.parse(raw); }
                catch (error) { parseError = error.message; }
                finish({ ok: Boolean(res.statusCode >= 200 && res.statusCode < 300),
                    stage: 'complete', json, parseError });
            });
            res.on('aborted', () => finish({ ok: false, stage: 'body_aborted', error: 'response_aborted' }));
            res.on('error', (error) => finish({
                ok: false, stage: 'body_error', error: error.code || error.message
            }));
        });
        req.on('socket', (socket) => {
            socket.once('lookup', (error) => {
                timings.dnsMs = elapsed(started);
                if (error) timings.dnsError = error.code || 'lookup_error';
            });
            socket.once('connect', () => {
                timings.tcpMs = elapsed(started);
                stage = 'tls_handshake';
            });
            socket.once('secureConnect', () => {
                timings.tlsMs = elapsed(started);
                stage = 'waiting_for_headers';
            });
        });
        timeoutTimer = setTimeout(() => {
            const timeoutStage = stage;
            req.destroy(Object.assign(new Error('request_timeout'), {
                code: 'ETIMEDOUT', diagnosticStage: timeoutStage
            }));
        }, timeoutMs);
        timeoutTimer.unref?.();
        req.on('error', (error) => finish({
            ok: false,
            stage: error.diagnosticStage || stage,
            error: error.code || error.message || 'request_error'
        }));
        if (payload) req.write(payload);
        req.end();
    });
}

function summarizeHealth(result) {
    const data = result.json && typeof result.json === 'object' ? result.json : {};
    const queue = data.queue && typeof data.queue === 'object' ? data.queue : null;
    const proxy = data.proxy && typeof data.proxy === 'object' ? data.proxy
        : data.proxies && typeof data.proxies === 'object' ? data.proxies : null;
    return {
        ...withoutJson(result),
        health: {
            ok: typeof data.ok === 'boolean' ? data.ok : null,
            status: typeof data.status === 'string' ? data.status : null,
            queue: queue ? {
                running: numberOrNull(queue.running),
                waiting: numberOrNull(queue.waiting)
            } : null,
            proxyPool: proxy ? safeScalarObject(proxy) : null,
            topLevelKeys: Object.keys(data)
        }
    };
}

function safeProviderError(data) {
    const candidates = [
        data?.error,
        data?.message,
        data?.detail,
        data?.reason
    ];
    const value = candidates.find((item) => typeof item === 'string' && item.trim());
    if (!value) return null;
    return value
        .replace(/https?:\\/\\/[^\\s"'<>]+/gi, '[redacted-url]')
        .replace(/(?:token|key|secret|cookie|authorization)\\s*[:=]\\s*[^\\s,;]+/gi, '[redacted-credential]')
        .replace(/[?&][^\\s"'<>]+/g, '?[redacted-query]')
        .replace(/[\\u0000-\\u001f\\u007f]/g, ' ')
        .trim()
        .slice(0, 300);
}

function summarizeExtraction(name, result) {
    const data = result.json && typeof result.json === 'object' ? result.json : {};
    const formats = Array.isArray(data.formats) ? data.formats : [];
    const typeCounts = {};
    for (const format of formats) {
        const type = String(format?.type || 'missing').toLowerCase();
        typeCounts[type] = (typeCounts[type] || 0) + 1;
    }
    return {
        name,
        ...withoutJson(result),
        extraction: {
            parsedJson: Boolean(result.json),
            parseError: result.parseError || null,
            topLevelKeys: Object.keys(data),
            source: typeof data.source === 'string' ? data.source : null,
            providerError: safeProviderError(data),
            hasTitle: typeof data.title === 'string' && data.title.length > 0,
            durationType: data.duration === null ? 'null' : typeof data.duration,
            formatCount: formats.length,
            formatTypeCounts: typeCounts,
            formats: formats.slice(0, 30).map((format) => ({
                type: String(format?.type || 'missing').slice(0, 20),
                label: String(format?.label || format?.quality || '').slice(0, 60) || null,
                ext: String(format?.ext || '').slice(0, 12) || null,
                keys: Object.keys(format || {}).filter((key) => key !== 'url').slice(0, 30),
                hasUrl: typeof format?.url === 'string' && format.url.length > 0
            }))
        }
    };
}

function withoutJson(result) {
    const { json, ...safe } = result;
    return safe;
}

function numberOrNull(value) {
    return Number.isFinite(Number(value)) ? Number(value) : null;
}

function safeScalarObject(value) {
    return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => [
        key, ['string', 'number', 'boolean'].includes(typeof item) || item === null
            ? (typeof item === 'string' ? item.slice(0, 80) : item)
            : Array.isArray(item) ? { count: item.length }
            : item && typeof item === 'object' ? { keys: Object.keys(item).slice(0, 20) }
            : null
    ]));
}

async function main() {
    const results = [];
    console.log('GenDownload diagnostic: direct provider network path; URLs and signed links are redacted.');
    const health = await requestJson('/api/health', { timeoutMs: 10000 });
    const healthSummary = summarizeHealth(health);
    results.push({ kind: 'health', ...healthSummary });
    console.log(JSON.stringify({ kind: 'health', ...healthSummary }, null, 2));

    for (const testCase of VIDEO_CASES) {
        const startedAt = new Date().toISOString();
        const response = await requestJson('/api/extract', {
            method: 'POST',
            body: { url: testCase.url },
            timeoutMs: DEFAULT_TIMEOUT_MS
        });
        const summary = summarizeExtraction(testCase.name, response);
        results.push({ kind: 'extract', startedAt, ...summary });
        console.log(JSON.stringify({ kind: 'extract', startedAt, ...summary }, null, 2));
    }

    const reportPath = process.env.GENDOWNLOAD_DIAGNOSTIC_REPORT || '/tmp/gendownload-diagnostic.json';
    fs.writeFileSync(reportPath, JSON.stringify({
        generatedAt: new Date().toISOString(),
        timeoutMs: DEFAULT_TIMEOUT_MS,
        results
    }, null, 2));
    console.log('Diagnostic report written:', reportPath);
}

main().catch((error) => {
    console.error('Diagnostic runner failed:', error?.stack || error);
    process.exitCode = 1;
});
