'use strict';

const https = require('node:https');
const fs = require('node:fs');
const { inspectGenDownloadStreamUrl, getGenDownloadFormatType } = require('../gendownload-policy');

const BASE_URL = 'https://gendownload.com';
// TikTok has succeeded in production after roughly 69s. Do not make the
// upstream diagnostic fail early at 45s and misclassify a slow success.
const DEFAULT_TIMEOUT_MS = Math.max(5000, Math.min(120000,
    Number.parseInt(process.env.GENDOWNLOAD_DIAGNOSTIC_TIMEOUT_MS || '90000', 10) || 90000));
const youtubeShort = process.env.GENDOWNLOAD_DIAGNOSTIC_URL_1 ||
    'https://youtube.com/shorts/XGDsI4Ky1Xg?si=Doh5bREMlY2GjShb';
const tiktokPost = process.env.GENDOWNLOAD_DIAGNOSTIC_URL_3 ||
    'https://vt.tiktok.com/ZSsobmdrG/';
const VIDEO_CASES = [
    { name: 'youtube-short-attempt-1', url: youtubeShort },
    { name: 'youtube-short-attempt-2', url: youtubeShort },
    {
        name: 'youtube-video',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_URL_2 || 'https://youtube.com/watch?v=dQw4w9WgXcQ'
    },
    { name: 'tiktok-post-attempt-1', url: tiktokPost },
    { name: 'tiktok-post-attempt-2', url: tiktokPost },
    {
        name: 'instagram-reel',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_URL_4 || 'https://www.instagram.com/share/EMDkDyBbd'
    },
    {
        name: 'facebook-reel',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_URL_5 || 'https://www.facebook.com/share/r/1A5uXubex3/'
    },
    {
        name: 'x-broadcast',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_URL_6 || 'https://x.com/i/broadcasts/1ZkKzeyrPbaxv'
    },
    {
        name: 'redgifs-control',
        url: process.env.GENDOWNLOAD_DIAGNOSTIC_REDGIFS_URL || 'https://www.redgifs.com/watch/squeakyhelplesswisent'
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
                finish({
                    ok: Boolean(res.statusCode >= 200 && res.statusCode < 300),
                    stage: 'complete',
                    json,
                    parseError,
                    rawBody: parseError ? safeDiagnosticValue(raw) : null,
                    rawBodyBytes: parseError ? bytes : 0,
                    rawBodyTruncated: Boolean(parseError && raw.length > 4000)
                });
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
    const payload = result.json;
    const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const provider = data.providers?.gendownload && typeof data.providers.gendownload === 'object'
        ? data.providers.gendownload : null;
    const queue = data.queue && typeof data.queue === 'object' ? data.queue : provider;
    const proxy = data.proxyPool && typeof data.proxyPool === 'object' ? data.proxyPool
        : data.proxy_pool && typeof data.proxy_pool === 'object' ? data.proxy_pool
            : data.proxy && typeof data.proxy === 'object' ? data.proxy
                : data.proxies && typeof data.proxies === 'object' ? data.proxies
                    : provider?.proxyPool || provider?.proxy_pool || null;
    return {
        ...withoutJson(result),
        health: {
            ok: typeof data.ok === 'boolean' ? data.ok : null,
            status: typeof data.status === 'string' ? data.status : null,
            queue: queue ? safeScalarObject(queue) : null,
            proxyPool: proxy ? safeScalarObject(proxy) : null,
            queueTelemetryAvailable: Boolean(queue),
            proxyPoolTelemetryAvailable: Boolean(proxy),
            missingHealthFields: [!queue ? 'queue' : null, !proxy ? 'proxyPool' : null].filter(Boolean),
            topLevelKeys: Object.keys(data),
            sanitizedHealthPayload: safeDiagnosticValue(payload)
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
        .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
        .replace(/(?:token|key|secret|cookie|authorization)\s*[:=]\s*[^\s,;]+/gi, '[redacted-credential]')
        .replace(/[?&][^\s"'<>]+/g, '?[redacted-query]')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, 300);
}

function safeUrlReference(value) {
    try { const url = new URL(value); return { protocol: url.protocol, host: url.hostname, path: '[redacted]' }; }
    catch { return { invalid: true }; }
}

function summarizeExtraction(name, result, inputUrl) {
    const payload = result.json;
    const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const formats = Array.isArray(data.formats) ? data.formats : [];
    const typeCounts = {};
    const hostRejections = {};
    const formatInventory = formats.map((format, index) => {
        const type = String(format?.type || 'missing').toLowerCase();
        typeCounts[type] = (typeCounts[type] || 0) + 1;
        const urlInfo = inspectGenDownloadStreamUrl(String(format?.url || ''));
        const normalizedKind = getGenDownloadFormatType(format);
        if (!urlInfo.allowed) {
            const key = urlInfo.host || '(sin host) ' + urlInfo.reason;
            hostRejections[key] = (hostRejections[key] || 0) + 1;
        }
        const rawLabel = String(format?.label || format?.quality || '');
        const safeLabel = rawLabel
            .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
            .replace(/(?:token|key|secret|cookie|authorization|password)\s*[:=]\s*[^\s,;]+/gi, '[redacted-credential]')
            .replace(/[?&][^\s"'<>]+/g, '?[redacted-query]')
            .slice(0, 60);
        return {
            index, type: type.slice(0, 20), normalizedKind: normalizedKind || 'unknown',
            label: safeLabel || null, ext: String(format?.ext || '').slice(0, 12) || null,
            keys: Object.keys(format || {}).filter(key => key !== 'url').slice(0, 30),
            hasUrl: Boolean(format?.url), urlHost: urlInfo.host,
            urlAllowedByApp: urlInfo.allowed, urlRejectionReason: urlInfo.reason,
            width: numberOrNull(format?.width), height: numberOrNull(format?.height),
            fps: numberOrNull(format?.fps || format?.frameRate),
            filesize: numberOrNull(format?.filesize), filesizeApprox: numberOrNull(format?.filesize_approx),
            bitrate: numberOrNull(format?.bitrate), bitrateKbps: numberOrNull(format?.bitrateKbps),
            totalBitrate: numberOrNull(format?.tbr), videoBitrate: numberOrNull(format?.vbr), audioBitrate: numberOrNull(format?.abr),
            videoCodec: format?.vcodec || format?.videoCodec || null,
            audioCodec: format?.acodec || format?.audioCodec || null,
            mimeType: format?.mimeType || format?.mime_type || null,
            protocol: format?.protocol || null,
            audioChannels: numberOrNull(format?.audio_channels || format?.channels),
            sampleRate: numberOrNull(format?.asr || format?.sample_rate),
            hasWidth: Number(format?.width || 0) > 0, hasHeight: Number(format?.height || 0) > 0,
            hasExactSize: Number(format?.filesize || 0) > 0,
            hasApproxSize: Number(format?.filesize_approx || 0) > 0,
            hasBitrate: Number(format?.bitrate || format?.bitrateKbps || format?.tbr || 0) > 0,
            hasFps: Number(format?.fps || format?.frameRate || 0) > 0,
            hasVideoCodec: Boolean(format?.vcodec || format?.videoCodec),
            hasAudioCodec: Boolean(format?.acodec || format?.audioCodec)
        };
    });
    const acceptedVideo = formatInventory.filter(item => item.normalizedKind === 'video' && item.urlAllowedByApp).length;
    const acceptedAudio = formatInventory.filter(item => item.normalizedKind === 'audio' && item.urlAllowedByApp).length;
    return {
        name,
        input: safeUrlReference(inputUrl),
        ...withoutJson(result),
        extraction: {
            parsedJson: Object.prototype.hasOwnProperty.call(result, 'json') && result.parseError == null,
            payloadType: !Object.prototype.hasOwnProperty.call(result, 'json') ? 'not_received' : result.parseError != null ? 'invalid-json' : payload === null ? 'null' : Array.isArray(payload) ? 'array' : typeof payload,
            parseError: result.parseError || null,
            topLevelKeys: Object.keys(data),
            source: typeof data.source === 'string' ? data.source : null,
            providerError: safeProviderError(data),
            hasTitle: typeof data.title === 'string' && data.title.length > 0,
            title: typeof data.title === 'string' ? data.title.slice(0, 500) : null,
            id: data.id == null ? null : String(data.id).slice(0, 120),
            extractor: data.extractor || data.extractor_key || null,
            duration: numberOrNull(data.duration),
            durationType: data.duration === null ? 'null' : typeof data.duration,
            formatCount: formats.length,
            formatTypeCounts: typeCounts,
            acceptedVideoFormatCount: acceptedVideo,
            acceptedAudioFormatCount: acceptedAudio,
            unknownTypeCount: formatInventory.filter(item => item.normalizedKind === 'unknown').length,
            rejectedUrlCount: formatInventory.filter(item => !item.urlAllowedByApp).length,
            hostRejections,
            missingLabelCount: formatInventory.filter(item => !item.label).length,
            missingExtensionCount: formatInventory.filter(item => !item.ext).length,
            missingVideoDimensionsCount: formatInventory.filter(item =>
                item.normalizedKind === 'video' && (!item.hasWidth || !item.hasHeight)).length,
            missingExactAndApproxSizeCount: formatInventory.filter(item => !item.hasExactSize && !item.hasApproxSize).length,
            formats: formatInventory,
            sanitizedProviderPayload: safeDiagnosticValue(payload)
        }
    };
}

function withoutJson(result) {
    const { json, ...safe } = result;
    return safe;
}

function safeDiagnosticValue(value, key = '') {
    if (/^(?:format_?id|token|access_?token|refresh_?token|authorization|cookie|secret|api_?key|password|credential)$/i.test(key)) return value == null ? value : '[redacted]';
    if (typeof value === 'string') {
        return value.replace(/https?:\/\/[^\s\"'<>]+/gi, raw => {
            try { const u = new URL(raw); return u.protocol + '//' + u.hostname + '/[path-redacted]'; }
            catch { return '[redacted-url]'; }
        }).replace(/((?:token|key|secret|cookie|authorization|password)[=: ]+)[^\s,;]+/gi, '$1[redacted]')
            .replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 4000);
    }
    if (Array.isArray(value)) return value.map(item => safeDiagnosticValue(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, safeDiagnosticValue(item, childKey)]));
    return value;
}

function numberOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    return Number.isFinite(Number(value)) ? Number(value) : null;
}

function safeScalarObject(value) {
    if (Array.isArray(value)) return { count: value.length };
    if (typeof value === 'string') return {
        status: value.replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
            .replace(/(?:token|key|secret|cookie|authorization|password)\s*[:=]\s*[^\s,;]+/gi, '[redacted-credential]')
            .slice(0, 80)
    };
    if (!value || typeof value !== 'object') return null;
    return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => {
        if (/(url|endpoint|server|address|ip|token|secret|cookie|auth|password|credential|api.?key)/i.test(key) ||
            (/(host|hostname)/i.test(key) && typeof item === 'string')) {
            return [key, '[redacted]'];
        }
        if (typeof item === 'string') {
            const safe = item
                .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
                .replace(/(?:token|key|secret|cookie|authorization|password)\s*[:=]\s*[^\s,;]+/gi, '[redacted-credential]')
                .replace(/[?&][^\s"'<>]+/g, '?[redacted-query]')
                .replace(/[\u0000-\u001f\u007f]/g, ' ')
                .slice(0, 80);
            return [key, safe];
        }
        if (['number', 'boolean'].includes(typeof item) || item === null) return [key, item];
        if (Array.isArray(item)) return [key, { count: item.length }];
        if (item && typeof item === 'object') return [key, { keys: Object.keys(item).slice(0, 20) }];
        return [key, null];
    }));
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
        const summary = summarizeExtraction(testCase.name, response, testCase.url);
        results.push({ kind: 'extract', startedAt, ...summary });
        console.log(JSON.stringify({ kind: 'extract', startedAt, ...summary }, null, 2));
    }

    const reportPath = process.env.GENDOWNLOAD_DIAGNOSTIC_REPORT || '/tmp/gendownload-diagnostic.json';
    const cleanPath = process.env.GENDOWNLOAD_DIAGNOSTIC_CLEAN_REPORT || reportPath.replace(/\.json$/i, '-clean.log');
    const extractionResults = results.filter(item => item.kind === 'extract');
    const usableFormatResponses = extractionResults.filter(item => item.ok &&
        Number(item.extraction?.acceptedVideoFormatCount || 0) + Number(item.extraction?.acceptedAudioFormatCount || 0) > 0);
    const summary = {
        extractionRequests: extractionResults.length,
        httpResponses: extractionResults.filter(item => item.status !== null).length,
        usableFormatResponses: usableFormatResponses.length,
        timedOutBeforeHeaders: extractionResults.filter(item => item.stage === 'waiting_for_headers' && item.error === 'ETIMEDOUT').length,
        failures: extractionResults.filter(item => !item.ok).length,
        successfulPlatforms: [...new Set(usableFormatResponses.map(item => item.extraction?.source || item.name.split('-')[0]))]
    };
    const finalReport = {
        generatedAt: new Date().toISOString(),
        timeoutMs: DEFAULT_TIMEOUT_MS,
        summary,
        results
    };
    fs.writeFileSync(reportPath, JSON.stringify(finalReport, null, 2));
    fs.writeFileSync(cleanPath, [
        'GENDOWNLOAD DIAGNOSTIC — COMPLETE SANITIZED OBSERVATIONS', '',
        ...results.map(item => JSON.stringify(item)), '',
        'Raw binary bodies are intentionally not stored; response bytes, timing, status, format inventory and sanitized payload are retained.'
    ].join('\n') + '\n');
    console.log('GenDownload extraction summary:', JSON.stringify(summary));
    console.log('Diagnostic report written:', reportPath);
    console.log('Clean diagnostic log written:', cleanPath);
    if (summary.usableFormatResponses === 0) {
        console.error('No se confirmó ninguna extracción con formatos utilizables; el diagnóstico debe quedar en rojo, no verde.');
        process.exitCode = 1;
    }
}

main().catch((error) => {
    console.error('Diagnostic runner failed:', error?.stack || error);
    process.exitCode = 1;
});
