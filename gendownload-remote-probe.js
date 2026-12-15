'use strict';

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { isAllowedGenDownloadStreamUrl } = require('./gendownload-policy');

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60000;
const MAX_REDIRECTS = 4;
const MAX_PROXY_REQUESTS = 8;

function isPublicIpv4(address) {
    if (net.isIP(address) !== 4) return false;
    const [a, b, c] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
}

async function resolvePinnedPublicIpv4(hostname, signal, timeoutMs) {
    let timer;
    let abortHandler;
    const lookup = dns.lookup(hostname, { all: true, verbatim: true });
    const guards = [
        lookup,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('La resolución DNS del proveedor superó el tiempo máximo.')), timeoutMs);
            timer.unref?.();
        })
    ];
    if (signal) {
        guards.push(new Promise((_, reject) => {
            abortHandler = () => reject(signal.reason || new Error('La resolución DNS fue cancelada.'));
            if (signal.aborted) abortHandler();
            else signal.addEventListener('abort', abortHandler, { once: true });
        }));
    }
    let records;
    try {
        records = await Promise.race(guards);
    } finally {
        clearTimeout(timer);
        if (abortHandler) signal?.removeEventListener('abort', abortHandler);
    }
    const ipv4Records = records.filter(record => record.family === 4);
    if (!ipv4Records.length || ipv4Records.some(record => !isPublicIpv4(record.address))) {
        throw new Error('El destino del proveedor no resolvió a una IPv4 pública compatible.');
    }
    return ipv4Records[0];
}

function normalizeProbeRange(value, maxBytes) {
    const range = String(value || '');
    const match = /^bytes=(\d+)-$/i.exec(range);
    if (!match) return range || null;
    const start = Number(match[1]);
    if (!Number.isSafeInteger(start) || start < 0) return null;
    const windowBytes = Math.max(64 * 1024, Math.min(2 * 1024 * 1024, Number(maxBytes) || 2 * 1024 * 1024));
    return 'bytes=' + start + '-' + (start + windowBytes - 1);
}

function requestPinned(url, headers, signal, markStage, timeoutMs, responseHeaderTimeoutMs) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let request;
        let headerTimer;
        const clearHeaderTimer = () => { clearTimeout(headerTimer); headerTimer = null; };
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        (async () => {
            try {
                const parsed = new URL(url);
                if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
                    !isAllowedGenDownloadStreamUrl(parsed.toString())) {
                    throw new Error('La URL del proveedor no superó la política HTTPS.');
                }
                markStage('dns_start');
                const pinned = await resolvePinnedPublicIpv4(parsed.hostname, signal, timeoutMs);
                markStage('dns_pinned_ipv4');
                request = https.request(parsed, {
                    method: 'GET',
                    headers,
                    servername: parsed.hostname,
                    lookup: (_hostname, options, callback) => {
                        if (options?.all) callback(null, [pinned]);
                        else callback(null, pinned.address, pinned.family);
                    }
                }, response => { clearHeaderTimer(); markStage('upstream_headers'); finish(resolve, response); });
                const abort = () => request.destroy(new Error('La inspección remota fue cancelada.'));
                request.on('socket', socket => {
                    markStage('socket_assigned');
                    socket.once('connect', () => markStage('tcp_connected'));
                    socket.once('secureConnect', () => markStage('tls_connected'));
                });
                request.setTimeout(timeoutMs, () => {
                    const error = new Error('El proveedor tardó demasiado en responder.');
                    error.code = 'UPSTREAM_SOCKET_TIMEOUT';
                    request.destroy(error);
                });
                if (signal?.aborted) abort();
                else signal?.addEventListener('abort', abort, { once: true });
                request.once('close', () => { clearHeaderTimer(); signal?.removeEventListener('abort', abort); });
                request.once('error', error => { clearHeaderTimer(); finish(reject, error); });
                request.end();
                headerTimer = setTimeout(() => {
                    const error = new Error('El proveedor no respondió las cabeceras HTTP dentro del límite de inspección.');
                    error.code = 'UPSTREAM_HEADERS_TIMEOUT';
                    request.destroy(error);
                }, Math.max(1000, Math.min(timeoutMs, Number(responseHeaderTimeoutMs) || 5000)));
                headerTimer.unref?.();
            } catch (error) {
                finish(reject, error);
            }
        })();
    });
}

async function openValidatedUpstream(initialUrl, headers, signal, markStage, timeoutMs, responseHeaderTimeoutMs) {
    let current = initialUrl;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        const response = await requestPinned(current, headers, signal, markStage, timeoutMs, responseHeaderTimeoutMs);
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
            const location = response.headers.location;
            response.resume();
            if (!location || redirects === MAX_REDIRECTS) {
                throw new Error('El proveedor superó el límite de redirecciones.');
            }
            current = new URL(location, current).toString();
            if (!isAllowedGenDownloadStreamUrl(current)) {
                throw new Error('La redirección del proveedor no pertenece a un dominio permitido.');
            }
            continue;
        }
        return { response, finalHost: new URL(current).hostname };
    }
    throw new Error('No se pudo resolver la cadena de redirecciones del proveedor.');
}

function runFfprobe(inputUrl, options) {
    return new Promise((resolve, reject) => {
        const binary = options.ffprobeBinary || process.env.FFPROBE_BINARY || 'ffprobe';
        const child = spawn(binary, [
            '-hide_banner',
            '-loglevel', 'error',
            '-protocol_whitelist', 'http,tcp',
            '-probesize', String(options.probeSizeBytes || 2 * 1024 * 1024),
            '-analyzeduration', String(options.analyzeDurationUs || 2000000),
            '-rw_timeout', String(options.readTimeoutUs || 60000000),
            '-show_entries',
            'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,bit_rate,sample_rate,channels',
            '-of', 'json',
            inputUrl
        ], { stdio: ['ignore', 'pipe', 'pipe'] });

        let stdout = '';
        let stderr = '';
        let settled = false;
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            finish(new Error('FFprobe superó el tiempo máximo de inspección remota.'));
        }, options.timeoutMs);
        timer.unref?.();

        function finish(error, result) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', abortFromSignal);
            if (error) reject(error);
            else resolve(result);
        }

        const abortFromSignal = () => {
            child.kill('SIGKILL');
            const error = new Error('La inspección FFprobe fue cancelada.');
            error.name = 'AbortError';
            error.code = 'ABORT_ERR';
            finish(error);
        };
        if (options.signal?.aborted) abortFromSignal();
        else options.signal?.addEventListener('abort', abortFromSignal, { once: true });

        child.stdout.on('data', chunk => {
            if (stdout.length + chunk.length > 256 * 1024) {
                child.kill('SIGKILL');
                finish(new Error('FFprobe devolvió demasiados metadatos.'));
                return;
            }
            stdout += chunk.toString();
        });
        child.stderr.on('data', chunk => {
            if (stderr.length < 32 * 1024) stderr += chunk.toString().slice(0, 32 * 1024 - stderr.length);
        });
        child.once('error', finish);
        child.once('close', (code, signal) => {
            if (code !== 0) {
                const safe = stderr.split('\n').filter(line => !/https?:\/\//i.test(line)).slice(-12).join('\n');
                finish(new Error('FFprobe remoto terminó con código ' + code + ' (' + (signal || 'sin señal') + '). ' + safe));
                return;
            }
            try {
                const payload = JSON.parse(stdout);
                const streams = Array.isArray(payload.streams) ? payload.streams : [];
                const video = streams.find(item => item.codec_type === 'video');
                const audio = streams.find(item => item.codec_type === 'audio');
                if (!video || !Number.isInteger(Number(video.width)) || !Number.isInteger(Number(video.height)) ||
                    Number(video.width) <= 0 || Number(video.height) <= 0) {
                    throw new Error('FFprobe no detectó dimensiones de vídeo válidas.');
                }
                finish(null, {
                    video: {
                        codec: String(video.codec_name || ''),
                        width: Number(video.width),
                        height: Number(video.height),
                        frameRate: String(video.avg_frame_rate || video.r_frame_rate || '') || null,
                        bitrate: Number(video.bit_rate || 0) || null
                    },
                    audio: audio ? {
                        codec: String(audio.codec_name || ''),
                        sampleRate: Number(audio.sample_rate || 0) || null,
                        channels: Number(audio.channels || 0) || null,
                        bitrate: Number(audio.bit_rate || 0) || null
                    } : null
                });
            } catch (error) {
                finish(error);
            }
        });
    });
}

async function probeGenDownloadStream(value, options = {}) {
    const url = String(value || '');
    if (!isAllowedGenDownloadStreamUrl(url)) {
        throw new Error('La URL firmada no pertenece a un host permitido de GenDownload.');
    }

    const timeoutMs = Number.isFinite(Number(options.timeoutMs))
        ? Math.max(1000, Math.min(60000, Number(options.timeoutMs)))
        : DEFAULT_TIMEOUT_MS;
    const maxBytes = Number.isFinite(Number(options.maxBytes))
        ? Math.max(64 * 1024, Math.min(32 * 1024 * 1024, Number(options.maxBytes)))
        : DEFAULT_MAX_BYTES;
    const upstreamTimeoutMs = Number.isFinite(Number(options.upstreamTimeoutMs))
        ? Math.max(1000, Math.min(timeoutMs, Number(options.upstreamTimeoutMs)))
        : Math.max(1000, timeoutMs - 3000);
    // GenDownload's signed CDN can take tens of seconds to return HTTP headers.
    // Keep a generous 45s ceiling, but clear it immediately when headers arrive:
    // a fast response must never wait for the timeout. The outer FFprobe timeout
    // remains 60s, leaving time to read enough bytes and parse stream metadata.
    const responseHeaderTimeoutMs = Number.isFinite(Number(options.responseHeaderTimeoutMs))
        ? Math.max(1000, Math.min(45000, Number(options.responseHeaderTimeoutMs)))
        : 45000;
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) controller.abort(options.signal.reason);
    else options.signal?.addEventListener('abort', abortFromCaller, { once: true });
    const stages = [];
    const stageTimings = [];
    const startedAt = Date.now();
    const proxyPath = '/stream-' + crypto.randomBytes(18).toString('hex');
    const markStage = stage => {
        stages.push(stage);
        stageTimings.push({ stage, elapsedMs: Date.now() - startedAt });
    };
    let upstreamBytes = 0;
    let upstreamStatus = null;
    let finalHost = null;
    let rangeHeader = null;
    let contentRange = null;
    let acceptRanges = null;
    let proxyError = null;
    let proxyErrorCode = null;
    let requestCount = 0;

    const proxy = http.createServer(async (req, res) => {
        if (!['GET', 'HEAD'].includes(req.method) || req.url !== proxyPath || requestCount >= MAX_PROXY_REQUESTS) {
            res.writeHead(404).end();
            return;
        }
        requestCount++;
        if (req.method === 'HEAD') {
            res.writeHead(405, { Allow: 'GET' }).end();
            return;
        }
        rangeHeader = req.headers.range || null;
        try {
            const headers = {
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
                Accept: 'video/mp4,video/webm,application/octet-stream;q=0.9,*/*;q=0.1',
                'Accept-Encoding': 'identity'
            };
            // GenDownload's /api/stream endpoint is a streaming attachment, not
            // a byte-range CDN. Forwarding FFprobe's Range request can leave the
            // endpoint waiting indefinitely; read a bounded sequential prefix instead.
            let rangeMode = 'forwarded';
            try {
                const sourceHost = new URL(url).hostname.toLowerCase();
                if (sourceHost === 'gendownload.com' || sourceHost === 'dl.gendownload.com') rangeMode = 'sequential';
            } catch {}
            const forwardedRange = rangeMode === 'forwarded' ? normalizeProbeRange(rangeHeader, maxBytes) : null;
            if (forwardedRange) headers.Range = forwardedRange;
            if (rangeMode === 'sequential') markStage('range_omitted_for_stream_endpoint');
            const opened = await openValidatedUpstream(url, headers, controller.signal, markStage, upstreamTimeoutMs, responseHeaderTimeoutMs);
            const response = opened.response;
            upstreamStatus = response.statusCode;
            finalHost = opened.finalHost;
            contentRange = response.headers['content-range'] || null;
            acceptRanges = response.headers['accept-ranges'] || null;
            res.statusCode = response.statusCode || 502;
            for (const name of ['content-type', 'content-length', 'content-range']) {
                if (response.headers[name] !== undefined) res.setHeader(name, response.headers[name]);
            }
            if (forwardedRange && response.headers['accept-ranges'] !== undefined) {
                res.setHeader('accept-ranges', response.headers['accept-ranges']);
            } else if (rangeMode === 'sequential') {
                res.setHeader('accept-ranges', 'none');
            }
            let firstByteSeen = false;
            response.on('data', chunk => {
                if (!firstByteSeen) { firstByteSeen = true; markStage('upstream_first_byte'); }
                upstreamBytes += chunk.length;
                if (upstreamBytes > maxBytes) {
                    proxyError = 'Se alcanzó el límite de bytes de inspección.';
                    response.destroy(new Error(proxyError));
                    res.destroy();
                }
            });
            response.once('error', error => {
                if (!controller.signal.aborted) proxyError = error.message;
                if (!res.destroyed) res.destroy();
            });
            res.once('close', () => {
                if (!res.writableEnded && !response.destroyed) {
                    response.destroy();
                }
            });
            response.pipe(res);
        } catch (error) {
            proxyError = error.message;
            proxyErrorCode = error.code || null;
            if (!res.headersSent) res.writeHead(502);
            res.end('upstream rejected');
        }
    });

    await new Promise((resolve, reject) => {
        proxy.once('error', reject);
        proxy.listen(0, '127.0.0.1', resolve);
    });

    let result;
    let probeError = null;
    let probeErrorCode = null;
    try {
        const address = proxy.address();
        markStage('ffprobe_started');
        result = await runFfprobe('http://127.0.0.1:' + address.port + proxyPath, {
            timeoutMs,
            ffprobeBinary: options.ffprobeBinary,
            probeSizeBytes: options.probeSizeBytes,
            analyzeDurationUs: options.analyzeDurationUs,
            readTimeoutUs: options.readTimeoutUs,
            signal: controller.signal
        });
        markStage('ffprobe_completed');
    } catch (error) {
        probeError = error.message;
        probeErrorCode = error.code || null;
        markStage('ffprobe_failed');
    } finally {
        controller.abort();
        await new Promise(resolve => {
            proxy.close(resolve);
            proxy.closeAllConnections?.();
        });
        options.signal?.removeEventListener('abort', abortFromCaller);
    }

    if (!result) {
        const stageSummary = stageTimings.map(item => item.stage + ':' + item.elapsedMs).join(',');
        const failure = new Error((probeError || 'No se pudieron obtener metadatos del flujo GenDownload.') +
            ' [upstreamError=' + String(proxyError || 'none').slice(0, 140) +
            ', proxyRequests=' + requestCount + ', upstreamBytes=' + upstreamBytes +
            ', upstreamStatus=' + upstreamStatus + ', range=' + String(rangeHeader || 'none') +
            ', stages=' + stageSummary + ']');
        failure.code = proxyErrorCode || probeErrorCode ||
            (upstreamStatus >= 400 ? 'UPSTREAM_HTTP_' + upstreamStatus : 'REMOTE_PROBE_FAILED');
        failure.phase = proxyErrorCode === 'UPSTREAM_HEADERS_TIMEOUT'
            ? 'upstream_headers'
            : (proxyErrorCode ? 'upstream'
                : (upstreamStatus >= 400 ? 'upstream_http'
                    : (probeErrorCode ? 'ffprobe'
                        : (!stages.includes('upstream_first_byte') ? 'upstream_first_byte'
                            : (probeError ? 'ffprobe' : 'unknown')))));
        failure.stageTimings = stageTimings;
        failure.stages = stages;
        failure.upstreamBytes = upstreamBytes;
        failure.upstreamStatus = upstreamStatus;
        failure.finalHost = finalHost;
        failure.rangeHeader = rangeHeader;
        failure.requestCount = requestCount;
        failure.proxyErrorCode = proxyErrorCode;
        failure.probeErrorCode = probeErrorCode;
        failure.proxyError = String(proxyError || '').replace(/https?:\/\/\S+/gi, '[stream-url]').slice(0, 240);
        failure.elapsedMs = Date.now() - startedAt;
        throw failure;
    }

    return {
        ...result,
        probeBytes: upstreamBytes,
        upstreamStatus,
        finalHost,
        rangeHeader,
        contentRange,
        acceptRanges,
        rangeSupported: upstreamStatus === 206 && Boolean(contentRange),
        requestCount,
        elapsedMs: Date.now() - startedAt,
        requestStages: stages,
        stageTimings
    };
}

module.exports = { probeGenDownloadStream, normalizeProbeRange };
