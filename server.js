const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const dns = require('dns').promises;
const https = require('https');
const net = require('net');
const { promisify } = require('util');
const { pipeline, Readable, Transform, PassThrough } = require('stream');
const { spawn } = require('child_process');
const { isFragmentedMp4 } = require('./mp4-container');
const { getPlatformProviderPolicy, canUseFallback } = require('./platform-provider-policy');
const { assertDeliveredVideoHeight, assertDetectedVideoDimensions } = require('./media-quality');
const { isAllowedGenDownloadStreamUrl: isAllowedGenDownloadStreamUrlPolicy, describeProviderPayloadShape } = require('./gendownload-policy');
const { probeGenDownloadFormats, setRemoteProbeAdmissionPaused } = require('./gendownload-format-probe');
const { getGenDownloadReportedDimensions, hasYoutubeFormatEvidence } = require('./gendownload-format-metadata');
const { getYoutubeFallbackCriteria, selectYoutubeFallbackFormat } = require('./youtube-format-policy');
const { isAdvertisableVideoFormat, selectExactVideoFormat } = require('./download-quality-policy');
const { createSemaphore } = require('./yt-dlp-semaphore');
const { getMp3ProcessingMode } = require('./audio-processing-policy');
const { createResourceAdmissionController } = require('./resource-admission');
const { buildPublicError } = require('./extraction-errors');
const { buildYtDlpProviderSnapshot } = require('./yt-dlp-provider-diagnostics');
const { buildGenDownloadProviderSnapshot } = require('./gendownload-provider-diagnostics');
const { parseTikTokUrlKey, getTikTokVariantDimensions, getTikTokCodecPriority, sortTikTokFallbackFormats } = require('./tiktok-format-policy');
const { runAudioDownloadWithInstagramRetry } = require('./instagram-audio-retry');
const { createTranscriptionRouter } = require('./transcription/router');
const { enrichTikTokCreatorPage, getTikTokCreatorFromVideoUrl, isTikTokVideoUrl, mergeTikTokVideoIntoEntries } = require('./transcription/tiktok_creator');

const app = express();
const pipelineAsync = promisify(pipeline);
const YTDLP_BINARY = process.env.YTDLP_BINARY || '/usr/local/bin/yt-dlp';
const TIKTOK_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 OPR/118.0.0.0';
const INFO_CACHE_TTL = 2 * 60 * 1000;
// Audio choices must survive a long video download; the source metadata can be refreshed on use.
const AUDIO_SELECTION_TOKEN_TTL_MS = 30 * 60 * 1000;
const infoCache = new Map();
const infoCacheEntryByData = new WeakMap();
function cacheInfoEntry(url, entry) {
    infoCache.set(url, entry);
    if (entry?.data && typeof entry.data === 'object') infoCacheEntryByData.set(entry.data, entry);
}
// Tokens opacos para seleccionar formatos sin exponer IDs internos de extractores al navegador.
const publicFormatTokens = new Map();
const publicAudioFormatTokens = new Map();
const CREATOR_FEED_CACHE_TTL = 60 * 1000;
const creatorFeedCache = new Map();
// URLs multimedia de TikTok quedan solo en el servidor y caducan con la caché.
const tiktokDirectCache = new Map();
// Estado efímero de extracción para informar actividad real de cada proveedor.
const youtubeExtractionStatuses = new Map();
const YOUTUBE_STATUS_TTL = 5 * 60 * 1000;
function setYoutubeExtractionStatus(id, patch) {
    if (!/^[a-f0-9]{12}$/i.test(String(id || ''))) return;
    const now = Date.now();
    for (const [key, value] of youtubeExtractionStatuses) {
        if (now - value.updatedAt > YOUTUBE_STATUS_TTL) youtubeExtractionStatuses.delete(key);
    }
    const current = youtubeExtractionStatuses.get(id) || { status: 'starting', providers: {}, createdAt: now };
    youtubeExtractionStatuses.delete(id);
    youtubeExtractionStatuses.set(id, { ...current, ...patch, updatedAt: now });
    while (youtubeExtractionStatuses.size > 512) {
        youtubeExtractionStatuses.delete(youtubeExtractionStatuses.keys().next().value);
    }
}

// Concurrencia controlada: todas las solicitudes se encolan; no se rechazan por cantidad.
const configuredMaxActiveDownloads = Number.parseInt(process.env.MAX_ACTIVE_DOWNLOADS || '2', 10);
const MAX_ACTIVE_DOWNLOADS = Number.isFinite(configuredMaxActiveDownloads)
    ? Math.max(1, Math.min(4, configuredMaxActiveDownloads))
    : 2;
// yt-dlp fallback is CPU-heavy on Render's fractional CPU allocation. Keep one
// extractor active by default; GenDownload provider requests remain parallel.
const configuredMaxConcurrentYtDlpExtractors = Number.parseInt(process.env.MAX_CONCURRENT_YTDLP_EXTRACTORS || '1', 10);
const MAX_CONCURRENT_YTDLP_EXTRACTORS = Number.isFinite(configuredMaxConcurrentYtDlpExtractors)
    ? Math.max(1, Math.min(2, configuredMaxConcurrentYtDlpExtractors))
    : 1;
const ytDlpExtractionSemaphore = createSemaphore(MAX_CONCURRENT_YTDLP_EXTRACTORS);
const downloadSemaphore = createSemaphore(MAX_ACTIVE_DOWNLOADS);
// La presión de recursos pausa únicamente nuevas admisiones. Los trabajos que ya
// obtuvieron un cupo conservan su slot y continúan hasta finalizar normalmente.
// Enable automatic resource admission on Render, where cgroup metrics describe
// the service container. Local/CI runs keep the semaphore concurrency cap but
// do not fail closed on hosts that do not expose container resource counters.
const resourceAdmissionEnabled = process.env.RESOURCE_ADMISSION_ENABLED === 'true' ||
    (process.env.RESOURCE_ADMISSION_ENABLED !== 'false' && Boolean(process.env.RENDER_SERVICE_ID));
const resourceAdmissionController = resourceAdmissionEnabled
    ? createResourceAdmissionController(downloadSemaphore, {
        pauseAt: 70,
        resumeAt: 65,
        intervalMs: 1000,
        onChange: event => {
            if (!event.error) setRemoteProbeAdmissionPaused(event.paused);
            if (event.error) {
                console.warn('[resource admission] sample unavailable:', event.error.message);
                return;
            }
            const cpu = Number.isFinite(event.sample?.cpuPercent) ? event.sample.cpuPercent.toFixed(1) + '%' : 'n/a';
            const memory = Number.isFinite(event.sample?.memoryPercent) ? event.sample.memoryPercent.toFixed(1) + '%' : 'n/a';
            console.info('[resource admission]', JSON.stringify({ paused: event.paused, cpu, memory, reason: event.reason }));
        }
    })
    : null;
if (resourceAdmissionController) resourceAdmissionController.start();
else console.info('[resource admission] disabled outside Render unless explicitly enabled.');
const downloadJobs = new Map();

const genDownloadAnalysisJobs = new Map();
const GENDOWNLOAD_ANALYSIS_BUDGET_MS = 120000;
const GENDOWNLOAD_ANALYSIS_TTL_MS = 5 * 60 * 1000;

function applyGenDownloadProbeSnapshot(cacheEntry, probedFormats) {
    if (!cacheEntry || !Array.isArray(probedFormats)) return;
    const byId = new Map(probedFormats.map(format => [String(format.formatId), format]));
    cacheEntry.providerFormats.splice(0, cacheEntry.providerFormats.length,
        ...cacheEntry.providerFormats.map(format => ({ ...format, ...(byId.get(String(format.formatId)) || {}) })));
    for (const format of cacheEntry.data?.formats || []) {
        const metadata = byId.get(String(format.formatId));
        if (!metadata) continue;
        format.width = Number(metadata.width || 0);
        format.height = Number(metadata.height || 0);
        format.detectedWidth = metadata.detectedWidth || null;
        format.detectedHeight = metadata.detectedHeight || null;
        format.providerReportedWidth = metadata.providerReportedWidth || format.providerReportedWidth || null;
        format.providerReportedHeight = metadata.providerReportedHeight || format.providerReportedHeight || null;
        format.qualityUnverified = metadata.qualityUnverified === true;
        format.metadataVerified = metadata.metadataVerified === true;
        format.metadataVerificationPending = false;
        if (metadata.metadataVerified) format.hasAudio = metadata.probeAudioAvailable;
    }
    cacheEntry.time = Date.now();
}

function startGenDownloadAnalysis(url, diagnosticId, cacheEntry) {
    if (!cacheEntry || cacheEntry.providerName !== 'gendownload' ||
        !Array.isArray(cacheEntry.providerFormats) || !cacheEntry.providerFormats.length ||
        !Array.isArray(cacheEntry.data?.formats) || !cacheEntry.data.formats.length) return null;
    const existing = genDownloadAnalysisJobs.get(diagnosticId);
    if (existing && existing.url === url) return existing;
    if (existing && existing.status === 'running') cancelGenDownloadAnalysis(diagnosticId, 'superseded');
    const now = Date.now();
    const controller = new AbortController();
    // Cada diagnóstico trabaja sobre su propia instantánea. Dos solicitudes del
    // mismo enlace nunca comparten objetos mutables ni resultados FFprobe.
    const analysisCacheEntry = {
        ...cacheEntry,
        time: now,
        data: {
            ...cacheEntry.data,
            formats: cacheEntry.data.formats.map(format => ({
                ...format, width: 0, height: 0, detectedWidth: null, detectedHeight: null,
                qualityUnverified: true, metadataVerified: false, metadataVerificationPending: true
            })),
            audioFormats: (cacheEntry.data.audioFormats || []).map(format => ({ ...format }))
        },
        providerFormats: cacheEntry.providerFormats.map(format => ({
            ...format,
            width: 0, height: 0, detectedWidth: null, detectedHeight: null,
            qualityUnverified: true, metadataVerified: false
        })),
        providerAudioFormats: (cacheEntry.providerAudioFormats || []).map(format => ({ ...format }))
    };
    infoCacheEntryByData.set(analysisCacheEntry.data, analysisCacheEntry);
    if (infoCache.get(url) === cacheEntry) cacheInfoEntry(url, analysisCacheEntry);
    const job = {
        diagnosticId, url, cacheEntry: analysisCacheEntry, controller, status: 'running',
        createdAt: now, updatedAt: now, completed: 0, revision: 0,
        total: new Set(analysisCacheEntry.providerFormats.map(format => format.url)).size,
        publicTokens: new Map(), timer: null
    };
    job.timer = setTimeout(() => cancelGenDownloadAnalysis(diagnosticId, 'budget_exceeded'), GENDOWNLOAD_ANALYSIS_BUDGET_MS);
    job.timer.unref?.();
    genDownloadAnalysisJobs.set(diagnosticId, job);
    pruneGenDownloadAnalysisJobs();
    probeGenDownloadFormats(analysisCacheEntry.providerFormats.map(format => ({ ...format })), {
        concurrency: 4, budgetMs: GENDOWNLOAD_ANALYSIS_BUDGET_MS, signal: controller.signal,
        onProgress: progress => {
            if (controller.signal.aborted || genDownloadAnalysisJobs.get(diagnosticId) !== job) return;
            const partial = analysisCacheEntry.providerFormats.map(format => {
                if (format.url !== progress.url) return format;
                if (!progress.result?.ok) return { ...format, width: 0, height: 0, qualityUnverified: true, metadataVerified: false };
                const video = progress.result.video;
                return {
                    ...format, width: Number(video.width), height: Number(video.height),
                    detectedWidth: Number(video.width), detectedHeight: Number(video.height),
                    qualityUnverified: false, metadataVerified: true,
                    probeAudioAvailable: Boolean(progress.result.audio)
                };
            });
            applyGenDownloadProbeSnapshot(analysisCacheEntry, partial);
            const probeLog = {
                diagnosticId, platform: 'youtube', formatId: cacheEntry.providerFormats.find(format => format.url === progress.url)?.formatId || null,
                elapsedMs: Number(progress.result?.elapsedMs || 0),
                queueWaitMs: Number(progress.result?.queueWaitMs || 0)
            };
            if (progress.result?.ok) {
                console.info('[gendownload remote probe success]', JSON.stringify({
                    ...probeLog, actualWidth: progress.result.video.width,
                    actualHeight: progress.result.video.height,
                    probeBytes: progress.result.probeBytes || 0,
                    stageTimings: progress.result.stageTimings || []
                }));
            } else {
                console.warn('[gendownload remote probe failed]', JSON.stringify({
                    ...probeLog, reason: progress.result?.reason || 'probe_failed',
                    errorCode: progress.result?.errorCode || null,
                    phase: progress.result?.phase || 'unknown',
                    stages: progress.result?.stages || [],
                    stageTimings: progress.result?.stageTimings || [],
                    upstreamBytes: progress.result?.upstreamBytes || 0,
                    upstreamStatus: progress.result?.upstreamStatus || null,
                    finalHost: progress.result?.finalHost || null,
                    requestCount: progress.result?.requestCount || 0,
                    proxyErrorCode: progress.result?.proxyErrorCode || null,
                    probeErrorCode: progress.result?.probeErrorCode || null,
                    proxyError: progress.result?.proxyError || null,
                    error: progress.result?.errorMessage || null
                }));
            }
            job.completed = progress.completed;
            job.revision++;
            job.updatedAt = Date.now();
        }
    }).then(probed => {
        if (controller.signal.aborted || genDownloadAnalysisJobs.get(diagnosticId) !== job) return;
        applyGenDownloadProbeSnapshot(analysisCacheEntry, probed);
        job.completed = new Set(probed.filter(format => format.metadataVerified || format.probeFailure !== 'probe_not_run').map(format => format.url)).size;
        job.status = probed.some(format => format.metadataVerified) && probed.some(format => !format.metadataVerified)
            ? 'partial' : (probed.every(format => format.metadataVerified) ? 'completed' : 'failed');
        job.revision++;
        job.updatedAt = Date.now();
        console.info('[gendownload remote probe summary]', JSON.stringify({
            diagnosticId, platform: 'youtube', probed: probed.filter(format => format.metadataVerified).length,
            failed: probed.filter(format => !format.metadataVerified).length,
            elapsedMs: job.updatedAt - job.createdAt, formats: probed.length
        }));
    }).catch(error => {
        if (genDownloadAnalysisJobs.get(diagnosticId) !== job) return;
        job.status = controller.signal.aborted ? 'cancelled' : 'failed';
        job.errorCode = String(error?.code || error?.name || 'PROBE_FAILED').slice(0, 80);
        job.updatedAt = Date.now();
        console.warn('[gendownload background analysis error]', JSON.stringify({
            diagnosticId, platform: 'youtube', status: job.status, errorCode: job.errorCode,
            elapsedMs: job.updatedAt - job.createdAt
        }));
    }).finally(() => clearTimeout(job.timer));
    return job;
}

function cancelGenDownloadAnalysis(diagnosticId, reason = 'cancelled_by_user') {
    const job = genDownloadAnalysisJobs.get(String(diagnosticId || ''));
    if (!job || job.status !== 'running') return false;
    job.status = 'cancelled';
    job.cancelReason = reason;
    job.revision++;
    job.updatedAt = Date.now();
    clearTimeout(job.timer);
    const abortMessage = reason === 'budget_exceeded'
        ? 'El análisis remoto alcanzó el límite de 120 segundos.'
        : (reason === 'expired' ? 'El análisis remoto expiró.'
            : (reason === 'superseded' ? 'El análisis fue sustituido por una nueva solicitud.'
                : 'El análisis remoto se canceló porque comenzó la descarga.'));
    job.controller.abort(new Error(abortMessage));
    console.info('[gendownload background analysis cancelled]', JSON.stringify({
        diagnosticId: job.diagnosticId, platform: 'youtube', reason, completed: job.completed, total: job.total,
        elapsedMs: job.updatedAt - job.createdAt
    }));
    return true;
}

function pruneGenDownloadAnalysisJobs() {
    const now = Date.now();
    for (const [id, job] of genDownloadAnalysisJobs) {
        if (now - job.updatedAt > GENDOWNLOAD_ANALYSIS_TTL_MS) {
            cancelGenDownloadAnalysis(id, 'expired');
            genDownloadAnalysisJobs.delete(id);
        }
    }
}

function getGenDownloadAnalysisPayload(job) {
    const formats = (job.cacheEntry.data.formats || []).filter(format => isAdvertisableVideoFormat(format, job.cacheEntry.data.platform))
        .map(format => toPublicFormat(format, job.cacheEntry.data.duration, job.url, job.publicTokens, job.cacheEntry, job.cacheEntry.data.platform === 'tiktok'));
    const verified = formats.filter(format => format.metadataVerified === true).length;
    return {
        diagnosticId: job.diagnosticId, status: job.status, completed: job.completed,
        total: job.total, verified, revision: job.revision, updatedAt: job.updatedAt,
        cancelReason: job.cancelReason || null, formats,
        metadataVerificationPending: job.status === 'running',
        metadataVerificationFailed: ['partial', 'failed', 'cancelled'].includes(job.status),
        elapsedMs: Math.max(0, job.updatedAt - job.createdAt)
    };
}


function updateDownloadJob(jobId, patch) {
    if (!/^[a-f0-9]{16,32}$/i.test(String(jobId || ''))) return;
    const now = Date.now();
    for (const [key, job] of downloadJobs) {
        if (now - job.updatedAt > 30 * 60 * 1000) downloadJobs.delete(key);
    }
    const current = downloadJobs.get(jobId) || { createdAt: now, status: 'active', phase: 'preparando descarga', percent: 0 };
    downloadJobs.set(jobId, { ...current, ...patch, updatedAt: now });
}

function acquireDownloadSlot(signal) {
    return downloadSemaphore.acquire(signal);
}

app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
});

app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Transcripción aislada: rutas, cola, temporales y motor propios.
app.use('/api/transcription', createTranscriptionRouter({ resolveSource: resolveAudioSourceForTranscription, ytDlpSemaphore: ytDlpExtractionSemaphore }));
app.set('trust proxy', 1);

function normalizeUrl(value) {
    return typeof value === 'string' ? value.trim() : '';
}

const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/tiff', 'image/x-icon', 'image/vnd.microsoft.icon']);
const MAX_DIRECT_IMAGE_BYTES = 20 * 1024 * 1024;

function isPrivateAddress(address) {
    const family = net.isIP(address);
    if (family === 4) {
        const p = address.split('.').map(Number);
        const inRange = (base, mask) => {
            const value = p.reduce((acc, octet) => (acc * 256) + octet, 0);
            const network = base.split('.').map(Number).reduce((acc, octet) => (acc * 256) + octet, 0);
            const block = Math.pow(2, 32 - mask);
            return Math.floor(value / block) === Math.floor(network / block);
        };
        return [
            ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
            ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
            ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
            ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
            ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
        ].some(([base, mask]) => inRange(base, mask));
    }
    if (family === 6) {
        const normalized = address.toLowerCase().split('%')[0];
        return !/^[23]/.test(normalized) ||
            normalized.startsWith('2001:db8:') ||
            normalized.startsWith('2001:10:') ||
            normalized.startsWith('2002:') ||
            normalized.startsWith('::ffff:');
    }
    return true;
}

async function resolveAndAssertPublicHost(hostname, message = 'El enlace resuelve a una dirección no pública.') {
    const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error(message);
    if (net.isIP(host)) {
        if (isPrivateAddress(host)) throw new Error(message);
        return [];
    }
    let timer;
    try {
        const records = await Promise.race([
            dns.lookup(host, { all: true, verbatim: true }),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), 3000); })
        ]);
        if (!records.length || records.some(record => isPrivateAddress(record.address))) throw new Error(message);
        return records;
    } catch (error) {
        if (error?.message === message) throw error;
        throw new Error(error?.message === 'DNS_TIMEOUT' ? 'La resolución DNS superó el tiempo permitido.' : 'No se pudo validar la dirección pública del enlace.');
    } finally {
        clearTimeout(timer);
    }
}

async function assertPublicHttpsUrl(value) {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        throw new Error('Solo se admiten enlaces HTTPS públicos para archivos directos.');
    }
    await resolveAndAssertPublicHost(parsed.hostname, 'No se permiten direcciones de red privadas.');
    return parsed;
}

async function assertPublicHttpUrl(value) {
    let parsed;
    try { parsed = new URL(value); } catch {
        throw new Error('El enlace no es válido. Comprueba que hayas copiado la URL completa.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error('Solo se admiten enlaces HTTP o HTTPS públicos, sin credenciales.');
    }
    await resolveAndAssertPublicHost(parsed.hostname);
    return parsed;
}

async function fetchValidatedPublicUrl(value, options = {}) {
    let current = value;
    const maxRedirects = Number.isInteger(options.maxRedirects) ? Math.max(0, Math.min(5, options.maxRedirects)) : 4;
    for (let redirects = 0; redirects <= maxRedirects; redirects++) {
        const parsed = await assertPublicHttpUrl(current);
        if (typeof options.validateUrl === 'function' && !options.validateUrl(parsed)) {
            throw new Error('El destino de la redirección no pertenece a un dominio permitido.');
        }
        const response = await fetch(current, {
            method: options.method || 'GET',
            signal: options.signal,
            headers: options.headers || {},
            redirect: 'manual'
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel().catch(() => {});
            if (!location || redirects === maxRedirects) throw new Error('El enlace tiene demasiadas redirecciones.');
            const nextUrl = new URL(location, current).toString();
            try { options.onRedirect?.({ status: response.status, fromHost: new URL(current).hostname, toHost: new URL(nextUrl).hostname, redirectCount: redirects + 1 }); } catch {}
            current = nextUrl;
            continue;
        }
        try { options.onResponse?.({ status: response.status, host: new URL(current).hostname, contentType: response.headers.get('content-type') || null }); } catch {}
        return response;
    }
    throw new Error('No se pudo resolver la cadena de redirecciones.');
}

async function fetchPublicImage(url, method = 'HEAD', signal = undefined) {
    let current = url;
    for (let redirects = 0; redirects <= 4; redirects++) {
        await assertPublicHttpsUrl(current);
        const response = await fetch(current, {
            method,
            redirect: 'manual',
            signal,
            headers: {
                'user-agent': 'MediaGrabPro/1.0 (+direct-image-download)',
                accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.1',
                ...(method === 'GET' ? { range: 'bytes=0-' } : {})
            }
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel().catch(() => {});
            if (!location || redirects === 4) throw new Error('El enlace de imagen tiene demasiadas redirecciones.');
            current = new URL(location, current).toString();
            continue;
        }
        return { response, url: current };
    }
    throw new Error('No se pudo abrir el enlace de imagen.');
}

async function getDirectImageInfo(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        let result = await fetchPublicImage(url, 'HEAD', controller.signal);
        let type = String(result.response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        let length = Number(result.response.headers.get('content-length') || 0);
        if (!result.response.ok && ![405, 501].includes(result.response.status)) {
            await result.response.body?.cancel().catch(() => {});
            return null;
        }
        await result.response.body?.cancel().catch(() => {});
        if ([405, 501].includes(result.response.status) || !type || (IMAGE_MIME_TYPES.has(type) && !length)) {
            result = await fetchPublicImage(url, 'GET', controller.signal);
            type = String(result.response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            length = Number(result.response.headers.get('content-length') || 0);
            await result.response.body?.cancel().catch(() => {});
            if (!result.response.ok) return null;
        }
        if (!IMAGE_MIME_TYPES.has(type)) return null;
        if (length > MAX_DIRECT_IMAGE_BYTES) throw new Error('La imagen supera el límite de 20 MB.');
        const filename = safeImageFilename(result.url, type);
        return {
            mediaType: 'image',
            title: filename,
            thumbnail: result.url,
            sourceUrl: result.url,
            uploader: 'Imagen desde enlace directo',
            platform: 'image',
            duration: 0, views: 0, likes: 0,
            formats: [{ quality: 'Imagen original · ' + type.replace('image/', '').toUpperCase(), ext: type.split('/')[1], directDownload: true, formatId: 'image-original', height: 1, width: null }]
        };
    } finally {
        clearTimeout(timer);
    }
}

function detectPlatform(url) {
    try {
        const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
        if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'tiktok';
        if (host === 'douyin.com' || host.endsWith('.douyin.com') || host === 'iesdouyin.com' || host.endsWith('.iesdouyin.com')) return 'douyin';
        if (host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch') return 'facebook';
        if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) return 'x';
        if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'instagram';
        if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') return 'youtube';
        if (host === 'xhamster.com' || host.endsWith('.xhamster.com')) return 'xhamster';
        if (host === 'pornhub.com' || host.endsWith('.pornhub.com')) return 'pornhub';
        if (host === 'xvideos.com' || host.endsWith('.xvideos.com')) return 'xvideos';
        if (host === 'redgifs.com' || host.endsWith('.redgifs.com')) return 'redgifs';
        if (host === 'reddit.com' || host.endsWith('.reddit.com') || host === 'redd.it' || host.endsWith('.redd.it')) return 'reddit';
        if (['redtube.com', 'youporn.com', 'tube8.com', 'spankbang.com', 'eporner.com', 'tnaflix.com', 'xnxx.com'].some(domain => host === domain || host.endsWith('.' + domain))) return 'adult_extra';
        return 'generic';
    } catch {
        return 'unknown';
    }
}

function isAdultVideoPlatform(platform) {
    return ['xhamster', 'pornhub', 'xvideos', 'adult_extra', 'redgifs'].includes(String(platform || '').toLowerCase());
}

function cookieFileArgs(platform) {
    // Sitios para adultos: analizar solo contenido accesible sin sesión/cookies.
    if (isAdultVideoPlatform(platform) || platform === 'reddit') return [];
    const cookieFile = platform === 'youtube'
        ? (process.env.YOUTUBE_COOKIES_FILE || process.env.YTDLP_COOKIES_FILE)
        : process.env.YTDLP_COOKIES_FILE;
    return cookieFile ? ['--cookies', cookieFile] : [];
}

function buildBaseArgs(platform) {
    const args = {
        noWarnings: true,
        noPlaylist: true,
        jsRuntimes: 'deno'
    };
    if (platform === 'tiktok') args.userAgent = TIKTOK_USER_AGENT;
    // Reddit: yt-dlp procesa publicaciones públicas; no se suministran cookies de sesión.

    // No fijamos una lista de clientes de YouTube: sus respuestas pueden
    // cambiar y la selección predeterminada de yt-dlp puede adaptarse mejor.
    return args;
}

function isTikTokHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return host === 'tiktok.com' || host.endsWith('.tiktok.com');
}

function isTikTokMediaUrl(value) {
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        return isTikTokHost(host) ||
            host.endsWith('.tiktokcdn.com') ||
            host.endsWith('.tiktokcdn-us.com') ||
            host.endsWith('.byteoversea.com') ||
            host.endsWith('.ibytedtos.com') ||
            host.endsWith('.bytefcdn-oversea.com') ||
            host.endsWith('.tiktokv.com');
    } catch {
        return false;
    }
}

function createTimeoutSignal(parentSignal, timeoutMs) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(parentSignal?.reason);
    const timer = setTimeout(() => controller.abort(new Error('La solicitud superó el tiempo límite.')), timeoutMs);
    timer.unref?.();
    if (parentSignal?.aborted) controller.abort(parentSignal.reason);
    else parentSignal?.addEventListener('abort', onAbort, { once: true });
    return {
        signal: controller.signal,
        abort(reason) { if (!controller.signal.aborted) controller.abort(reason); },
        cleanup() {
            clearTimeout(timer);
            parentSignal?.removeEventListener('abort', onAbort);
        }
    };
}

// Respaldo inspirado en el extractor web de Cobalt: leer el JSON de rehidratación
// de una página pública y mantener las URLs multimedia únicamente en el backend.
async function getTikTokWebInfo(url, parentSignal) {
    const parsedInput = new URL(url);
    if (!isTikTokHost(parsedInput.hostname)) throw new Error('La URL no pertenece a TikTok.');
    const timeout = createTimeoutSignal(parentSignal, 20000);
    try {
        const response = await fetchValidatedPublicUrl(url, {
            signal: timeout.signal,
            headers: {
                'user-agent': TIKTOK_USER_AGENT,
                'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'accept-language': 'en-US,en;q=0.8'
            },
            validateUrl: parsed => parsed.protocol === 'https:' && isTikTokHost(parsed.hostname)
        });
        if (!response.ok) throw new Error('TikTok respondió HTTP ' + response.status + '.');
        if (Number(response.headers.get('content-length') || 0) > 10 * 1024 * 1024) {
            throw new Error('La página de TikTok es demasiado grande para analizarla.');
        }
        const html = await response.text();
        const script = html.match(/<script[^>]*id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i);
        if (!script) throw new Error('TikTok no devolvió los datos de vídeo esperados.');
        const payload = JSON.parse(script[1]);
        const videoDetail = payload?.__DEFAULT_SCOPE__?.['webapp.video-detail'];
        if (!videoDetail || videoDetail.statusMsg) throw new Error('El vídeo no está disponible públicamente o TikTok no entregó sus datos.');
        const detail = videoDetail?.itemInfo?.itemStruct;
        if (!detail?.video) throw new Error('No se encontró una pista de vídeo pública en la página.');
        const video = detail.video;
        const cookieValues = typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie()
            : [response.headers.get('set-cookie') || ''];
        const cookie = cookieValues.map(value => String(value).split(';')[0]).filter(Boolean).join('; ');
        const referer = response.url;
        const candidates = [];
        let sourceIndex = 0;
        for (const item of (Array.isArray(video.bitrateInfo) ? video.bitrateInfo : [])) {
            const playAddress = item?.PlayAddr || item?.playAddr || {};
            const urls = playAddress.UrlList || playAddress.urlList || [];
            const mediaUrl = urls.find(isTikTokMediaUrl);
            const parsedKey = parseTikTokUrlKey(playAddress.UrlKey || playAddress.urlKey);
            const dimensions = getTikTokVariantDimensions(item, video, parsedKey);
            if (mediaUrl && dimensions?.height) {
                const codec = parsedKey?.codec || (item?.IsBytevc1 || item?.isBytevc1 ? 'h265' : 'h264');
                candidates.push({
                    sourceIndex: sourceIndex++,
                    width: dimensions.width, height: dimensions.height,
                    fps: Number(item.Fps || item.fps || item.FPS || video.fps || 0),
                    bitrateKbps: parsedKey?.bitrateKbps || Number(item.Bitrate || item.bitrate || item.bit_rate || 0) / 1000,
                    filesize: Number(playAddress.DataSize || playAddress.dataSize || item.DataSize || 0),
                    qualityRank: parsedKey?.qualityRank ?? -1,
                    codec, codecPriority: getTikTokCodecPriority(codec),
                    formatNote: codec === 'bytevc2' ? 'UNPLAYABLE' : 'Playback video',
                    url: mediaUrl
                });
            }
        }
        const playUrls = typeof video.playAddr === 'string'
            ? [video.playAddr]
            : (video.playAddr?.UrlList || video.playAddr?.urlList || []);
        const playUrl = playUrls.find(isTikTokMediaUrl);
        const playDimensions = getTikTokVariantDimensions({}, video, null);
        if (playUrl && playDimensions?.height) {
            const matchingQuality = candidates
                .filter(item => item.width === playDimensions.width)
                .reduce((best, item) => Math.max(best, Number(item.qualityRank ?? -1)), -1);
            candidates.push({
                sourceIndex: sourceIndex++,
                width: playDimensions.width, height: playDimensions.height,
                fps: Number(video.fps || 0), bitrateKbps: 0, filesize: 0,
                qualityRank: matchingQuality, codec: 'h264',
                codecPriority: getTikTokCodecPriority('h264'),
                formatNote: 'Direct video', url: playUrl
            });
        }
        const seenMediaUrls = new Set();
        const uniqueCandidates = candidates.filter(item => {
            if (seenMediaUrls.has(item.url)) return false;
            seenMediaUrls.add(item.url);
            return true;
        });
        const orderedCandidates = sortTikTokFallbackFormats(uniqueCandidates);
        const mediaByFormat = new Map();
        const formats = orderedCandidates.map((item, index) => {
            const formatId = 'tiktok-direct-' + index + '-' + String(item.width || 0) + 'x' + item.height;
            mediaByFormat.set(formatId, { url: item.url, cookie, referer });
            return {
                quality: item.width && item.height ? item.width + '×' + item.height : item.height + 'p',
                height: item.height, width: item.width || null, fps: item.fps || null,
                ext: 'mp4', filesize: item.filesize || null,
                hasAudio: typeof video.hasAudio === 'boolean' ? video.hasAudio : null,
                bitrateKbps: Number(item.bitrateKbps || 0),
                videoBitrateKbps: Number(item.bitrateKbps || 0),
                formatQuality: Number(item.qualityRank ?? -1),
                vcodec: item.codec || 'h264', formatNote: item.formatNote || '',
                formatId
            };
        });
        if (!formats.length) throw new Error('TikTok no entregó enlaces multimedia con una resolución verificable.');
        // mediaByFormat was populated together with the ranked fallback formats.
        const now = Date.now();
        for (const [key, entry] of tiktokDirectCache) {
            if (now - entry.time >= INFO_CACHE_TTL) tiktokDirectCache.delete(key);
        }
        tiktokDirectCache.set(url, { time: now, mediaByFormat });
        const author = detail.author || {};
        const stats = detail.stats || {};
        const thumbnail = video.cover || video.originCover || video.dynamicCover || '';
        return {
            title: typeof detail.desc === 'string' && detail.desc.trim() ? detail.desc.trim().slice(0, 300) : 'Vídeo de TikTok',
            thumbnail: Array.isArray(thumbnail) ? thumbnail[0] || '' : String(thumbnail || ''),
            duration: Number(video.duration || 0),
            views: Number(stats.playCount || 0),
            likes: Number(stats.diggCount || 0),
            uploader: author.nickname || author.uniqueId || 'TikTok',
            platform: 'tiktok',
            formats
        };
    } finally {
        timeout.cleanup();
    }
}

async function downloadTikTokDirect(url, formatId, outputTemplate, parentSignal) {
    let entry = tiktokDirectCache.get(url);
    if (!entry || Date.now() - entry.time >= INFO_CACHE_TTL || !entry.mediaByFormat.has(formatId)) {
        await getTikTokWebInfo(url, parentSignal);
        entry = tiktokDirectCache.get(url);
    }
    const media = entry?.mediaByFormat.get(formatId);
    if (!media || !isTikTokMediaUrl(media.url)) throw new Error('El enlace multimedia de TikTok caducó o ya no es válido. Vuelve a analizar el vídeo.');
    const timeout = createTimeoutSignal(parentSignal, 12 * 60 * 1000);
    const baseName = path.basename(outputTemplate).replace('.%(ext)s', '');
    const routeDir = path.join(path.dirname(outputTemplate), 'route-direct');
    const filePath = path.join(routeDir, baseName + '.mp4');
    const startedAt = Date.now();
    try {
        await fs.promises.mkdir(routeDir, { recursive: true });
        const headers = {
            'user-agent': TIKTOK_USER_AGENT,
            'referer': media.referer || 'https://www.tiktok.com/',
            'accept': '*/*'
        };
        if (media.cookie && isTikTokHost(new URL(media.url).hostname)) headers.cookie = media.cookie;
        const response = await fetchValidatedPublicUrl(media.url, {
            headers,
            signal: timeout.signal,
            validateUrl: parsed => parsed.protocol === 'https:' && isTikTokMediaUrl(parsed.toString())
        });
        if (!response.ok || !response.body) throw new Error('El servidor multimedia de TikTok respondió HTTP ' + response.status + '.');
        const contentType = String(response.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html') || contentType.includes('application/json')) {
            throw new Error('TikTok devolvió una página de verificación en lugar del vídeo.');
        }
        await pipelineAsync(Readable.fromWeb(response.body), fs.createWriteStream(filePath), { signal: timeout.signal });
        const stat = await fs.promises.stat(filePath);
        if (!stat.size) throw new Error('TikTok devolvió un archivo vacío.');
        return { route: 'direct', selector: formatId, outputDir: routeDir, attempts: 1, elapsedMs: Date.now() - startedAt };
    } finally {
        timeout.cleanup();
    }
}

function safeImageFilename(url, contentType) {
    let pathname = '';
    try { pathname = new URL(url).pathname; } catch {}
    let name = path.basename(pathname) || 'imagen.' + String(contentType || 'image/jpeg').split('/')[1];
    try { name = decodeURIComponent(name); } catch { /* Conserva el nombre codificado si la URL contiene escapes inválidos. */ }
    name = safeFilename(name);
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) {
        const extension = ({
            'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
            'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp',
            'image/tiff': 'tiff', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico'
        })[contentType] || 'img';
        name += '.' + extension;
    }
    return name;
}

function safeFilename(name) {
    const clean = String(name || 'video')
        .normalize('NFKC')
        .replace(/[<>:"/\\|?*\x00-\x1F\r\n]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
    return clean || 'video';
}

function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
}
function contentDisposition(name, height, extension = 'mp4') {
    const safeExtension = /^[a-z0-9]{2,8}$/i.test(String(extension || '')) ? String(extension).toLowerCase() : 'mp4';
    const qualitySuffix = '_' + String(height) + 'p.' + safeExtension;
    // Reserve room for the quality and extension before truncating long titles.
    const safeTitle = safeFilename(String(name || 'video')).slice(0, Math.max(1, 120 - qualitySuffix.length)).trim();
    const filename = (safeTitle || 'video') + qualitySuffix;
    const ascii = filename.normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\x20-\x7E]/g, '_')
        .replace(/["\\]/g, '_')
        .replace(/[\r\n]/g, '_');
    return "attachment; filename=\"" + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(filename);
}

function runBinary(args, options = {}) {
    return new Promise((resolve, reject) => {
        const binary = typeof options.binary === 'string' && options.binary.startsWith('/') ? options.binary : YTDLP_BINARY;
        const child = spawn(binary, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: options.killProcessGroup === true,
            env: options.env ? { ...process.env, ...options.env } : process.env
        });
        const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180000;
        const killGraceMs = Number.isFinite(Number(options.killGraceMs)) && Number(options.killGraceMs) >= 0
            ? Number(options.killGraceMs)
            : 3000;
        let stdout = '';
        let stderr = '';
        const getSafeStderr = () => options.redactStderr
            ? stderr
                .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL_REDACTED]')
                .replace(/((?:cookie|set-cookie|authorization|proxy-authorization)\b[^:\r\n]*:\s*)[^\r\n]*/gi, '$1[REDACTED]')
            : stderr;
        let settled = false;
        let timedOut = false;
        let timeoutHandle;
        let killHandle;
        let groupTerminationRequested = false;
        const signalChildTree = signal => {
            if (options.killProcessGroup === true && Number.isInteger(child.pid) && child.pid > 1) {
                try { process.kill(-child.pid, signal); return; } catch {}
            }
            try { child.kill(signal); } catch {}
        };
        const cleanup = () => {
            clearTimeout(timeoutHandle);
            if (!groupTerminationRequested) clearTimeout(killHandle);
            options.signal?.removeEventListener('abort', abortChild);
        };
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            cleanup();
            fn(value);
        };
        const abortChild = () => {
            if (child.exitCode !== null || child.killed || groupTerminationRequested) return;
            groupTerminationRequested = true;
            signalChildTree('SIGTERM');
            killHandle = setTimeout(() => signalChildTree('SIGKILL'), killGraceMs);
            killHandle.unref?.();
        };
        timeoutHandle = setTimeout(() => {
            timedOut = true;
            abortChild();
        }, timeoutMs);
        timeoutHandle.unref?.();
        if (options.signal?.aborted) abortChild();
        else options.signal?.addEventListener('abort', abortChild, { once: true });
        if (typeof options.onSpawn === 'function') child.once('spawn', () => { try { options.onSpawn(child.pid); } catch {} });
        child.stdout.on('data', d => {
            const remaining = (8 * 1024 * 1024) - stdout.length;
            if (remaining > 0) stdout += d.toString().slice(0, remaining);
        });
        let stderrLineBuffer = '';
        const emitStderrLines = chunk => {
            stderrLineBuffer += chunk.toString();
            const lines = stderrLineBuffer.split(/\r?\n/);
            stderrLineBuffer = lines.pop() || '';
            if (stderrLineBuffer.length > 16 * 1024) stderrLineBuffer = '';
            for (const line of lines) {
                if (line.length <= 16 * 1024 && typeof options.onStderrLine === 'function' && line.trim()) {
                    try { options.onStderrLine(line); } catch {}
                }
            }
        };
        child.stderr.on('data', d => {
            const remaining = (256 * 1024) - stderr.length;
            if (remaining > 0) stderr += d.toString().slice(0, remaining);
            emitStderrLines(d);
        });
        child.on('error', error => finish(reject, error));
        child.on('close', code => {
            if (timedOut) {
                const error = new Error(`yt-dlp superó el límite de ${Math.round(timeoutMs / 1000)} segundos.`);
                error.code = 'ETIMEDOUT';
                error.stderr = getSafeStderr();
                finish(reject, error);
            } else if (options.signal?.aborted) {
                const error = new Error('La solicitud fue cancelada porque el cliente se desconectó.');
                error.code = 'ABORT_ERR';
                error.stderr = getSafeStderr();
                finish(reject, error);
            } else if (code === 0) finish(resolve, { stdout, stderr: getSafeStderr() });
            else {
                const safeStderr = getSafeStderr();
                const error = new Error(safeStderr || `yt-dlp terminó con código ${code}`);
                error.stderr = safeStderr;
                error.code = code;
                finish(reject, error);
            }
        });
    });
}

async function runYtDlp(args, options = {}) {
    const slot = await ytDlpExtractionSemaphore.acquire(options.signal, stats => {
        try { options.onSemaphoreQueued?.(stats); } catch {}
        console.info('[yt-dlp extraction queued]', JSON.stringify({
            active: stats.active, queueDepth: stats.queueDepth, limit: stats.limit
        }));
    });
    try {
        const stats = ytDlpExtractionSemaphore.getStats();
        const acquired = {
            waitMs: slot.waitMs, queued: slot.queued,
            active: stats.active, queueDepth: stats.queued, limit: stats.limit
        };
        try { options.onSemaphoreAcquired?.(acquired); } catch {}
        if (slot.queued) console.info('[yt-dlp extraction slot acquired]', JSON.stringify(acquired));
        return await runBinary(args, options);
    } finally {
        slot.release();
    }
}

function normalizeFormats(output, platform = '') {
    const all = Array.isArray(output.formats) ? output.formats : [];
    const hasSeparateAudioTrack = all.some(f =>
        String(f.vcodec || '') === 'none' &&
        Boolean(f.acodec) && String(f.acodec) !== 'none'
    );
    const candidates = all.map((f, providerIndex) => {
        const inferredHeight = getFormatHeight({
            ...f,
            label: [f.format_note, f.resolution, f.format, f.format_id].filter(Boolean).join(' ')
        }, platform);
        const maxHeight = platform === 'youtube' ? 7680 : 4320;
        const rawHeight = Number(f.height || 0);
        const height = rawHeight > 0
            ? (Number.isInteger(rawHeight) && rawHeight <= maxHeight ? rawHeight : 0)
            : inferredHeight;
        const vcodec = String(f.vcodec || '');
        const rawWidth = Number(f.width || 0);
        const width = rawWidth > 0
            ? (Number.isInteger(rawWidth) && rawWidth <= 7680 ? rawWidth : 0)
            : getFormatWidth(f);
        // Algunos formatos progresivos/directos de X omiten vcodec en los
        // metadatos aunque sí incluyen dimensiones. No descartarlos por eso:
        // la resolución explícita también identifica una pista de vídeo.
        const rawWidthProvided = f.width !== undefined && f.width !== null && f.width !== '';
        const rawHeightProvided = f.height !== undefined && f.height !== null && f.height !== '';
        const rawWidthValid = !rawWidthProvided || (Number.isInteger(rawWidth) && rawWidth >= 0 && rawWidth <= 7680);
        const rawHeightValid = !rawHeightProvided || (Number.isInteger(rawHeight) && rawHeight >= 0 && rawHeight <= maxHeight);
        const dimensionsWithinPixelLimit = width === 0 || height === 0 || width * height <= 7680 * 4320;
        const hasVideoEvidence = rawWidthValid && rawHeightValid && dimensionsWithinPixelLimit && (vcodec === 'none'
            ? false
            : (Boolean(vcodec) || (height > 0 && width > 0) ||
                (platform === 'xvideos' && height > 0)));
        return { ...f, _providerIndex: providerIndex, _normalizedHeight: height, _normalizedWidth: width, _normalizedVcodec: vcodec, _hasVideoEvidence: hasVideoEvidence };
    }).filter(f =>
        f.format_id !== undefined && f.format_id !== null && String(f.format_id).length > 0 &&
        f._hasVideoEvidence && f._normalizedHeight > 0
    ).map(f => ({
        formatId: String(f.format_id),
        providerIndex: Number.isInteger(f._providerIndex) ? f._providerIndex : null,
        height: Number(f._normalizedHeight),
        width: Number(f._normalizedWidth || 0),
        fps: Number(f.fps || 0),
        ext: String(f.ext || '').toLowerCase(),
        vcodec: String(f._normalizedVcodec || 'unknown'),
        acodec: String(f.acodec || ''),
        hasAudio: f.acodec === 'none' ? false : (f.acodec ? true : null),
        canCombineAudio: hasSeparateAudioTrack,
        // Mantener separados los datos exactos, aproximados, de vídeo y totales.
        // yt-dlp no garantiza que todos estos campos estén disponibles.
        filesize: Number(f.filesize) > 0 ? Number(f.filesize) : (Number(f.filesize_approx) > 0 ? Number(f.filesize_approx) : null),
        filesizeExact: Number(f.filesize) > 0 ? Number(f.filesize) : null,
        filesizeApprox: !(Number(f.filesize) > 0) && Number(f.filesize_approx) > 0 ? Number(f.filesize_approx) : null,
        bitrateKbps: Number(f.tbr || ((Number(f.vbr) || 0) + (Number(f.abr) || 0)) || f.vbr || 0),
        videoBitrateKbps: Number(f.vbr || 0),
        totalBitrateKbps: Number(f.tbr || 0),
        audioBitrateKbps: Number(f.abr || 0),
        dynamicRange: String(f.dynamic_range || ''),
        formatNote: String(f.format_note || ''),
        formatQuality: Number(f.quality || 0),
        sizeVerified: false
    }));

    // Conservamos el orden y todas las variantes válidas que entrega yt-dlp.
    // No puntuamos, reordenamos ni descartamos formatos por bitrate, resolución,
    // códec, FPS, contenedor o tamaño: son atributos independientes.
    return candidates.map(f => ({
        quality: f.width && f.height ? String(f.width) + '×' + String(f.height) : '',
        resolutionVerified: Boolean(f.width && f.height),
        height: f.height,
        width: f.width || null,
        fps: f.fps || null,
        ext: f.ext || '',
        filesize: f.filesize,
        hasAudio: f.hasAudio,
        canCombineAudio: Boolean(f.canCombineAudio),
        bitrateKbps: Number(f.bitrateKbps || 0),
        videoBitrateKbps: Number(f.videoBitrateKbps || 0),
        totalBitrateKbps: Number(f.totalBitrateKbps || 0),
        audioBitrateKbps: Number(f.audioBitrateKbps || 0),
        filesizeExact: f.filesizeExact || null,
        filesizeApprox: f.filesizeApprox || null,
        dynamicRange: f.dynamicRange || '',
        formatNote: f.formatNote || '',
        formatQuality: Number(f.formatQuality || 0),
        sizeVerified: false,
        vcodec: f.vcodec && f.vcodec !== 'unknown' ? f.vcodec : '',
        acodec: f.acodec || null,
        formatId: f.formatId,
        providerIndex: f.providerIndex
    }));
}

function normalizeAudioFormats(output) {
    const all = Array.isArray(output?.formats) ? output.formats : [];
    return all.filter(f => f?.format_id != null && String(f.format_id).length > 0 &&
        String(f.vcodec || '') === 'none' && Boolean(f.acodec) && String(f.acodec) !== 'none'
    ).map(f => ({
        ext: String(f.ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8),
        audioCodec: String(f.acodec || '').slice(0, 40),
        bitrateKbps: Number(f.abr || f.tbr || 0) > 0 ? Number(f.abr || f.tbr) : null,
        sampleRateHz: Number(f.asr || f.sample_rate || 0) > 0 ? Number(f.asr || f.sample_rate) : null,
        bitDepth: Number(f.bits_per_sample || f.bit_depth || 0) > 0 ? Number(f.bits_per_sample || f.bit_depth) : null,
        channels: Number(f.audio_channels || f.channels || 0) > 0 ? Number(f.audio_channels || f.channels) : null,
        filesize: Number(f.filesize) > 0 ? Number(f.filesize) : null,
        filesizeApprox: Number(f.filesize) > 0 ? null : (Number(f.filesize_approx) > 0 ? Number(f.filesize_approx) : null),
        formatId: String(f.format_id),
    }));
}

function isAllowedGenDownloadStreamUrl(value) {
    return isAllowedGenDownloadStreamUrlPolicy(value);
}

function getFormatHeight(format, platform = '') {
    const maxHeight = platform === 'youtube' ? 7680 : 4320;
    const explicit = Number(format?.height || format?.resolutionHeight || format?.videoHeight || 0);
    if (Number.isInteger(explicit) && explicit > 0 && explicit <= maxHeight) return explicit;
    const label = String(format?.label || format?.quality || format?.resolution || format?.format_note || format?.format || '');
    const dimensions = /(\d{3,4})\s*[x×]\s*(\d{3,4})/i.exec(label);
    if (dimensions && Number(dimensions[2]) <= maxHeight) return Number(dimensions[2]);
    const match = /(\d{3,4})\s*p\b/i.exec(label);
    if (platform !== 'youtube' && match && Number(match[1]) <= maxHeight) return Number(match[1]);
    if (platform !== 'youtube' && /\b4k\b/i.test(label)) return 2160;
    if (platform !== 'youtube' && /\b2k\b/i.test(label)) return 1440;
    return 0;
}

function getFormatWidth(format) {
    const explicit = Number(format?.width || format?.resolutionWidth || format?.videoWidth || 0);
    if (Number.isInteger(explicit) && explicit > 0 && explicit <= 7680) return explicit;
    const label = String(format?.label || format?.quality || format?.resolution || format?.format_note || format?.format || '');
    const dimensions = /(\d{3,4})\s*[x×]\s*(\d{3,4})/i.exec(label);
    return dimensions ? Number(dimensions[1]) : 0;
}

function getFormatBitrateKbps(format) {
    for (const key of ['bitrateKbps', 'bitrate_kbps', 'tbr', 'vbr', 'videoBitrateKbps', 'video_bitrate_kbps']) {
        const value = Number(format?.[key] || 0);
        if (Number.isFinite(value) && value > 0) return value;
    }
    for (const key of ['bitrate', 'bit_rate', 'videoBitrate', 'video_bitrate', 'bandwidth']) {
        const value = Number(format?.[key] || 0);
        if (Number.isFinite(value) && value > 0) return value >= 100000 ? value / 1000 : value;
    }
    return 0;
}

function getFormatFilesize(format) {
    for (const key of ['filesize', 'fileSize', 'filesizeBytes', 'size_bytes', 'contentLength']) {
        const value = Number(format?.[key] || 0);
        if (Number.isFinite(value) && value > 0) return value;
    }
    return null;
}

/**
 * Consultar solo encabezados del enlace firmado para conocer su tamaño antes
 * de mostrar las calidades. Se validan los saltos de redirección para no convertir
 * el sondeo en una vía de acceso a direcciones privadas.
 */
async function probeProviderFileSize(value, parentSignal = undefined, preferRange = false) {
    if (!isAllowedGenDownloadStreamUrl(value)) return null;
    const timeout = createTimeoutSignal(parentSignal, 4500);
    let current = value;
    try {
        for (let redirects = 0; redirects <= 3; redirects++) {
            if (!isAllowedGenDownloadStreamUrl(current)) return null;
            await assertPublicHttpsUrl(current);

            // En tamaños repetidos, preferimos Content-Range frente a HEAD:
            // algunos proveedores entregan un Content-Length genérico en HEAD.
            if (preferRange) {
                const ranged = await fetch(current, {
                    method: 'GET',
                    redirect: 'manual',
                    signal: timeout.signal,
                    headers: { range: 'bytes=0-0', accept: '*/*', 'user-agent': 'MediaGrabPro/1.0 (+metadata-probe)' }
                });
                if ([301, 302, 303, 307, 308].includes(ranged.status)) {
                    const location = ranged.headers.get('location');
                    await ranged.body?.cancel().catch(() => {});
                    if (!location || redirects === 3) return null;
                    current = new URL(location, current).toString();
                    continue;
                }
                const contentRange = ranged.headers.get('content-range') || '';
                const rangeMatch = /\/([0-9]+)\s*$/.exec(contentRange);
                const rangedLength = Number(ranged.headers.get('content-length') || 0);
                const rangedStatus = ranged.status;
                await ranged.body?.cancel().catch(() => {});
                if (rangedStatus === 206 && rangeMatch) return Number(rangeMatch[1]);
                if (rangedStatus === 200 && Number.isSafeInteger(rangedLength) && rangedLength > 1) return rangedLength;
            }

            const response = await fetch(current, {
                method: 'HEAD',
                redirect: 'manual',
                signal: timeout.signal,
                headers: { accept: '*/*', 'user-agent': 'MediaGrabPro/1.0 (+metadata-probe)' }
            });
            if ([301, 302, 303, 307, 308].includes(response.status)) {
                const location = response.headers.get('location');
                await response.body?.cancel().catch(() => {});
                if (!location || redirects === 3) return null;
                current = new URL(location, current).toString();
                continue;
            }
            const headLength = Number(response.headers.get('content-length') || 0);
            const contentRange = response.headers.get('content-range') || '';
            const status = response.status;
            await response.body?.cancel().catch(() => {});
            const totalMatch = /\/([0-9]+)\s*$/.exec(contentRange);
            if (status === 206 && totalMatch) return Number(totalMatch[1]);
            if (status === 200 && Number.isSafeInteger(headLength) && headLength > 0) return headLength;
            if (![405, 501].includes(status) && !response.ok) return null;

            const ranged = await fetch(current, {
                method: 'GET',
                redirect: 'manual',
                signal: timeout.signal,
                headers: { range: 'bytes=0-0', accept: '*/*', 'user-agent': 'MediaGrabPro/1.0 (+metadata-probe)' }
            });
            if ([301, 302, 303, 307, 308].includes(ranged.status)) {
                const location = ranged.headers.get('location');
                await ranged.body?.cancel().catch(() => {});
                if (!location || redirects === 3) return null;
                current = new URL(location, current).toString();
                continue;
            }
            const finalRange = ranged.headers.get('content-range') || '';
            const finalMatch = /\/([0-9]+)\s*$/.exec(finalRange);
            const finalLength = Number(ranged.headers.get('content-length') || 0);
            const finalStatus = ranged.status;
            await ranged.body?.cancel().catch(() => {});
            if (finalStatus === 206 && finalMatch) return Number(finalMatch[1]);
            if (finalStatus === 200 && Number.isSafeInteger(finalLength) && finalLength > 1) return finalLength;
            return null;
        }
    } catch (error) {
        if (!timeout.signal.aborted) {
            console.info('[provider size probe unavailable]', JSON.stringify({
                provider: 'gendownload',
                name: error?.name,
                message: String(error?.message || error).slice(0, 180)
            }));
        }
        return null;
    } finally {
        timeout.cleanup();
    }
}

async function readJsonResponseLimited(response, maxBytes) {
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > maxBytes) {
        await response.body?.cancel().catch(() => {});
        throw new Error('GenDownload devolvió una respuesta demasiado grande.');
    }
    if (!response.body) throw new Error('GenDownload devolvió una respuesta vacía.');
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel().catch(() => {});
                throw new Error('GenDownload superó el límite de tamaño de respuesta.');
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8'));
}

async function getGenDownloadInfo(url, platform, signal = undefined, options = {}) {
    const controller = new AbortController();
    // YouTube mantiene un presupuesto total de 120 s, pero GenDownload no puede
    // consumirlo entero: reservamos al menos 45 s para el respaldo secuencial yt-dlp.
    const configuredYoutubeTimeout = Number.parseInt(process.env.GENDOWNLOAD_YOUTUBE_TIMEOUT_MS || '60000', 10);
    const youtubeTimeoutMs = Number.isFinite(configuredYoutubeTimeout)
        ? Math.max(15000, Math.min(60000, configuredYoutubeTimeout))
        : 60000;
    const requestedTimeout = Number(options.timeoutMs || 0);
    const timeoutMs = requestedTimeout
        ? Math.max(1000, Math.min(120000, requestedTimeout))
        : (platform === 'youtube' ? youtubeTimeoutMs : 20000);
    const timer = setTimeout(() => controller.abort(new Error('GenDownload superó el límite de ' + timeoutMs + ' ms.')), timeoutMs);
    const abortFromCaller = () => controller.abort(signal?.reason);
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', abortFromCaller, { once: true });
    }

    try {
        const response = await fetch('https://gendownload.com/api/extract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ url }),
            redirect: 'error',
            signal: controller.signal
        });
        if (!response.ok) throw new Error('GenDownload respondió HTTP ' + response.status);
        const payload = await readJsonResponseLimited(response, 2 * 1024 * 1024);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.formats) || payload.formats.length > 100) {
            throw new Error('GenDownload devolvió una respuesta sin formatos válidos.');
        }

        const duration = normalizeDurationSeconds(payload.duration, payload.duration_string, payload.durationString);
        const providerFormats = [];
        const providerAudioFormats = [];
        const audioFormats = [];
        const formats = payload.formats.map((format, index) => {
            const type = String(format?.type || '').toLowerCase();
            const streamUrl = String(format?.url || '');
            if (type === 'audio' && isAllowedGenDownloadStreamUrl(streamUrl)) {
                const ext = String(format?.ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
                const formatId = 'gendownload-audio-' + index;
                const filesize = getFormatFilesize(format);
                const audioMeta = getAudioFormatMetadata(format);
                const audioFormat = { formatId, ext, ...audioMeta, filesize, filesizeApprox: null };
                audioFormats.push(audioFormat);
                providerAudioFormats.push({
                    ...audioFormat, url: streamUrl, rawType: type,
                    rawFormatKeys: Object.keys(format || {}),
                    rawMetadata: Object.fromEntries(Object.entries(format || {}).filter(([key]) => key !== 'url'))
                });
                return null;
            }
            const { height, width } = getGenDownloadReportedDimensions(format, platform);
            const isVideoFormat = type === 'video' || (platform === 'youtube' && !type && hasYoutubeFormatEvidence(format, { width, height }));
            if (!isVideoFormat || !isAllowedGenDownloadStreamUrl(streamUrl)) return null;
            const ext = String(format?.ext || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'mp4';
            const formatId = 'gendownload-' + index;
            const providerLabel = format?.label || format?.quality || format?.resolution || format?.format_note || (platform === 'youtube' ? format?.format : '') || '';
            const label = String(providerLabel || (platform === 'youtube' ? '' : (height + 'p'))).slice(0, 80);
            const fps = Number(format?.fps || format?.frameRate || format?.framerate || 0) || 0;
            const providerResolution = platform === 'youtube' ? String(format?.resolution || '').slice(0, 80) : '';
            const providerQuality = platform === 'youtube' ? String(format?.quality || '').slice(0, 80) : '';
            const providerFormatNote = platform === 'youtube' ? String(format?.format_note || '').slice(0, 120) : '';
            const vcodec = platform === 'youtube' ? String(format?.vcodec || format?.videoCodec || format?.video_codec || '').slice(0, 80) : '';
            const acodec = platform === 'youtube' ? String(format?.acodec || format?.audioCodec || format?.audio_codec || '').slice(0, 80) : '';
            const bitrateKbps = getFormatBitrateKbps(format);
            const filesize = getFormatFilesize(format);
            providerFormats.push({
                formatId, height: height || 0, width, fps, providerResolution, providerQuality, providerFormatNote, vcodec, acodec, bitrateKbps, estimatedBitrateKbps: 0,
                qualityUnverified: platform === 'youtube' ? !(height > 0 && width > 0) : !height,
                filesize, reportedFilesize: filesize, probedFilesize: null,
                reportedBitrateKbps: bitrateKbps, rawType: type,
                rawFormatKeys: Object.keys(format || {}),
                rawMetadata: Object.fromEntries(Object.entries(format || {}).filter(([key]) => key !== 'url')),
                url: streamUrl, ext, label
            });
            return {
                quality: label,
                height: height || 0,
                qualityUnverified: platform === 'youtube' ? !(height > 0 && width > 0) : !height,
                width,
                fps,
                ext,
                filesize: filesize || undefined,
                hasAudio: format?.acodec === 'none' || format?.audioCodec === 'none' || format?.hasAudio === false
                    ? false
                    : (format?.acodec || format?.audioCodec || format?.hasAudio === true ? true : null),
                bitrateKbps,
                providerResolution,
                providerQuality,
                providerFormatNote,
                vcodec,
                acodec: acodec || null,
                estimatedBitrateKbps: 0,
                formatId
            };
        // Mantener el orden original de GenDownload: no inferimos una jerarquía
        // de calidad a partir de resolución, bitrate, tamaño o FPS.
        }).filter(Boolean);

        // Devolver GenDownload sin esperar a FFprobe. Las dimensiones declaradas
        // por YouTube se conservan solo como referencia, nunca como calidad confirmada.
        if (platform === 'youtube') {
            for (const format of providerFormats) {
                format.providerReportedWidth = Number(format.width || 0) || null;
                format.providerReportedHeight = Number(format.height || 0) || null;
                format.width = 0;
                format.height = 0;
                format.qualityUnverified = true;
                format.metadataVerified = false;
            }
            for (const format of formats) {
                const providerFormat = providerFormats.find(item => item.formatId === format.formatId);
                format.providerReportedWidth = providerFormat?.providerReportedWidth || null;
                format.providerReportedHeight = providerFormat?.providerReportedHeight || null;
                format.width = 0;
                format.height = 0;
                format.qualityUnverified = true;
                format.metadataVerified = false;
                format.metadataVerificationPending = true;
            }
        }

        if (!formats.length && !audioFormats.length) throw new Error('GenDownload no devolvió enlaces de audio o vídeo utilizables.');

        // No hacemos HEAD ni GET Range especulativos para estimar tamaños.
        // FFprobe usa GET Range acotados únicamente para inspeccionar metadatos del stream,
        // detrás de un proxy con validación de host/redirecciones y límites de bytes/tiempo.
        // No descargamos el archivo completo durante el análisis; el tamaño exacto se obtiene
        // al recibir el archivo seleccionado durante la descarga.
        const reportedSizeCounts = new Map();
        for (const format of providerFormats) {
            const size = Number(format.filesize || 0);
            if (size > 0) reportedSizeCounts.set(size, (reportedSizeCounts.get(size) || 0) + 1);
        }
        const suspiciousRepeatedYoutubeSizes = platform === 'youtube' &&
            providerFormats.length >= 3 &&
            [...reportedSizeCounts.values()].some(count => count >= Math.ceil(providerFormats.length / 2));
        for (const format of providerFormats) {
            format.probedFilesize = null;
            if (suspiciousRepeatedYoutubeSizes) format.filesize = null;
            format.estimatedBitrateKbps = 0;
        }
        for (const format of formats) {
            const providerFormat = providerFormats.find(item => item.formatId === format.formatId);
            format.filesize = providerFormat?.filesize || undefined;
            format.filesizeApprox = Number(format.filesize || 0) > 0;
            format.sizeVerified = false;
            format.estimatedBitrateKbps = 0;
        }

        // GenDownload's declared bitrate and filesize are retained as reported metadata,
        // but we do not derive a bitrate estimate from an unverified filesize.
        console.info('[gendownload provider snapshot]', JSON.stringify({ platform, ...buildGenDownloadProviderSnapshot(payload) }));
        console.info('[gendownload raw response inventory]', JSON.stringify({
            platform,
            topLevelKeys: Object.keys(payload),
            formatCount: payload.formats.length,
            shape: describeProviderPayloadShape(payload)
        }));
        console.info('[provider format metadata]', JSON.stringify({
            platform,
            totalFormats: formats.length,
            sizesKnown: formats.filter(format => Number(format.filesize || 0) > 0).length,
            widthKnown: formats.filter(format => Number(format.width || 0) > 0).length,
            heightKnown: formats.filter(format => Number(format.height || 0) > 0).length,
            bothDimensionsKnown: formats.filter(format => Number(format.width || 0) > 0 && Number(format.height || 0) > 0).length,
            unverifiedQualityCount: formats.filter(format => format.qualityUnverified).length,
            duration,
            formats: providerFormats.map(format => ({
                formatId: format.formatId,
                providerIndex: Number((/gendownload-(\d+)/.exec(format.formatId) || [])[1] || -1),
                label: format.label,
                width: format.width || null,
                height: format.height,
                fps: format.fps || null,
                rawFormatKeys: format.rawFormatKeys,
                rawMetadataKeys: Object.keys(format.rawMetadata || {}),
                rawMetadataTypes: Object.fromEntries(Object.entries(format.rawMetadata || {}).map(([key, value]) => [
                    key, value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
                ])),
                qualityUnverified: Boolean(format.qualityUnverified),
                rawType: format.rawType,
                bitrateKbps: format.bitrateKbps || null,
                reportedBitrateKbps: format.reportedBitrateKbps || null,
                reportedFilesize: format.reportedFilesize || null,
                probedFilesize: format.probedFilesize || null,
                finalFilesize: format.filesize || null,
                estimatedBitrateKbps: format.estimatedBitrateKbps || null
            }))
        }));

        const data = {
            title: typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim().slice(0, 300) : 'Video sin título',
            thumbnail: typeof payload.thumbnail === 'string' && /^https:\/\//i.test(payload.thumbnail) ? payload.thumbnail : '',
            duration,
            views: Number.isFinite(Number(payload.views)) ? Number(payload.views) : 0,
            likes: Number.isFinite(Number(payload.likes)) ? Number(payload.likes) : 0,
            uploader: typeof payload.author === 'string' ? payload.author.slice(0, 200) : 'Desconocido',
            platform,
            formats,
            audioFormats,
            extractionProvider: 'gendownload'
        };
        // Retain the complete non-URL provider payload in the short-lived server cache.
        // Signed stream URLs remain only in the dedicated internal format records.
        const rawProviderMetadata = {
            ...payload,
            formats: payload.formats.map(format => {
                if (!format || typeof format !== 'object' || Array.isArray(format)) return format;
                const { url: _signedStreamUrl, ...metadata } = format;
                return metadata;
            })
        };
        return { data, providerFormats, providerAudioFormats, rawProviderMetadata };
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', abortFromCaller);
    }
}
async function getCobaltDirectInfo(url, platform, signal = undefined) {
    const configuredEndpoint = String(process.env.COBALT_API_URL || '').trim();
    if (!configuredEndpoint) return null;
    let endpoint;
    try { endpoint = new URL(configuredEndpoint); } catch { throw new Error('COBALT_API_URL no es una URL válida.'); }    if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
        throw new Error('COBALT_API_URL debe apuntar a una instancia Cobalt autorizada.');    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const abortFromCaller = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', abortFromCaller, { once: true });
    }
    try {
        const response = await fetch(endpoint, {
            method: 'POST',
            redirect: 'error',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ url, downloadMode: 'auto', filenameStyle: 'basic' })
        });
        if (!response.ok) throw new Error('La instancia Cobalt respondió HTTP ' + response.status + '.');
        const payload = await response.json();
        if (!payload || !['tunnel', 'redirect'].includes(String(payload.status || '').toLowerCase()) || typeof payload.url !== 'string') {
            throw new Error('Cobalt no devolvió un enlace multimedia directo compatible.');
        }
        await assertPublicHttpsUrl(payload.url);
        const filename = safeFilename(String(payload.filename || 'mediagrab-cobalt').slice(0, 180));
        const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(filename) || /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(payload.url);
        const ext = (extMatch?.[1] || 'mp4').toLowerCase();
        const formatId = 'cobalt-direct';
        return {
            data: {
                title: filename.replace(/\.[a-z0-9]{2,5}$/i, '') || 'Descarga multimedia',
                thumbnail: '',
                duration: 0, views: 0, likes: 0,
                uploader: 'Proveedor Cobalt',
                platform,
                formats: [{
                    quality: 'Archivo original · Cobalt',
                    height: 720,
                    width: null,
                    fps: null,
                    ext,
                    filesize: null,
                    hasAudio: typeof payload.hasAudio === 'boolean' ? payload.hasAudio : null,
                    bitrateKbps: 0,
                    formatId,
                    directDownload: true
                }],
                extractionProvider: 'cobalt'
            },
            providerFormats: [{ formatId, height: 720, url: payload.url, ext, filename }]
        };
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', abortFromCaller);
    }
}

function getYouTubeVideoId(value) {
    try {
        const parsed = new URL(value);
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (host === 'youtu.be') return parsed.pathname.split('/').filter(Boolean)[0] || '';
        if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
            const direct = parsed.searchParams.get('v');
            if (direct) return direct;
            const parts = parsed.pathname.split('/').filter(Boolean);
            if (['shorts', 'embed', 'live', 'v'].includes(parts[0])) return parts[1] || '';
        }
    } catch {}
    return '';
}

function parseIsoDuration(value) {
    const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(String(value || '').trim());
    if (!match) return 0;
    return (Number(match[1] || 0) * 3600) + (Number(match[2] || 0) * 60) + Number(match[3] || 0);
}

function normalizeDurationSeconds(...values) {
    for (const value of values) {
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
            if (value > 0) return Math.floor(value);
            continue;
        }
        if (typeof value !== 'string') continue;
        const text = value.trim();
        if (!text) continue;
        if (/^PT/i.test(text)) {
            const seconds = parseIsoDuration(text);
            if (seconds > 0) return Math.floor(seconds);
            continue;
        }
        if (/^\d+(?:\.\d+)?$/.test(text)) {
            const seconds = Number(text);
            if (Number.isFinite(seconds) && seconds > 0) return Math.floor(seconds);
            continue;
        }
        if (/^\d{1,3}:\d{1,2}(?::\d{1,2})?$/.test(text)) {
            const parts = text.split(':').map(Number);
            const seconds = parts.length === 3
                ? parts[0] * 3600 + parts[1] * 60 + parts[2]
                : parts[0] * 60 + parts[1];
            if (Number.isFinite(seconds) && seconds > 0) return seconds;
        }
    }
    return 0;
}

async function getYouTubeApiInfo(url) {
    const apiKey = process.env.YOUTUBE_API_KEY;
    const videoId = getYouTubeVideoId(url);
    if (!apiKey || !videoId) return null;

    const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos');
    endpoint.searchParams.set('part', 'snippet,contentDetails,statistics,status');
    endpoint.searchParams.set('id', videoId);
    endpoint.searchParams.set('key', apiKey);

    // La API oficial aporta metadatos, nunca enlaces de descarga. Un timeout
    // corto evita que su disponibilidad retrase el extractor de formatos.
    const timeout = createTimeoutSignal(undefined, 8000);
    let response;
    let payload;
    try {
        response = await fetch(endpoint, {
            headers: { accept: 'application/json' },
            signal: timeout.signal
        });
        if (!response.ok) throw new Error(`YouTube Data API respondió HTTP ${response.status}`);
        payload = await response.json();
    } finally {
        timeout.cleanup();
    }
    const item = payload.items && payload.items[0];
    if (!item) throw new Error('La API de YouTube no encontró un vídeo público con ese enlace.');

    const snippet = item.snippet || {};
    const statistics = item.statistics || {};
    const privacyStatus = item.status && item.status.privacyStatus || 'unknown';
    if (privacyStatus === 'private') {
        const error = new Error('El vídeo está marcado como privado en YouTube.');
        error.code = 'PRIVATE_VIDEO';
        throw error;
    }
    const thumbnails = snippet.thumbnails || {};
    const thumbnail = thumbnails.maxres || thumbnails.standard || thumbnails.high || thumbnails.medium || thumbnails.default;
    return {
        title: snippet.title || 'Video sin título',
        thumbnail: thumbnail && thumbnail.url || '',
        duration: parseIsoDuration(item.contentDetails && item.contentDetails.duration),
        views: Number(statistics.viewCount || 0),
        likes: Number(statistics.likeCount || 0),
        uploader: snippet.channelTitle || 'Desconocido',
        creatorId: String(snippet.channelId || ''),
        creatorUrl: snippet.channelId ? 'https://www.youtube.com/channel/' + encodeURIComponent(snippet.channelId) + '/videos' : '',
        privacyStatus,
        platform: 'youtube',
        formats: [],
        infoOnly: true,
        notice: 'Información obtenida de la API de YouTube. La descarga sigue dependiendo de los formatos que pueda extraer yt-dlp.'
    };
}

async function getXPostImageInfo(url, signal = undefined) {
    // X's public oEmbed endpoint can expose a post preview even when the post has no video.
    // It is only used as a preview/image fallback; it is not treated as proof of account status.
    const endpoint = new URL('https://publish.twitter.com/oembed');
    endpoint.searchParams.set('url', url);
    endpoint.searchParams.set('omit_script', 'true');
    const response = await fetch(endpoint, {
        headers: { accept: 'application/json', 'user-agent': 'MediaGrabPro/1.0' },
        signal,
        redirect: 'error'
    });
    if (!response.ok) return null;
    const payload = await response.json();
    if (!payload.thumbnail_url) return null;
    const image = await getDirectImageInfo(String(payload.thumbnail_url));
    if (!image) return null;
    return {
        ...image,
        title: String(payload.title || 'Imagen de una publicación de X').slice(0, 180),
        uploader: String(payload.author_name || 'X').slice(0, 120),
        platform: 'x',
        mediaType: 'image',
        formats: [],
        infoOnly: false,
        notice: 'Esta publicación no expone un video descargable. Se encontró una imagen de vista previa.'
    };
}

async function getInfo(url, platform, forceRefresh = false, signal = undefined, diagnosticId = undefined) {
    const cached = infoCache.get(url);
    if (!forceRefresh && cached && Date.now() - cached.time < INFO_CACHE_TTL) return cached.data;

    // La API oficial de YouTube no se consulta antes de extraer: su respuesta
    // podía retrasar hasta 8 s el inicio de los proveedores de formatos.
    // Se conserva como último respaldo si los extractores no logran resolver el vídeo.
    let youtubeApiInfo = null;

    // Cada plataforma define su extractor principal y sus respaldos permitidos.
    // Los proveedores externos no pueden adelantarse al extractor especializado.
    const providerPolicy = getPlatformProviderPolicy(platform);
    console.info('[platform extraction policy]', JSON.stringify({
        diagnosticId,
        platform,
        primary: providerPolicy.primary,
        fallbacks: providerPolicy.fallbacks,
        metadataProvider: providerPolicy.metadataProvider
    }));

    // Cobalt es el último respaldo opcional, después de probar extracción y formatos.
    // Solo se activa con una instancia propia o autorizada en COBALT_API_URL.
    const tryCobaltFallback = async () => {
        if (isAdultVideoPlatform(platform) || !canUseFallback(platform, 'cobalt') || !process.env.COBALT_API_URL) return null;
        try {
            const external = await getCobaltDirectInfo(url, platform, signal);
            if (!external) return null;
            const now = Date.now();
            for (const [key, entry] of infoCache) {
                if (now - entry.time >= INFO_CACHE_TTL) infoCache.delete(key);
            }
            infoCache.set(url, { time: now, data: external.data, providerFormats: external.providerFormats, providerName: 'cobalt' });
            console.log('[extract provider success]', JSON.stringify({
                diagnosticId, provider: 'cobalt', platform, formats: external.data.formats.length
            }));
            return external.data;
        } catch (error) {
            console.warn('[cobalt extract fallback]', JSON.stringify({
                diagnosticId, platform, name: error?.name, code: error?.code, message: String(error?.message || error).slice(0, 500)
            }));
            return null;
        }
    };

    let genDownloadAttempted = false;
    const tryGenDownloadProvider = async (reason, providerSignal = signal, options = {}) => {
        if (genDownloadAttempted || (providerPolicy.primary !== 'gendownload' && !canUseFallback(platform, 'gendownload'))) return null;
        genDownloadAttempted = true;
        const startedAt = Date.now();
        try {
            const external = await getGenDownloadInfo(url, platform, providerSignal, { timeoutMs: options.timeoutMs, diagnosticId });
            if (!external) return null;
            const providerData = external.data;
            const data = youtubeApiInfo ? {
                ...providerData,
                title: youtubeApiInfo.title || providerData.title,
                thumbnail: youtubeApiInfo.thumbnail || providerData.thumbnail,
                duration: youtubeApiInfo.duration || providerData.duration,
                views: youtubeApiInfo.views || providerData.views,
                likes: youtubeApiInfo.likes || providerData.likes,
                uploader: youtubeApiInfo.uploader || providerData.uploader,
                creatorUrl: youtubeApiInfo.creatorUrl || providerData.creatorUrl || '',
                creatorId: youtubeApiInfo.creatorId || providerData.creatorId || '',
                infoOnly: false,
                notice: undefined
            } : providerData;
            const cacheEntry = {
                time: Date.now(),
                data,
                providerFormats: external.providerFormats,
                providerAudioFormats: external.providerAudioFormats || [],
                providerRawMetadata: external.rawProviderMetadata || null,
                providerName: 'gendownload'
            };
            if (!options.deferCache) cacheInfoEntry(url, cacheEntry);
            console.info('[provider attempt success]', JSON.stringify({
                diagnosticId,
                provider: 'gendownload',
                role: providerPolicy.primary === 'gendownload' ? 'primary' : 'fallback',
                platform,
                elapsedMs: Date.now() - startedAt,
                formats: data.formats.length,
                reason: String(reason || 'primary extractor unavailable').slice(0, 180)
            }));
            return options.deferCache ? { data, cacheEntry } : data;
        } catch (providerError) {
            console.warn('[provider attempt failed]', JSON.stringify({
                diagnosticId,
                provider: 'gendownload',
                role: providerPolicy.primary === 'gendownload' ? 'primary' : 'fallback',
                platform,
                elapsedMs: Date.now() - startedAt,
                name: providerError?.name,
                code: providerError?.code,
                message: String(providerError?.message || providerError).slice(0, 400)
            }));
            return null;
        }
    };

    let output;
    const configuredYoutubePrimaryTimeout = Number.parseInt(process.env.GENDOWNLOAD_YOUTUBE_TIMEOUT_MS || '60000', 10);
    const youtubePrimaryTimeoutMs = Number.isFinite(configuredYoutubePrimaryTimeout)
        ? Math.max(15000, Math.min(60000, configuredYoutubePrimaryTimeout))
        : 60000;
    // YouTube: GenDownload es el proveedor principal y se ejecuta primero, sin carrera.
    // yt-dlp queda como respaldo secuencial únicamente si GenDownload no entrega formatos válidos.
    let youtubeExtractorDeadline = null;
    const YOUTUBE_EXTRACTION_BUDGET_MS = 120000;
    const YOUTUBE_YTDLP_FALLBACK_RESERVE_MS = 60000;
    const remainingExtractorTimeout = fallbackMs => youtubeExtractorDeadline
        ? Math.max(1, youtubeExtractorDeadline - Date.now())
        : fallbackMs;
    const extractArgs = [
        '--no-warnings', '--no-playlist', '--no-write-comments', '--dump-single-json', '--skip-download',
        ...(platform === 'youtube' ? ['--verbose'] : []),
        '--js-runtimes', 'deno',
        '--extractor-retries', '2',
        '--socket-timeout', platform === 'youtube' ? '8' : '15',
        ...cookieFileArgs(platform),
        ...(platform === 'tiktok' ? ['--user-agent', TIKTOK_USER_AGENT] : []),
        '--',
        url
    ];
    try {
        if (platform === 'youtube' && providerPolicy.primary === 'gendownload') {
            youtubeExtractorDeadline = Date.now() + YOUTUBE_EXTRACTION_BUDGET_MS;
            const primaryStartedAt = Date.now();
            const primaryTimeoutMs = Math.max(1000, Math.min(
                youtubePrimaryTimeoutMs,
                remainingExtractorTimeout(YOUTUBE_EXTRACTION_BUDGET_MS) - YOUTUBE_YTDLP_FALLBACK_RESERVE_MS
            ));
            console.info('[youtube provider budget]', JSON.stringify({
                diagnosticId,
                totalBudgetMs: YOUTUBE_EXTRACTION_BUDGET_MS,
                primaryProvider: 'gendownload',
                primaryTimeoutMs,
                reservedFallbackMs: YOUTUBE_YTDLP_FALLBACK_RESERVE_MS,
                fallbackProvider: 'yt-dlp',
                mode: 'primary-sequential-no-race'
            }));
            const primaryProviderData = await tryGenDownloadProvider('proveedor principal de YouTube', signal, {
                deferCache: true,
                timeoutMs: primaryTimeoutMs
            });
            if (primaryProviderData?.data && Array.isArray(primaryProviderData.data.formats) && primaryProviderData.data.formats.length > 0) {
                cacheInfoEntry(url, primaryProviderData.cacheEntry);
                setYoutubeExtractionStatus(diagnosticId, {
                    status: 'completed',
                    winner: 'gendownload',
                    providers: undefined,
                    tickAt: Date.now(),
                    elapsedMs: Date.now() - primaryStartedAt
                });
                console.info('[youtube provider selection]', JSON.stringify({
                    diagnosticId,
                    provider: 'gendownload',
                    mode: 'primary-sequential-no-race',
                    elapsedMs: Date.now() - primaryStartedAt,
                    formats: primaryProviderData.data.formats.length
                }));
                return primaryProviderData.data;
            }
            console.warn('[youtube primary provider unavailable]', JSON.stringify({
                diagnosticId,
                provider: 'gendownload',
                mode: 'sequential-fallback-eligible',
                elapsedMs: Date.now() - primaryStartedAt
            }));
            setYoutubeExtractionStatus(diagnosticId, {
                status: 'processing',
                providers: { gendownload: { state: 'failed', phase: 'finished' } },
                tickAt: Date.now(),
                elapsedMs: Date.now() - primaryStartedAt
            });
        } else if (providerPolicy.primary === 'gendownload') {
            const primaryProviderData = await tryGenDownloadProvider('proveedor principal');
            if (primaryProviderData) return primaryProviderData;
        }
        if (signal?.aborted) throw signal.reason || new Error('La extracción fue cancelada.');
        if (!output) {
            const initialExtractorTimeout = remainingExtractorTimeout(45000);
            console.info('[extractor attempt]', JSON.stringify({ diagnosticId, platform, extractor: 'yt-dlp', timeoutMs: initialExtractorTimeout }));
            const extractorStartedAt = Date.now();
            const result = await runYtDlp(extractArgs, {
                timeoutMs: initialExtractorTimeout, signal,
                ...(platform === 'youtube' ? { killGraceMs: 250 } : {})
            });
            output = JSON.parse(result.stdout);
            console.info('[provider response]', JSON.stringify({
                diagnosticId, provider: 'yt-dlp', platform,
                elapsedMs: Date.now() - extractorStartedAt,
                formats: Array.isArray(output.formats) ? output.formats.length : 0
            }));
        }
    } catch (firstExtractError) {
        if (signal?.aborted) throw firstExtractError;
        const firstDetail = String(firstExtractError?.stderr || firstExtractError?.message || '');
        console.warn('[extractor failed]', JSON.stringify({ diagnosticId, platform, name: firstExtractError?.name, code: firstExtractError?.code, message: String(firstExtractError?.message || firstExtractError).slice(0, 500), detail: firstDetail.slice(0, 1200) }));

        // Instagram can explicitly mark a post as unavailable to certain audiences.
        // This is an access restriction, not a transient extractor failure: do not
        // send the URL to third-party fallbacks or spend their full timeout budget.
        const audienceRestricted =
            (platform === 'instagram' && /this content isn't available to everyone|can't be seen by certain audiences|not available to everyone/i.test(firstDetail)) ||
            (platform === 'tiktok' && /this (?:post|video) may not be comfortable for some audiences|not be comfortable for some audiences/i.test(firstDetail));
        if (audienceRestricted) {
            firstExtractError.code = 'AUDIENCE_RESTRICTED';
            console.warn('[provider fallback skipped]', JSON.stringify({
                diagnosticId, provider: 'external', platform,
                reason: 'audience_restriction',
                message: 'The source platform explicitly restricted this content.'
            }));
            throw firstExtractError;
        }

        // Un timeout global no debe activar reintentos ni proveedores de respaldo:
        // la carrera ya consumió su presupuesto completo de 120 segundos.
        if (platform === 'youtube' && firstExtractError.code === 'PROVIDER_RACE_TIMEOUT') {
            firstExtractError.message = 'No se encontraron enlaces de descarga dentro de los 120 segundos.';
            firstExtractError.statusCode = 504;
            throw firstExtractError;
        }

        const youtubeBotChallenge = platform === 'youtube' &&
            /sign in to confirm|not a bot|login required|confirm you.re not a bot/i.test(firstDetail);

        // Si yt-dlp detecta un desafío anti-bot, probar primero el proveedor
        // alternativo independiente. Así no dependemos de que otro cliente de
        // player de yt-dlp consiga superar el mismo bloqueo.
        if (youtubeBotChallenge && !output) {
            const challengeFallback = await tryGenDownloadProvider('YouTube bloqueó yt-dlp con un desafío anti-bot');
            if (challengeFallback) return challengeFallback;
        }

        // Segundo intento de YouTube con clientes alternativos de player.
        // Se conserva como respaldo si GenDownload no ofrece formatos utilizables.
        if (youtubeBotChallenge && !output) {
            try {
                const alternateArgs = [
                    '--extractor-args', 'youtube:player_client=ios,web_safari',
                    ...extractArgs
                ];
                const alternate = await runYtDlp(alternateArgs, { timeoutMs: remainingExtractorTimeout(35000), signal, killGraceMs: 250 });
                output = JSON.parse(alternate.stdout);
                console.info('[youtube alternate player success]', JSON.stringify({
                    diagnosticId,
                    playerClients: 'ios,web_safari',
                    formats: Array.isArray(output.formats) ? output.formats.length : 0
                }));
            } catch (alternateError) {
                console.warn('[youtube alternate player failed]', JSON.stringify({
                    diagnosticId,
                    playerClients: 'ios,web_safari',
                    name: alternateError?.name,
                    code: alternateError?.code,
                    message: String(alternateError?.stderr || alternateError?.message || alternateError).slice(0, 500)
                }));
            }
        }

        // X posts may contain an image but no downloadable video. Try the public
        // post preview once and route the image through the existing safe image downloader.
        if (platform === 'x' && /no video could be found in this tweet|tweet.*does not contain.*video|no video.*tweet/i.test(firstDetail)) {
            try {
                const imageInfo = await getXPostImageInfo(url, signal);
                if (imageInfo) {
                    infoCache.set(url, { time: Date.now(), data: imageInfo });
                    console.info('[x image fallback success]', JSON.stringify({ diagnosticId, hasThumbnail: Boolean(imageInfo.thumbnail) }));
                    return imageInfo;
                }
            } catch (imageError) {
                console.info('[x image fallback unavailable]', JSON.stringify({ diagnosticId, message: String(imageError?.message || imageError).slice(0, 250) }));
            }
        }

        const providerFallback = !output
            ? await tryGenDownloadProvider(firstExtractError?.message || 'yt-dlp failed')
            : null;
        if (providerFallback) return providerFallback;

        // Si GenDownload y yt-dlp fallan (por bloqueo o timeout), conservar al menos
        // los metadatos oficiales. Esto es especialmente importante para Shorts, donde
        // el extractor puede agotar el tiempo aunque la API conozca el vídeo.
        if (platform === 'youtube' && !output && process.env.YOUTUBE_API_KEY) {
            try {
                const apiInfo = youtubeApiInfo || await getYouTubeApiInfo(url);
                if (apiInfo) {
                    const extractionStatus = youtubeBotChallenge
                        ? 'bot_challenge'
                        : (firstExtractError.code === 'ETIMEDOUT' ? 'timeout' : 'extract_error');
                    const fallbackInfo = {
                        ...apiInfo,
                        extractionStatus,
                        notice: youtubeBotChallenge
                            ? 'YouTube sí entregó los metadatos, pero bloqueó la extracción de calidades con una verificación anti-bot. Esto no significa que el video sea privado.'
                            : 'YouTube sí entregó los metadatos, pero el extractor no consiguió calidades descargables en este intento.'
                    };
                    const cobaltData = await tryCobaltFallback();
                    if (cobaltData) {
                        const combined = {
                            ...cobaltData,
                            title: apiInfo.title || cobaltData.title,
                            thumbnail: apiInfo.thumbnail || cobaltData.thumbnail,
                            duration: apiInfo.duration || cobaltData.duration,
                            views: apiInfo.views || cobaltData.views,
                            likes: apiInfo.likes || cobaltData.likes,
                            uploader: apiInfo.uploader || cobaltData.uploader
                        };
                        const cachedProvider = infoCache.get(url);
                        infoCache.set(url, { time: Date.now(), data: combined, providerFormats: cachedProvider?.providerFormats, providerName: 'cobalt' });
                        return combined;
                    }
                    infoCache.set(url, { time: Date.now(), data: fallbackInfo });
                    console.warn('[youtube api metadata fallback]', JSON.stringify({
                        diagnosticId, reason: extractionStatus,
                        videoId: getYouTubeVideoId(url),
                        hasThumbnail: Boolean(apiInfo.thumbnail)
                    }));
                    return fallbackInfo;
                }
            } catch (apiError) {
                console.warn('[youtube api fallback failed]', JSON.stringify({ diagnosticId, message: String(apiError?.message || apiError).slice(0, 500) }));
            }
        }

        // Los desafíos de YouTube no suelen resolverse repitiendo la petición.
        if (youtubeBotChallenge && !output) {
            const cobaltData = await tryCobaltFallback();
            if (cobaltData) return cobaltData;
            throw firstExtractError;
        }

        // TikTok mantiene un único reintento; YouTube usa uno corto y no borra
        // la caché global compartida con otras descargas.
        if (!output && ['youtube', 'tiktok'].includes(platform) && firstExtractError.code !== 'ETIMEDOUT' && firstExtractError.code !== 'ABORT_ERR') {
            try {
                if (platform !== 'youtube') {
                    await runYtDlp(['--rm-cache-dir'], { timeoutMs: 15000 });
                }
                const retry = await runYtDlp(extractArgs, { timeoutMs: remainingExtractorTimeout(45000), signal, ...(platform === 'youtube' ? { killGraceMs: 250 } : {}) });
                output = JSON.parse(retry.stdout);
            } catch (retryError) {
                // TikTok puede devolver el HTML público aunque falle su extractor yt-dlp.
                // Este respaldo mantiene los enlaces multimedia en el backend.
                if (platform === 'tiktok') {
                    try {
                        const directInfo = await getTikTokWebInfo(url, signal);
                        infoCache.set(url, { time: Date.now(), data: directInfo });
                        return directInfo;
                    } catch (fallbackError) {
                        console.warn('[tiktok web fallback failed]', String(fallbackError?.message || fallbackError).slice(0, 400));
                    }
                }
                // La API oficial aporta metadatos, pero no sustituye formatos descargables.
                if (platform === 'youtube' && process.env.YOUTUBE_API_KEY) {
                    try {
                        const apiInfo = youtubeApiInfo || await getYouTubeApiInfo(url);
                        if (apiInfo) {
                            infoCache.set(url, { time: Date.now(), data: apiInfo });
                            return apiInfo;
                        }
                    } catch (apiError) {
                        console.warn('[youtube api fallback failed]', JSON.stringify({ diagnosticId, message: String(apiError?.message || apiError).slice(0, 500) }));
                    }
                }
                const retryProviderFallback = await tryGenDownloadProvider(retryError?.message || 'retry failed');
                if (retryProviderFallback) return retryProviderFallback;
                const cobaltData = await tryCobaltFallback();
                if (cobaltData) return cobaltData;
                throw retryError || firstExtractError;
            }
        } else if (!output) {
            const providerFallback = await tryGenDownloadProvider(firstExtractError?.message || 'extractor failed');
            if (providerFallback) return providerFallback;
            const cobaltData = await tryCobaltFallback();
            if (cobaltData) return cobaltData;
            throw firstExtractError;
        }
    }

    if (output) {
        const snapshot = buildYtDlpProviderSnapshot(output);
        console.info('[yt-dlp provider snapshot]', JSON.stringify({ diagnosticId, platform, ...snapshot }));
    }

    // Solo exponemos metadatos públicos y estrictamente necesarios.
    // Nunca devolvemos cookies, headers, URLs internas, formatos completos,
    // rutas locales, datos de autenticación ni el objeto crudo de yt-dlp.
    if (isAdultVideoPlatform(platform)) {
        const availability = String(output.availability || '').trim().toLowerCase();
        if (availability && availability !== 'public') {
            const error = new Error('Solo se permiten vídeos públicos; la plataforma marca este contenido como no público o restringido.');            error.code = 'NON_PUBLIC_CONTENT';
            throw error;
        }
        console.info('[adult public video check]', JSON.stringify({            diagnosticId, platform, availability: availability || 'not-reported',
            cookiesUsed: false,
            formats: Array.isArray(output.formats) ? output.formats.length : 0
        }));
    }    const formats = normalizeFormats(output, platform);
    const audioFormats = normalizeAudioFormats(output);
    console.info('[provider normalized]', JSON.stringify({
        diagnosticId, provider: 'yt-dlp', platform, formats: formats.length
    }));
    if (!formats.length) {
        if (isAdultVideoPlatform(platform)) {
            console.warn('[adult format normalization empty]', JSON.stringify({
                diagnosticId, platform,
                rawFormatCount: Array.isArray(output.formats) ? output.formats.length : 0,
                formats: (Array.isArray(output.formats) ? output.formats : []).slice(0, 12).map(f => ({
                    id: f?.format_id == null ? null : String(f.format_id).slice(0, 40),
                    height: Number(f?.height || 0) || null,
                    width: Number(f?.width || 0) || null,
                    resolution: String(f?.resolution || '').slice(0, 40),
                    formatNote: String(f?.format_note || '').slice(0, 60),
                    ext: String(f?.ext || '').slice(0, 12),
                    vcodec: String(f?.vcodec || '').slice(0, 40),
                    acodec: String(f?.acodec || '').slice(0, 40),
                    protocol: String(f?.protocol || '').slice(0, 24)
                }))
            }));
        }
        if (platform === 'tiktok') {
            try {
                const directInfo = await getTikTokWebInfo(url, signal);
                infoCache.set(url, { time: Date.now(), data: directInfo });
                return directInfo;
            } catch (fallbackError) {
                console.warn('[tiktok web fallback failed]', String(fallbackError?.message || fallbackError).slice(0, 400));
            }
        }
        const providerFallback = await tryGenDownloadProvider('yt-dlp returned no normalized video formats');
        if (providerFallback) return providerFallback;
        const cobaltData = await tryCobaltFallback();
        if (cobaltData) return cobaltData;
        throw new Error('No se encontraron calidades de vídeo disponibles.');
    }

    const data = {
        title: typeof output.title === 'string' ? output.title : 'Video sin título',
        thumbnail: typeof output.thumbnail === 'string' ? output.thumbnail : '',
        duration: normalizeDurationSeconds(output.duration, output.duration_string, output.release_duration, output.durationString),
        views: Number.isFinite(Number(output.view_count)) ? Number(output.view_count) : 0,
        likes: Number.isFinite(Number(output.like_count)) ? Number(output.like_count) : 0,
        uploader: typeof output.uploader === 'string' ? output.uploader : 'Desconocido',
        creatorId: String(output.channel_id || output.uploader_id || ''),
        creatorUrl: String(output.channel_url || output.uploader_url || output.playlist_webpage_url || ''),
        platform,
        audioFormats,
        formats: formats.map(f => ({
            quality: f.quality,
            height: f.height,
            width: f.width,
            fps: f.fps,
            ext: f.ext,
            filesize: f.filesize,
            hasAudio: f.hasAudio,
            canCombineAudio: f.canCombineAudio,
            bitrateKbps: f.bitrateKbps,
            ...(platform === 'instagram' || platform === 'facebook' ? {
                videoBitrateKbps: f.videoBitrateKbps,
                totalBitrateKbps: f.totalBitrateKbps,
                audioBitrateKbps: f.audioBitrateKbps,
                dynamicRange: f.dynamicRange,
                formatQuality: f.formatQuality
            } : {}),
            vcodec: f.vcodec,
            acodec: f.acodec,
            formatId: f.formatId,
            ...(platform === 'tiktok' ? { providerIndex: f.providerIndex } : {})
        }))
    };

    // Si la API respondió pero yt-dlp aportó las calidades, combinamos ambas fuentes.
    if (youtubeApiInfo) {
        data.title = youtubeApiInfo.title || data.title;
        data.thumbnail = youtubeApiInfo.thumbnail || data.thumbnail;
        data.duration = youtubeApiInfo.duration || data.duration;
        data.views = youtubeApiInfo.views || data.views;
        data.likes = youtubeApiInfo.likes || data.likes;
        data.uploader = youtubeApiInfo.uploader || data.uploader;
    }

    const now = Date.now();
    for (const [key, entry] of infoCache) {
        if (now - entry.time >= INFO_CACHE_TTL) infoCache.delete(key);
    }
    infoCache.set(url, {
        time: now,
        data,
    });
    return data;
}

app.get('/api/download-status/:jobId', (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!/^[a-f0-9]{16,32}$/i.test(jobId)) return res.status(400).json({ error: 'ID de descarga no válido.' });
    const job = downloadJobs.get(jobId);
    if (!job || Date.now() - job.updatedAt > 30 * 60 * 1000) {
        downloadJobs.delete(jobId);
        return res.status(404).json({ error: 'No se encontró el estado de esta descarga.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        status: job.status,
        kind: job.kind || 'video',
        phase: job.phase,
        percent: Number(job.percent || 0),
        message: job.message || '',
        bytesSent: Number(job.bytesSent || 0),
        totalBytes: Number(job.totalBytes || 0)
    });
});

app.get('/api/health', (req, res) => {
    // Expose only the deployed source revision so external checks can wait for
    // the exact Render deploy; do not disclose runtime or tool versions.
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, commit: process.env.RENDER_GIT_COMMIT || null });
});

app.post('/api/info', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'La URL es requerida.' });

    let parsedUrl;
    try { parsedUrl = new URL(url); } catch {
        return res.status(400).json({ error: 'El enlace no es válido. Comprueba que hayas copiado la URL completa.' });
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
        return res.status(400).json({ error: 'El enlace no es válido. Usa una URL web HTTP o HTTPS sin credenciales.' });
    }
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const platform = detectPlatform(url);
    const diagnosticId = crypto.randomBytes(6).toString('hex');
    let host = 'invalid';
    try { host = new URL(url).hostname.toLowerCase(); } catch {}
    console.info('[analysis start]', JSON.stringify({ diagnosticId, platform, host }));

    // YouTube: devolver primero los metadatos oficiales para mostrar la ficha
    // sin esperar a las calidades. La petición posterior de formatos ya no vuelve
    // a esperar esta API: getInfo arranca directamente la carrera de extractores.
    if (platform === 'youtube' && process.env.YOUTUBE_API_KEY) {
        try {
            const apiInfo = await getYouTubeApiInfo(url);
            if (apiInfo) {
                console.info('[analysis metadata returned]', JSON.stringify({
                    diagnosticId, platform, source: 'youtube_data_api',
                    hasThumbnail: Boolean(apiInfo.thumbnail), duration: apiInfo.duration
                }));
                return res.json({
                    ...apiInfo,
                    diagnosticId,
                    notice: 'Información cargada desde YouTube. Buscando calidades de descarga…'
                });
            }
        } catch (apiError) {
            console.warn('[analysis metadata failed]', JSON.stringify({
                diagnosticId, platform, source: 'youtube_data_api',
                name: apiError?.name, code: apiError?.code,
                message: String(apiError?.message || apiError).slice(0, 500)
            }));
        }
    }

    try {
        if (platform === 'generic') {
            const imagePath = /\.(?:jpe?g|png|webp|gif|avif|bmp|tiff?|ico)$/i.test(parsedUrl.pathname);
            try {
                const imageInfo = await getDirectImageInfo(url);
                if (imageInfo) {
                    console.info('[direct image detected]', JSON.stringify({ diagnosticId, host, type: 'image' }));
                    return res.json({ ...imageInfo, diagnosticId });
                }
                if (imagePath) {
                    return res.status(404).json({
                        error: 'No se encontró la imagen: el enlace no devolvió un archivo de imagen disponible.',
                        platform: 'image', diagnosticId, failureCode: 'IMAGE_NOT_FOUND', availability: 'unavailable'
                    });
                }
            } catch (imageError) {
                console.warn('[direct image probe skipped]', JSON.stringify({ diagnosticId, message: String(imageError?.message || imageError).slice(0, 250) }));
                if (imagePath) {
                    return res.status(502).json({
                        error: 'No se pudo comprobar la imagen. El servidor de origen no respondió correctamente; vuelve a intentarlo.',
                        platform: 'image', diagnosticId, failureCode: 'IMAGE_CHECK_FAILED', availability: 'unknown'
                    });
                }
            }
        }
        const data = await getInfo(url, platform, false, undefined, diagnosticId);
        const infoCacheEntry = infoCacheEntryByData.get(data) || (infoCache.get(url)?.data === data ? infoCache.get(url) : null);
        if (infoCacheEntry) infoCacheEntry.diagnosticId = diagnosticId;
        const analysisJob = platform === 'youtube'
            ? startGenDownloadAnalysis(url, diagnosticId, infoCacheEntry)
            : null;

        if (platform === 'youtube') {
            console.info('[youtube format variants]', JSON.stringify({
                diagnosticId,
                formats: (data.formats || []).slice(0, 24).map(format => ({
                    id: format.formatId,
                    width: format.width || null,
                    height: format.height || null,
                    bitrateKbps: format.bitrateKbps || null,
                    videoBitrateKbps: format.videoBitrateKbps || null,
                    totalBitrateKbps: format.totalBitrateKbps || null,
                    fps: format.fps || null,
                    filesize: format.filesize || null,
                    videoCodec: format.vcodec || null,
                    audioCodec: format.acodec || null,
                    hasAudio: format.hasAudio === true ? true : (format.hasAudio === false ? false : null),
                    ext: format.ext
                }))
            }));
        }
        console.info('[analysis success]', JSON.stringify({
            diagnosticId, platform, formats: Array.isArray(data.formats) ? data.formats.length : 0
        }));
        const publicData = Array.isArray(data.formats)
            ? { ...data, extractionProvider: undefined, formats: data.formats.map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, analysisJob?.cacheEntry, data.platform === 'tiktok', diagnosticId)), audioFormats: deduplicateAudioFormats(data.audioFormats).map(format => toPublicAudioFormat(format, url)) }
            : data;
        res.json({
            ...publicData, diagnosticId,
            ...(analysisJob ? { analysisId: diagnosticId, metadataVerificationPending: true } : {})
        });
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        console.error('[analysis failed]', JSON.stringify({
            diagnosticId, platform, host, name: error?.name, code: error?.code,
            message: String(error?.message || error).slice(0, 500),
            detail: detail.slice(0, 1600)
        }));
        res.status(502).json({
            ...buildPublicError(platform, detail),
            platform, diagnosticId
        });
    }
});


function youtubeApiUrl(resource, params) {
    const endpoint = new URL('https://www.googleapis.com/youtube/v3/' + resource);
    Object.entries(params || {}).forEach(([key, value]) => {
        if (value !== undefined && value !== null && String(value) !== '') endpoint.searchParams.set(key, String(value));
    });
    endpoint.searchParams.set('key', process.env.YOUTUBE_API_KEY);
    return endpoint;
}

async function fetchYoutubeApi(resource, params) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
        const response = await fetch(youtubeApiUrl(resource, params), {
            headers: { accept: 'application/json' },
            signal: controller.signal
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            const message = payload?.error?.message || ('YouTube Data API respondió HTTP ' + response.status + '.');
            const error = new Error(String(message).slice(0, 400));
            error.statusCode = response.status === 403 ? 429 : 502;
            throw error;
        }
        return payload;
    } finally {
        clearTimeout(timer);
    }
}

function getYouTubeChannelIdFromUrl(value) {
    try {
        const parsed = new URL(value);
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (host !== 'youtube.com' && !host.endsWith('.youtube.com')) return '';
        const parts = parsed.pathname.split('/').filter(Boolean);
        if (parts[0] === 'channel' && /^UC[\w-]{20,}$/.test(parts[1] || '')) return parts[1];
    } catch {}
    return '';
}

async function resolveYouTubeChannelId(url) {
    const direct = getYouTubeChannelIdFromUrl(url);
    if (direct) return direct;

    const videoId = getYouTubeVideoId(url);
    if (videoId) {
        const video = await fetchYoutubeApi('videos', { part: 'snippet', id: videoId });
        const channelId = String(video.items?.[0]?.snippet?.channelId || '');
        if (channelId) return channelId;
    }

    try {
        const parsed = new URL(url);
        const parts = parsed.pathname.split('/').filter(Boolean);
        if (parts[0] === '@' || String(parts[0] || '').startsWith('@')) {
            const handle = String(parts[0]).replace(/^@/, '');
            if (handle) {
                const payload = await fetchYoutubeApi('channels', { part: 'id,snippet,statistics,contentDetails', forHandle: handle });
                if (payload.items?.[0]?.id) return String(payload.items[0].id);
            }
        }
        if (parts[0] === 'user' && parts[1]) {
            const payload = await fetchYoutubeApi('channels', { part: 'id,snippet,statistics,contentDetails', forUsername: parts[1] });
            if (payload.items?.[0]?.id) return String(payload.items[0].id);
        }
    } catch (error) {
        if (error?.statusCode) throw error;
    }
    return '';
}

function normalizeCreatorEntry(entry, platform) {
    const id = String(entry?.id || entry?.url || '');
    let url = String(entry?.webpage_url || entry?.original_url || (/^https?:\/\//i.test(String(entry?.url || '')) ? entry.url : ''));
    if (!/^https?:\/\//i.test(url) && platform === 'youtube' && /^[\w-]{6,}$/.test(id)) {
        url = 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
    }
    if (!/^https?:\/\//i.test(url)) return null;
    const thumbs = Array.isArray(entry?.thumbnails) ? entry.thumbnails : [];
    const lastThumb = thumbs.length ? thumbs[thumbs.length - 1] : null;
    return {
        id: id.slice(0, 180),
        url,
        title: String(entry?.title || entry?.description || 'Publicación sin título').slice(0, 300),
        thumbnail: String(entry?.thumbnail || lastThumb?.url || ''),
        duration: normalizeDurationSeconds(entry?.duration),
        views: Number(entry?.view_count || 0) || 0,
        publishedAt: entry?.release_timestamp ? new Date(Number(entry.release_timestamp) * 1000).toISOString() :
            (/^\d{8}$/.test(String(entry?.upload_date || '')) ? String(entry.upload_date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : ''),
        platform
    };
}

async function getYouTubeCreatorPage(url, sort, cursor, limit) {
    if (!process.env.YOUTUBE_API_KEY) return null;
    if (sort === 'oldest') {
        const error = new Error('YouTube no ofrece un orden global de más antiguos en su API pública sin recorrer todo el historial. Para no fingir resultados ni descargar miles de entradas, este orden no está disponible en esta fuente por ahora.');
        error.statusCode = 422;
        throw error;
    }
    const channelId = await resolveYouTubeChannelId(url);
    if (!channelId) return null;
    const channelPayload = await fetchYoutubeApi('channels', { part: 'snippet,statistics,contentDetails', id: channelId });
    const channel = channelPayload.items?.[0];
    if (!channel) throw new Error('No se encontró un canal público para este enlace.');
    const uploadsPlaylistId = String(channel.contentDetails?.relatedPlaylists?.uploads || '');
    let pageItems = [];
    let nextPageToken = null;
    if (sort === 'popular') {
        const search = await fetchYoutubeApi('search', {
            part: 'snippet',
            channelId,
            type: 'video',            order: 'viewCount',
            maxResults: limit,
            pageToken: cursor || undefined
        });
        pageItems = (search.items || []).map(item => ({
            id: String(item.id?.videoId || ''),
            snippet: item.snippet || {}
        })).filter(item => item.id);
        nextPageToken = search.nextPageToken || null;
    } else {
        if (!uploadsPlaylistId) throw new Error('YouTube no devolvió la lista de subidas de este canal.');
        const uploads = await fetchYoutubeApi('playlistItems', {
            part: 'snippet,contentDetails',
            playlistId: uploadsPlaylistId,
            maxResults: limit,
            pageToken: cursor || undefined
        });
        pageItems = (uploads.items || []).map(item => ({
            id: String(item.contentDetails?.videoId || item.snippet?.resourceId?.videoId || ''),
            snippet: item.snippet || {}
        })).filter(item => item.id);
        nextPageToken = uploads.nextPageToken || null;
    }
    const ids = pageItems.map(item => item.id).filter(Boolean);    const detailPayload = ids.length
        ? await fetchYoutubeApi('videos', { part: 'contentDetails,statistics,snippet', id: ids.join(',') })
        : { items: [] };
    const detailsById = new Map((detailPayload.items || []).map(item => [String(item.id), item]));
    const entries = pageItems.map(item => {
        const id = item.id;
        const detail = detailsById.get(id) || {};
        const snippet = detail.snippet || item.snippet || {};
        const stats = detail.statistics || {};
        const thumbs = snippet.thumbnails || item.snippet?.thumbnails || {};
        const thumbnail = thumbs.maxres || thumbs.standard || thumbs.high || thumbs.medium || thumbs.default;
        return {
            id,
            url: 'https://www.youtube.com/watch?v=' + encodeURIComponent(id),
            title: String(snippet.title || 'Vídeo sin título'),            thumbnail: thumbnail?.url || '',
            duration: parseIsoDuration(detail.contentDetails?.duration),
            views: Number(stats.viewCount || 0),
            publishedAt: snippet.publishedAt || '',
            platform: 'youtube'
        };
    }).filter(Boolean);
    const snippet = channel.snippet || {};
    const stats = channel.statistics || {};
    const thumbnails = snippet.thumbnails || {};
    const avatar = thumbnails.high || thumbnails.medium || thumbnails.default;
    const channelUrl = 'https://www.youtube.com/channel/' + encodeURIComponent(channelId) + '/videos';
    return {
        creator: {
            id: channelId,
            url: channelUrl,
            title: String(snippet.title || 'Canal de YouTube'),
            description: String(snippet.description || '').slice(0, 5000),
            thumbnail: avatar?.url || '',
            subscribers: stats.hiddenSubscriberCount ? null : Number(stats.subscriberCount || 0),
            videoCount: Number(stats.videoCount || 0),
            platform: 'youtube'
        },
        entries,
        nextCursor: nextPageToken,
        hasMore: Boolean(nextPageToken),
        sort,
        source: 'youtube-data-api',
        supportedSorts: ['recent', 'popular'],
        notice: sort === 'popular' ? 'Ordenado por visualizaciones según los datos públicos disponibles de YouTube.' : ''
    };
}

async function getFlatCreatorPage(url, platform, cursor, limit, options = {}) {
    const parsedCursor = /^\d+$/.test(String(cursor || '')) ? Number(cursor) : 1;
    const start = Number.isSafeInteger(parsedCursor) && parsedCursor > 0 ? parsedCursor : 1;
    const end = start + limit - 1;
    const base = buildBaseArgs(platform);
    const argsFor = (sourceUrl, extractorApi = '') => {
        const args = [
            ...cookieFileArgs(platform),
            '--no-warnings', '--ignore-errors', '--skip-download', '--flat-playlist',
            '--dump-single-json', '--playlist-start', String(start), '--playlist-end', String(end),
            '--socket-timeout', '20', '--retries', '1'
        ];
        if (base.jsRuntimes) args.push('--js-runtimes', base.jsRuntimes);
        if (base.extractorArgs) args.push('--extractor-args', base.extractorArgs);
        if (platform === 'x' && extractorApi) args.push('--extractor-args', 'twitter:api=' + extractorApi);
        if (base.userAgent) args.push('--user-agent', base.userAgent);
        args.push('--', sourceUrl);
        return args;
    };

    // Cada plataforma tiene sus propias variantes públicas. En X probamos las
    // APIs que yt-dlp documenta; TikTok se normaliza a la URL pública del perfil.
    const candidates = [];
    const addCandidate = (sourceUrl, extractorApi = '') => {
        if (!candidates.some(item => item.url === sourceUrl && item.api === extractorApi)) {
            candidates.push({ url: sourceUrl, api: extractorApi });
        }
    };
    const internalChannelId = String(options.channelId || '');
    if (platform === 'tiktok' && /^[A-Za-z0-9._-]{8,256}$/.test(internalChannelId)) {
        // Probar primero el identificador secundario público; si no funciona,
        // conservar las variantes normales del perfil como respaldo.
        addCandidate('tiktokuser:' + internalChannelId);
    }
    addCandidate(url);

    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        const parts = parsed.pathname.split('/').filter(Boolean);
        if (platform === 'x' && (host === 'x.com' || host === 'twitter.com')) {
            const username = parts[0] || '';
            const reserved = new Set(['home', 'explore', 'search', 'settings', 'messages', 'notifications', 'i', 'intent', 'share', 'hashtag']);
            if (username && !reserved.has(username.toLowerCase()) && !/^status$/i.test(username)) {
                const canonical = 'https://twitter.com/' + encodeURIComponent(username);
                const variants = [canonical + '/media', canonical, 'https://x.com/' + encodeURIComponent(username)];
                for (const variant of variants) {
                    for (const api of ['graphql', 'legacy', 'syndication']) addCandidate(variant, api);
                }
            }
        } else if (platform === 'tiktok' && (host === 'tiktok.com' || host.endsWith('.tiktok.com'))) {
            const username = (parts[0] || '').match(/^@([A-Za-z0-9._-]+)$/)?.[1];
            if (username) {
                addCandidate('https://www.tiktok.com/@' + encodeURIComponent(username));
                addCandidate('https://www.tiktok.com/@' + encodeURIComponent(username) + '?lang=en');
            }
        }
    } catch {}

    const creatorYtDlpDeadline = platform === 'youtube' ? Date.now() + 10000 : null;
    let raw = null;
    let lastError = null;
    let usedCandidate = null;
    let attempted = 0;
    for (const candidate of candidates) {
        attempted++;
        try {
            const creatorTimeoutMs = creatorYtDlpDeadline
                ? Math.max(1, creatorYtDlpDeadline - Date.now())
                : 60000;
            const result = await runYtDlp(argsFor(candidate.url, candidate.api), { timeoutMs: creatorTimeoutMs, ...(platform === 'youtube' ? { killGraceMs: 250 } : {}) });
            const parsed = JSON.parse(result.stdout);
            if (!parsed || typeof parsed !== 'object') throw new Error('La fuente devolvió datos vacíos.');
            const parsedEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
            if (parsedEntries.length) {
                raw = parsed;
                usedCandidate = candidate;
                break;
            }
            raw = parsed;
            usedCandidate = candidate;
            lastError = new Error('El extractor no encontró publicaciones en esta variante del perfil.');
        } catch (error) {
            lastError = error;
        }
    }
    if (!raw || !(Array.isArray(raw.entries) && raw.entries.length)) {
        // TikTok a veces responde con una página HTML de bloqueo/verificación
        // donde yt-dlp esperaba JSON. No mostrar al usuario el token interno ni
        // el traceback: conservar el detalle únicamente en los logs del servidor.
        const extractorDetail = String(lastError?.stderr || lastError?.message || lastError || '');
        if (platform === 'tiktok' && /Failed to parse JSON|JSONDecodeError|<!doctype\\s+html|<html[\\s>]/i.test(extractorDetail)) {
            const error = new Error('TikTok devolvió una página de verificación o bloqueo en lugar de los datos del perfil. No parece un problema con tu enlace; puede ser una restricción temporal de TikTok. Inténtalo más tarde.');
            error.statusCode = 502;
            throw error;
        }
        // No convertir una respuesta vacía en una página válida.
        throw lastError || new Error('La plataforma no devolvió publicaciones públicas interpretables.');
    }

    const rawEntries = Array.isArray(raw.entries) ? raw.entries : [];
    const entries = rawEntries.map(entry => normalizeCreatorEntry(entry, platform)).filter(Boolean);
    if (!entries.length) throw new Error('La fuente devolvió elementos, pero ninguno tenía una URL de publicación válida.');
    const count = Number(raw.playlist_count || raw.n_entries || 0);
    const hasMore = rawEntries.length >= limit && (!count || start + rawEntries.length <= count);
    const sourceUrl = String(raw.channel_url || raw.uploader_url || raw.playlist_webpage_url || url);
    console.info('[creator feed source]', JSON.stringify({
        platform, source: 'yt-dlp-flat-playlist', attempted,
        usedCanonicalFallback: Boolean(usedCandidate && usedCandidate.url !== url),
        extractorApi: usedCandidate?.api || undefined,
        rawEntries: rawEntries.length, normalizedEntries: entries.length
    }));
    return {
        creator: {
            id: String(raw.channel_id || raw.uploader_id || ''),
            url: sourceUrl || url,
            title: String(raw.channel || raw.uploader || raw.playlist_title || raw.title || 'Perfil del creador').slice(0, 200),
            description: String(raw.channel_description || raw.description || '').slice(0, 5000),
            thumbnail: String(raw.channel_thumbnail || raw.uploader_thumbnail || ''),
            subscribers: Number(raw.channel_follower_count || raw.follower_count || 0) || null,
            platform
        },
        entries,
        nextCursor: hasMore ? String(start + rawEntries.length) : null,
        hasMore,
        sort: 'recent',
        source: 'yt-dlp-flat-playlist',
        supportedSorts: ['recent'],
        notice: platform === 'tiktok'
            ? 'Publicaciones obtenidas de la fuente pública disponible; algunos perfiles pueden limitar el acceso.'
            : ''
    };
}

async function resolveTikTokVideoUrlForMetadata(sourceUrl) {
    if (!isTikTokVideoUrl(sourceUrl)) throw new Error('El enlace no es un vídeo público de TikTok válido.');
    const input = new URL(sourceUrl);
    const isCanonical = candidate => {
        try {
            const parsed = new URL(candidate);
            const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
            return parsed.protocol === 'https:' &&
                (host === 'tiktok.com' || host.endsWith('.tiktok.com')) &&
                isTikTokVideoUrl(parsed.toString()) &&
                !['vt.tiktok.com', 'vm.tiktok.com'].includes(host);
        } catch {
            return false;
        }
    };
    if (isCanonical(input.toString())) return input.toString();

    // Node fetch no siempre completa los enlaces cortos de TikTok en el entorno
    // del servidor. Usamos yt-dlp únicamente para resolver la URL canónica; la
    // autoría y sec_uid siguen viniendo del extractor tiktok-transcript.
    const base = buildBaseArgs('tiktok');
    const args = [
        '--no-warnings', '--skip-download', '--no-playlist', '--dump-single-json',
        '--socket-timeout', '20', '--retries', '1'
    ];
    if (base.jsRuntimes) args.push('--js-runtimes', base.jsRuntimes);
    if (base.userAgent) args.push('--user-agent', base.userAgent);
    args.push('--', sourceUrl);
    const result = await runYtDlp(args, { timeoutMs: 45000 });
    const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
    if (!output) throw new Error('yt-dlp no devolvió metadatos para resolver el enlace corto.');
    const info = JSON.parse(output);
    const canonicalUrl = [info.webpage_url, info.original_url, info.url]
        .map(value => String(value || '').trim())
        .find(isCanonical);
    if (!canonicalUrl) throw new Error('No se pudo obtener una URL canónica pública de TikTok.');
    return canonicalUrl;
}

app.post('/api/creator/feed', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    const sort = ['recent', 'oldest', 'popular'].includes(String(req.body?.sort || '')) ? String(req.body.sort) : 'recent';
    const limit = Math.max(1, Math.min(24, Math.floor(Number(req.body?.limit) || 24)));
    const cursor = String(req.body?.cursor || '').slice(0, 500);
    const force = Boolean(req.body?.force);
    if (!url) return res.status(400).json({ error: 'La URL del creador o vídeo es requerida.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a una fuente pública.' }); }

    const platform = detectPlatform(url);
    if (platform === 'image') {
        return res.status(422).json({ error: 'No se reconoció una plataforma compatible para explorar un canal desde este enlace.' });
    }
    const cacheKey = [url, platform, sort, cursor, limit].join('|');
    const cached = creatorFeedCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.time < CREATOR_FEED_CACHE_TTL) {
        res.setHeader('Cache-Control', 'private, max-age=15');
        return res.json(cached.data);
    }

    try {
        let data = null;
        if (platform === 'youtube' && process.env.YOUTUBE_API_KEY) {
            try {
                data = await getYouTubeCreatorPage(url, sort, cursor, limit);
                if (data) {
                    console.info('[creator feed source]', JSON.stringify({
                        platform, source: 'youtube-data-api', sort,
                        entries: data.entries.length
                    }));
                }
            } catch (apiError) {
                // La API mejora los metadatos, pero no debe ser un punto único de fallo.
                // Para el orden reciente probamos el feed público de yt-dlp; nunca
                // fingimos popularidad/antigüedad si la API no está disponible.
                if (sort !== 'recent') throw apiError;
                console.warn('[youtube creator api fallback]', JSON.stringify({
                    message: String(apiError?.message || apiError).slice(0, 350)
                }));
                data = null;
            }
        }
        if (!data) {
            if (sort !== 'recent') {
                const error = new Error('Esta plataforma no ofrece un orden público fiable para esta opción mediante el conector disponible. Mostramos solo órdenes que podamos verificar, sin inventar popularidad ni fechas.');
                error.statusCode = 422;
                throw error;
            }
            let creatorUrl = url;
            const parsedCreatorInput = new URL(url);
            const isTikTokVideoInput = platform === 'tiktok' && isTikTokVideoUrl(url);
            const isSinglePost = Boolean(getYouTubeVideoId(url)) ||
                isTikTokVideoInput ||
                /\/(?:videos?|reel|p|shorts|status|photo|posts?)(?:\/|$)/i.test(parsedCreatorInput.pathname) ||
                /\/watch\/?$/i.test(parsedCreatorInput.pathname) || parsedCreatorInput.searchParams.has('v');

            if (isTikTokVideoInput) {
                // El autor se obtiene directamente desde la página pública del vídeo.
                // El feed es una consulta independiente: un bloqueo del feed no debe
                // borrar el perfil que ya se pudo identificar.
                const authorData = await getTikTokCreatorFromVideoUrl(url, { resolveVideoUrl: resolveTikTokVideoUrlForMetadata });
                creatorUrl = authorData.creator.url;
                await assertPublicHttpUrl(creatorUrl);
                let discoveredCreator = authorData.creator || {};
                try {
                    data = await getFlatCreatorPage(creatorUrl, 'tiktok', cursor, limit, {
                        channelId: authorData.internal?.channelId
                    });
                } catch (feedError) {
                    let nativeAuthorData = null;
                    let channelId = String(authorData.internal?.channelId || '');
                    if (!channelId) {
                        try {
                            // oEmbed solo aporta el @handle. El metadata público del
                            // vídeo puede aportar sec_uid para el extractor de perfil.
                            nativeAuthorData = await getTikTokCreatorFromVideoUrl(url, { forceNative: true, resolveVideoUrl: resolveTikTokVideoUrlForMetadata });
                            channelId = String(nativeAuthorData.internal?.channelId || '');
                            if (nativeAuthorData.creator) {
                                discoveredCreator = {
                                    ...discoveredCreator,
                                    ...Object.fromEntries(Object.entries(nativeAuthorData.creator)
                                        .filter(([, value]) => value !== null && value !== ''))
                                };
                            }
                        } catch (metadataError) {
                            console.info('[tiktok creator native feed metadata unavailable]', JSON.stringify({
                                message: String(metadataError?.message || metadataError).slice(0, 180)
                            }));
                        }
                    }
                    if (channelId) {
                        try {
                            data = await getFlatCreatorPage(creatorUrl, 'tiktok', cursor, limit, { channelId });
                            console.info('[tiktok creator feed source]', JSON.stringify({
                                platform: 'tiktok', source: 'tiktokuser-sec-uid',
                                entries: data.entries.length
                            }));
                        } catch (channelFeedError) {
                            console.warn('[tiktok creator sec-uid feed unavailable]', JSON.stringify({
                                message: String(channelFeedError?.message || channelFeedError).slice(0, 220)
                            }));
                        }
                    }
                    if (!data) {
                        console.warn('[tiktok creator feed unavailable]', JSON.stringify({
                            message: String(feedError?.message || feedError).slice(0, 250)
                        }));
                        data = {
                            creator: discoveredCreator,
                            entries: [],
                            nextCursor: null,
                            hasMore: false,
                            sort: 'recent',
                            source: 'tiktok-video-author-metadata',
                            supportedSorts: ['recent'],
                            notice: 'Se identificó el perfil desde el vídeo, pero TikTok no permitió cargar sus publicaciones en este momento.'
                        };
                    }
                }
                const feedCreator = data.creator || {};
                // oEmbed supplies identity but not audience statistics or biography.
                // Do not let its null/empty fields erase richer feed metadata.
                data.creator = {
                    ...feedCreator,
                    ...Object.fromEntries(Object.entries(discoveredCreator).filter(([, value]) => value !== null && value !== ''))
                };
                data.creator.url = discoveredCreator.url || feedCreator.url || creatorUrl;
                if (Array.isArray(data.entries) && data.entries.length) {
                    data.entries = mergeTikTokVideoIntoEntries(data.entries, authorData.video);
                }
            } else {
                if (isSinglePost) {
                    const base = buildBaseArgs(platform);
                    const infoArgs = [
                        ...cookieFileArgs(platform), '--no-warnings', '--skip-download', '--no-playlist', '--dump-single-json'
                    ];
                    if (base.jsRuntimes) infoArgs.push('--js-runtimes', base.jsRuntimes);
                    if (base.extractorArgs) infoArgs.push('--extractor-args', base.extractorArgs);
                    if (base.userAgent) infoArgs.push('--user-agent', base.userAgent);
                    infoArgs.push('--', url);
                    const infoTimeoutMs = platform === 'youtube' ? 10000 : 90000;
                    const infoResult = await runYtDlp(infoArgs, { timeoutMs: infoTimeoutMs, ...(platform === 'youtube' ? { killGraceMs: 250 } : {}) });
                    const info = JSON.parse(infoResult.stdout);
                    creatorUrl = String(info.channel_url || info.uploader_url || info.playlist_webpage_url || '');
                    if (!creatorUrl) throw new Error('La plataforma no reveló una URL pública de perfil para este vídeo.');
                }
                await assertPublicHttpUrl(creatorUrl);
                const creatorPlatform = detectPlatform(creatorUrl);
                data = await getFlatCreatorPage(creatorUrl, creatorPlatform === 'generic' ? platform : creatorPlatform, cursor, limit);
                if (creatorPlatform === 'tiktok' && data) data = await enrichTikTokCreatorPage(data);
                if (data.creator && (!data.creator.url || data.creator.url === creatorUrl)) data.creator.url = creatorUrl;
            }
        }
        if (!data) throw new Error('No se pudo consultar el perfil desde la fuente original.');
        const response = { ...data, diagnosticId: crypto.randomBytes(6).toString('hex'), diagnosticStatus: 'recognized' };
        for (const [key, item] of creatorFeedCache) {
            if (Date.now() - item.time > CREATOR_FEED_CACHE_TTL) creatorFeedCache.delete(key);
        }
        if (creatorFeedCache.size > 500) creatorFeedCache.delete(creatorFeedCache.keys().next().value);
        creatorFeedCache.set(cacheKey, { time: Date.now(), data: response });
        res.setHeader('Cache-Control', 'private, max-age=15');
        res.json(response);
    } catch (error) {
        const statusCode = Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 600 ? Number(error.statusCode) : 502;
        const detail = String(error?.stderr || error?.message || error || '');
        const diagnosticId = crypto.randomBytes(6).toString('hex');
        const publicError = buildPublicError(platform, detail + ' ' + String(error?.code || ''));
        console.warn('[creator feed failed]', JSON.stringify({
            diagnosticId, diagnosticCode: publicError.failureCode, platform, sort, cursor: cursor ? 'continuation' : 'first-page',
            statusCode, message: detail.slice(0, 1000)
        }));
        res.status(statusCode).json({ ...publicError, diagnosticId });
    }
});


app.post('/api/gallery', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'La URL de la galería es requerida.' });
    let parsed;
    try { parsed = new URL(url); } catch { return res.status(400).json({ error: 'El enlace no es válido.' }); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return res.status(400).json({ error: 'Solo se admiten enlaces web HTTP/HTTPS sin credenciales.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const platform = detectPlatform(url);
    if (!['instagram', 'facebook', 'x', 'youtube', 'tiktok'].includes(platform)) {
        return res.status(400).json({ error: 'La exploración de galerías solo está habilitada para plataformas compatibles.' });
    }
    const diagnosticId = crypto.randomBytes(6).toString('hex');
    const args = [
        ...cookieFileArgs(platform),
        '--no-warnings', '--dump-single-json', '--skip-download', '--ignore-errors',
        '--playlist-end', '20', '--socket-timeout', '15', '--retries', '1',
        '--', url
    ];
    const base = buildBaseArgs(platform);
    if (base.jsRuntimes) args.unshift('--js-runtimes', base.jsRuntimes);
    if (base.userAgent) args.unshift('--user-agent', base.userAgent);
    try {
        const { stdout } = await runYtDlp(args, { timeoutMs: 45000 });
        const parsedJson = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
        const rawEntries = Array.isArray(parsedJson.entries) ? parsedJson.entries : [];
        const entries = rawEntries.slice(0, 20).map((entry, index) => {
            const webpageUrl = String(entry.webpage_url || entry.original_url || entry.url || '');
            let safeUrl = '';
            try {
                const candidate = new URL(webpageUrl, url);
                if (['http:', 'https:'].includes(candidate.protocol)) safeUrl = candidate.toString();
            } catch {}
            const nestedSizes = (Array.isArray(entry.formats) ? entry.formats : [])
                .map(format => Number(format?.filesize || format?.filesize_approx || 0))
                .filter(size => Number.isSafeInteger(size) && size > 0);
            const exactSize = Number(entry.filesize || 0);
            const approximateSize = Number(entry.filesize_approx || 0);
            const gallerySize = exactSize > 0 ? exactSize : (approximateSize > 0 ? approximateSize : Math.max(0, ...nestedSizes));
            return {
                index: index + 1,
                title: String(entry.title || entry.description || ('Elemento ' + (index + 1))).slice(0, 180),
                thumbnail: String(entry.thumbnail || (Array.isArray(entry.thumbnails) ? entry.thumbnails.at(-1)?.url : '') || ''),
                url: safeUrl,
                mediaType: entry._type === 'playlist' ? 'collection' : (entry.ext && ['jpg','jpeg','png','webp','gif','avif'].includes(String(entry.ext).toLowerCase()) ? 'image' : 'media'),
                duration: normalizeDurationSeconds(entry.duration),
                filesize: gallerySize,
                filesizeApprox: !(exactSize > 0) && gallerySize > 0
            };
        }).filter(entry => entry.url);
        if (!entries.length) {
            const directUrl = String(parsedJson.webpage_url || parsedJson.original_url || '');
            if (directUrl && directUrl !== url && ['http:', 'https:'].includes(new URL(directUrl).protocol)) {
                entries.push({ index: 1, title: String(parsedJson.title || 'Publicación'), thumbnail: String(parsedJson.thumbnail || ''), url: directUrl, mediaType: 'media', duration: normalizeDurationSeconds(parsedJson.duration), filesize: Number(parsedJson.filesize || parsedJson.filesize_approx || 0), filesizeApprox: !(Number(parsedJson.filesize || 0) > 0) && Number(parsedJson.filesize_approx || 0) > 0 });
            }
        }
        if (!entries.length) return res.status(422).json({ error: 'Esta publicación no ofrece elementos separados para la galería. Puede que se muestre como una sola pieza.', diagnosticId });
        res.json({ diagnosticId, title: String(parsedJson.title || 'Galería'), count: entries.length, entries, limited: entries.length >= 20 });
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        const publicError = buildPublicError(platform, detail);
        console.warn('[gallery extraction failed]', JSON.stringify({ diagnosticId, platform, diagnosticCode: publicError.failureCode, detail: detail.slice(0, 1000) }));
        res.status(502).json({ ...publicError, diagnosticId });
    }
});

app.post('/api/image/download', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'La URL de la imagen es requerida.' });
    const controller = new AbortController();
    const timeout = createTimeoutSignal(controller.signal, 90 * 1000);
    const abort = () => controller.abort();
    res.on('close', () => { if (!res.writableEnded) abort(); });
    let result;
    try {
        result = await fetchPublicImage(url, 'GET', timeout.signal);
        const response = result.response;
        const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!response.ok || !response.body) throw new Error('El servidor de la imagen respondió HTTP ' + response.status + '.');
        if (!IMAGE_MIME_TYPES.has(contentType)) throw new Error('El enlace no entregó un formato de imagen compatible.');
        const declaredLength = Number(response.headers.get('content-length') || 0);
        if (declaredLength > MAX_DIRECT_IMAGE_BYTES) {
            await response.body.cancel().catch(() => {});
            return res.status(413).json({ error: 'La imagen supera el límite de 20 MB.' });
        }
        const filename = safeImageFilename(result.url, contentType);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/["\\\\\r\n]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
        res.setHeader('Cache-Control', 'no-store');
        let total = 0;
        const limiter = new Transform({
            transform(chunk, encoding, callback) {
                total += chunk.length;
                if (total > MAX_DIRECT_IMAGE_BYTES) return callback(new Error('La imagen supera el límite de 20 MB.'));
                callback(null, chunk);
            }
        });
        await pipelineAsync(Readable.fromWeb(response.body), limiter, res);
        console.info('[direct image delivered]', JSON.stringify({ host: new URL(result.url).hostname, contentType, bytes: total }));
    } catch (error) {
        console.warn('[direct image failed]', JSON.stringify({ message: String(error?.message || error).slice(0, 350) }));
        if (!res.headersSent) {
            const timedOut = error.name === 'AbortError' || /tiempo límite|timed out/i.test(String(error?.message || ''));
            res.status(timedOut ? 504 : 502).json({ error: timedOut ? 'La descarga de la imagen tardó demasiado (límite de 90 segundos).' : (error.message || 'No se pudo descargar la imagen.') });
        } else res.destroy(error);
    } finally {
        timeout.cleanup();
    }
});

function getAudioFormatMetadata(format) {
    const firstPositive = keys => {
        for (const key of keys) {
            const value = Number(format?.[key]);
            if (Number.isFinite(value) && value > 0) return value;
        }
        return null;
    };
    const codec = String(format?.acodec || format?.audioCodec || format?.audio_codec || '').trim().slice(0, 40);
    const bitrateKbps = firstPositive(['abr', 'audioBitrateKbps', 'audio_bitrate_kbps', 'audioBitrate', 'audio_bitrate', 'bitrateKbps', 'bitrate_kbps']);
    const sampleRateHz = firstPositive(['asr', 'sampleRateHz', 'sample_rate_hz', 'sampleRate', 'sample_rate']);
    const bitDepth = firstPositive(['bitsPerSample', 'bits_per_sample', 'bitDepth', 'bit_depth', 'sampleBitDepth']);
    const channels = firstPositive(['audioChannels', 'audio_channels', 'channels', 'channel_count']);
    return {
        audioCodec: codec || null,
        bitrateKbps: bitrateKbps ? Math.round(bitrateKbps) : null,
        sampleRateHz: sampleRateHz ? Math.round(sampleRateHz) : null,
        bitDepth: bitDepth ? Math.round(bitDepth) : null,
        channels: channels ? Math.round(channels) : null
    };
}

function audioFormatFingerprint(value) {
    if (Array.isArray(value)) return '[' + value.map(audioFormatFingerprint).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value)
            .filter(key => key !== 'formatId')
            .sort()
            .map(key => JSON.stringify(key) + ':' + audioFormatFingerprint(value[key]))
            .join(',') + '}';
    }
    return JSON.stringify(value);
}

function deduplicateAudioFormats(formats) {
    const seen = new Set(), unique = [];
    for (const format of Array.isArray(formats) ? formats : []) {
        const enriched = { ...format, ...getAudioFormatMetadata(format) };
        const signature = audioFormatFingerprint(enriched);
        if (seen.has(signature)) continue;
        seen.add(signature);
        unique.push(enriched);
    }
    return unique;
}

function toPublicAudioFormat(format, sourceUrl) {
    const result = { ...format };
    const internalId = String(result.formatId || '');
    delete result.formatId;
    const now = Date.now();
    for (const [token, entry] of publicAudioFormatTokens) if (entry.expiresAt <= now) publicAudioFormatTokens.delete(token);
    const token = internalId && sourceUrl ? crypto.randomBytes(18).toString('hex') : '';
    if (token) publicAudioFormatTokens.set(token, {
        sourceUrl, formatId: internalId, fingerprint: audioFormatFingerprint(result), expiresAt: now + AUDIO_SELECTION_TOKEN_TTL_MS
    });
    return { ...result, ...(token ? { formatId: token } : {}) };
}

function toPublicFormat(format, _duration, sourceUrl, tokenMap = null, tokenCacheEntry = null, includeProviderIndex = false, diagnosticId = null) {
    // Solo publicamos tasas presentes en los metadatos de la pista original.
    // No derivamos BPS del tamaño del archivo ni de su duración.
    const videoKbps = Number(format.videoBitrateKbps || 0);
    const totalKbps = Number(format.totalBitrateKbps || 0);
    const sourceKbps = Number(format.bitrateKbps || 0);
    let rateBps = 0;
    let rateScope = null;
    let rateApproximate = true;
    if (Number.isFinite(videoKbps) && videoKbps > 0) {
        rateBps = Math.round(videoKbps * 1000);
        rateScope = 'video';
        rateApproximate = false;
    } else if (Number.isFinite(totalKbps) && totalKbps > 0) {
        rateBps = Math.round(totalKbps * 1000);
        rateScope = 'total';
        rateApproximate = false;
    } else if (Number.isFinite(sourceKbps) && sourceKbps > 0) {
        rateBps = Math.round(sourceKbps * 1000);
        rateScope = 'unknown';
        rateApproximate = true;
    }
    const publicFormat = { ...format };
    const internalFormatId = String(publicFormat.formatId || '');
    for (const key of [
        'formatId', 'bitrateKbps', 'videoBitrateKbps', 'totalBitrateKbps', 'audioBitrateKbps',
        'estimatedBitrateKbps', 'reportedBitrateKbps', 'filesizeExact',
        'sizeVerified', 'provider', 'providerName', 'providerId', 'extractionProvider'
    ]) delete publicFormat[key];
    if (!includeProviderIndex) delete publicFormat.providerIndex;
    const now = Date.now();
    for (const [token, entry] of publicFormatTokens) {
        if (entry.expiresAt <= now) publicFormatTokens.delete(token);
    }
    const internalId = String(internalFormatId || '');
    let publicToken = internalId && sourceUrl ? tokenMap?.get(internalId) : '';
    if (internalId && sourceUrl && !publicToken) {
        publicToken = crypto.randomBytes(18).toString('hex');
        tokenMap?.set(internalId, publicToken);
    }
    if (publicToken) publicFormatTokens.set(publicToken, {
        sourceUrl, formatId: internalId, cacheEntry: tokenCacheEntry, diagnosticId: diagnosticId || tokenCacheEntry?.diagnosticId || null,
        expiresAt: now + (tokenCacheEntry ? GENDOWNLOAD_ANALYSIS_TTL_MS : INFO_CACHE_TTL)
    });
    const isProviderDirect = /^(?:gendownload-|cobalt-direct|tiktok-direct-)/.test(internalId);
    return {
        ...publicFormat,
        ...(publicToken ? { formatId: publicToken } : {}),
        ...(isProviderDirect ? { directDownload: true } : {}),
        videoRateBps: videoKbps > 0 ? Math.round(videoKbps * 1000) : null,
        totalRateBps: totalKbps > 0 ? Math.round(totalKbps * 1000) : null,
        audioRateBps: Number(format.audioBitrateKbps) > 0 ? Math.round(Number(format.audioBitrateKbps) * 1000) : null,
        rateBps: rateBps > 0 ? rateBps : null,
        rateScope,
        rateApproximate: rateBps > 0 ? rateApproximate : null
    };
}

app.get('/api/formats/status/:diagnosticId', (req, res) => {
    const id = String(req.params.diagnosticId || '');
    if (!/^[a-f0-9]{12}$/i.test(id)) return res.status(400).json({ error: 'Identificador de estado no válido.' });
    const status = youtubeExtractionStatuses.get(id);
    if (!status || Date.now() - status.updatedAt > YOUTUBE_STATUS_TTL) {
        youtubeExtractionStatuses.delete(id);
        return res.status(404).json({ error: 'Estado de extracción no disponible.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ diagnosticId: id, ...status });
});

app.get('/api/formats/analysis/:diagnosticId', (req, res) => {
    pruneGenDownloadAnalysisJobs();
    const id = String(req.params.diagnosticId || '');
    if (!/^[a-f0-9]{12}$/i.test(id)) return res.status(400).json({ error: 'Identificador de análisis no válido.' });
    const job = genDownloadAnalysisJobs.get(id);
    if (!job || Date.now() - job.updatedAt > GENDOWNLOAD_ANALYSIS_TTL_MS) return res.status(404).json({ error: 'Análisis no disponible.' });
    res.setHeader('Cache-Control', 'no-store');
    res.json(getGenDownloadAnalysisPayload(job));
});

app.post('/api/formats/analysis/:diagnosticId/cancel', (req, res) => {
    const id = String(req.params.diagnosticId || '');
    if (!/^[a-f0-9]{12}$/i.test(id)) return res.status(400).json({ error: 'Identificador de análisis no válido.' });
    const job = genDownloadAnalysisJobs.get(id);
    if (!job || job.url !== normalizeUrl(req.body?.url)) return res.status(404).json({ error: 'Análisis no disponible.' });
    const cancelled = cancelGenDownloadAnalysis(id, 'download_started');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cancelled, status: job.status });
});

app.post('/api/formats', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'La URL es requerida.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const platform = detectPlatform(url);
    const suppliedId = String(req.body?.diagnosticId || '');
    const diagnosticId = /^[a-f0-9]{12}$/i.test(suppliedId) ? suppliedId : crypto.randomBytes(6).toString('hex');
    const analysisController = new AbortController();
    res.on('close', () => {
        if (!res.writableEnded) analysisController.abort(new Error('El cliente cerró la solicitud.'));
    });
    let host = 'invalid';
    try { host = new URL(url).hostname.toLowerCase(); } catch {}
    console.info('[formats start]', JSON.stringify({ diagnosticId, platform, host }));
    try {
        const cachedAnalysis = infoCache.get(url);
        const reuseCachedAnalysis = cachedAnalysis?.diagnosticId === diagnosticId &&
            Date.now() - Number(cachedAnalysis.time || 0) < INFO_CACHE_TTL;
        if (platform === 'youtube' && !reuseCachedAnalysis) {
            setYoutubeExtractionStatus(diagnosticId, { status: 'starting', providers: {}, tickAt: Date.now() });
        }
        const data = await getInfo(url, platform, !reuseCachedAnalysis, analysisController.signal, diagnosticId);
        const analysisCacheEntry = infoCacheEntryByData.get(data) || (infoCache.get(url)?.data === data ? infoCache.get(url) : null);
        if (analysisCacheEntry) analysisCacheEntry.diagnosticId = diagnosticId;
        const analysisJob = platform === 'youtube'
            ? startGenDownloadAnalysis(url, diagnosticId, analysisCacheEntry)
            : null;

        const extractionCache = infoCache.get(url);
        if (extractionCache) extractionCache.diagnosticId = diagnosticId;
        // GenDownload/YouTube ya inspecciona sus streams firmados con FFprobe remoto
        // durante la extracción y conserva esos metadatos en caché para la descarga.
        // Los demás proveedores mantienen su validación autoritativa sobre el archivo
        // seleccionado, sin lanzar sondas HTTP especulativas de tamaño.
        if ((!Array.isArray(data.formats) || data.formats.length === 0) && (!Array.isArray(data.audioFormats) || data.audioFormats.length === 0)) {
            const error = new Error(data.notice || 'El extractor terminó sin devolver calidades descargables.');
            error.code = data.extractionStatus === 'bot_challenge'
                ? 'AUTH_OR_BOT_CHALLENGE'
                : (data.extractionStatus === 'timeout' ? 'EXTRACTOR_TIMEOUT' : 'NO_FORMATS');
            throw error;
        }
        console.info('[formats success]', JSON.stringify({ diagnosticId, platform, count: data.formats.length }));
        const publicData = {
            ...data,
            extractionProvider: undefined,
            // La pista de vídeo se anuncia aunque no tenga audio; el estado de audio
            // se expone como metadato para que la interfaz lo indique claramente.
            formats: data.formats.filter(format => isAdvertisableVideoFormat(format, platform))
                .map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, analysisJob?.cacheEntry, platform === 'tiktok', diagnosticId)),
            audioFormats: deduplicateAudioFormats(data.audioFormats).map(format => toPublicAudioFormat(format, url)),

        };
        res.json({
            ...publicData,
            diagnosticId,
            ...(analysisJob ? { analysisId: diagnosticId, metadataVerificationPending: true } : {})
        });
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        console.error('[formats failed]', JSON.stringify({
            diagnosticId, platform, host, name: error?.name, code: error?.code,
            message: String(error?.message || error).slice(0, 500),
            detail: detail.slice(0, 1600)
        }));
        res.status(502).json({
            ...buildPublicError(platform, detail + ' ' + String(error?.code || '')),
            platform, diagnosticId, failureCode: error.code || undefined
        });
    }
});

function validHeight(value, platform = '') {
    const n = Number(value);
    const maxHeight = platform === 'youtube' ? 7680 : 4320;
    return Number.isInteger(n) && n >= 1 && n <= maxHeight;
}

async function downloadWithHeight(url, platform, selected, outputTemplate, signal = undefined) {
    const height = Number(selected.height);
    const formatId = String(selected.formatId || '');
    if (!Number.isInteger(height) || height < 1) {
        throw new Error('La resolución detectada no es válida. Vuelve a analizar el enlace.');
    }
    if (formatId && !/^[-\w.]+$/.test(formatId)) {
        throw new Error('El formato detectado ya no es válido. Vuelve a analizar el enlace.');
    }

    if (platform === 'tiktok' && formatId.startsWith('tiktok-direct-')) {
        return downloadTikTokDirect(url, formatId, outputTemplate, signal);
    }

    // Una ruta principal y un único respaldo secuencial. No consumir CPU/red
    // lanzando varias extracciones simultáneas para la misma descarga.
    const selectors = [];
    if (formatId && selected.hasAudio === true) {
        // Usar el ID exacto: el selector no debe cambiar a otra resolución.
        selectors.push(formatId);
    } else if (formatId && selected.hasAudio === false && selected.canCombineAudio === true) {
        // Solo combinar cuando el extractor confirma que existe una pista de audio.
        selectors.push(formatId + '+bestaudio/best[height=' + height + ']');
    } else if (formatId && selected.hasAudio === false) {
        // Vídeo genuinamente silencioso: descargar la pista exacta sin añadir audio.
        selectors.push(formatId);
    } else if (formatId) {
        // Si el proveedor no informa si hay audio, no asumir que falta ni
        // sustituir la pista. Descargar exactamente el formato elegido.
        selectors.push(formatId);
    } else {
        selectors.push('best[height=' + height + '][vcodec!=none][acodec!=none]');
    }
    const uniqueSelectors = [...new Set(selectors)].slice(0, 1);
    const baseName = path.basename(outputTemplate).replace('.%(ext)s', '');
    const parentDir = path.dirname(outputTemplate);
    const startedAt = Date.now();
    let lastError;

    for (let i = 0; i < uniqueSelectors.length; i++) {
        const selector = uniqueSelectors[i];
        const routeDir = path.join(parentDir, 'route-' + (i + 1));
        await fs.promises.mkdir(routeDir, { recursive: true });
        const routeTemplate = path.join(routeDir, baseName + '.%(ext)s');
        const args = [
            ...cookieFileArgs(platform),
            '--no-warnings', '--no-playlist', '--no-part', '--no-overwrites',
            '--retries', '2', '--fragment-retries', '2', '--concurrent-fragments', '4',
            '--format', selector,
            '--output', routeTemplate,
            '--', url
        ];
        const base = buildBaseArgs(platform);
        if (base.jsRuntimes) args.unshift('--js-runtimes', base.jsRuntimes);
        if (base.extractorArgs) args.unshift('--extractor-args', base.extractorArgs);
        if (base.userAgent) args.unshift('--user-agent', base.userAgent);

        try {
            console.log('[download attempt]', JSON.stringify({
                platform, height, attempt: i + 1, maxAttempts: uniqueSelectors.length, selector
            }));
            await runBinary(args, { timeoutMs: 12 * 60 * 1000, signal });
            const names = (await fs.promises.readdir(routeDir)).filter(name =>
                !name.endsWith('.part') && !name.endsWith('.ytdl') && !name.endsWith('.json')
            );
            const inspected = [];
            for (const name of names) {
                try {
                    inspected.push({
                        path: path.join(routeDir, name),
                        ...(await probeMedia(path.join(routeDir, name)))
                    });
                } catch {}
            }
            if (!inspected.some(media => media.video) || !inspected.some(media => media.audio)) {
                throw new Error('La ruta terminó, pero no generó pistas válidas de vídeo y audio.');
            }            console.log('[download route success]', JSON.stringify({
                platform, height, attempt: i + 1, elapsedMs: Date.now() - startedAt
            }));
            return { route: i + 1, selector, outputDir: routeDir, attempts: i + 1, elapsedMs: Date.now() - startedAt };
        } catch (error) {
            lastError = error;
            const detail = String(error?.stderr || error?.message || error);
            console.warn('[download route failure]', JSON.stringify({
                platform, height, attempt: i + 1, elapsedMs: Date.now() - startedAt,
                message: detail.slice(0, 350)
            }));
            // Un bloqueo de acceso/verificación no se arregla repitiendo otra
            // selección de formato; detenerse para no alargar ni cargar el servicio.
            if (/sign in to confirm|not a bot|login required|private video|HTTP Error 403|403 Forbidden|confirm you.re not a bot/i.test(detail)) {
                break;
            }
        }
    }
    throw new Error('Falló la ruta principal y su único respaldo. ' + String(lastError?.message || lastError || 'Error desconocido'));
}
async function downloadYoutubeGenDownloadFallback(url, selected, outputTemplate, signal, diagnosticId = null) {
    if (!canUseFallback('youtube', 'yt-dlp')) throw new Error('La política de proveedores no permite yt-dlp como respaldo de YouTube.');
    const criteria = getYoutubeFallbackCriteria(selected);
    if (!criteria.value) throw new Error('No hay dimensiones ni categoría verificable para seleccionar un respaldo de la misma calidad.');
    const base = buildBaseArgs('youtube');
    const args = [...cookieFileArgs('youtube'), '--no-warnings', '--no-playlist', '--no-write-comments',
        '--dump-single-json', '--skip-download', '--extractor-retries', '2', '--socket-timeout', '8',
        ...(base.jsRuntimes ? ['--js-runtimes', base.jsRuntimes] : []),
        ...(base.extractorArgs ? ['--extractor-args', base.extractorArgs] : []), '--', url];
    console.warn('[youtube download fallback started]', JSON.stringify({
        diagnosticId, platform:'youtube', provider:'yt-dlp', reason:'gendownload_stream_failed', requestedQuality:criteria.value,
        expectedWidth:criteria.width || null, expectedHeight:criteria.height || null, expectedTier:criteria.tier || null
    }));
    const extraction = await runYtDlp(args, { timeoutMs:45000, signal, killGraceMs:250 });
    const output = JSON.parse(extraction.stdout);
    const fallbackSelected = selectYoutubeFallbackFormat(selected, normalizeFormats(output, 'youtube'));
    if (!fallbackSelected) throw new Error('yt-dlp no encontró una pista que conserve exactamente la dimensión, categoría y estado de audio seleccionados ('+criteria.value+'p); no se reducirá la calidad.');
    const downloadResult = await downloadWithHeight(url, 'youtube', fallbackSelected, outputTemplate, signal);
    console.info('[youtube download fallback success]', JSON.stringify({
        diagnosticId, platform:'youtube', provider:'yt-dlp', requestedQuality:criteria.value,
        selectedHeight:fallbackSelected.height, selectedWidth:fallbackSelected.width || null, formatId:fallbackSelected.formatId
    }));
    return { selected:fallbackSelected, downloadResult };
}

// La entrega directa al navegador queda deshabilitada para que todas las
// descargas pasen por inspección, límites y normalización del servidor.
async function getBrowserDirectUrl() {
    return null;
}

async function probeMedia(filePath, options = {}) {
    const probeStartedAt = Date.now();
    return new Promise((resolve, reject) => {
        const ffprobe = spawn('ffprobe', [
            '-v', 'error', '-protocol_whitelist', 'file,pipe',
            '-show_entries',
            'stream=codec_type,codec_name,profile,level,width,height,pix_fmt,avg_frame_rate,r_frame_rate,sample_rate,channels,bit_rate:format=format_name,duration,bit_rate,size',
            '-of', 'json', filePath
        ], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', settled = false, timedOut = false, killHandle;
        const timeoutMs = Number(options.timeoutMs) > 0 ? Math.min(60000, Number(options.timeoutMs)) : 20000;
        const cleanup = () => {
            clearTimeout(timer);
            clearTimeout(killHandle);
            options.signal?.removeEventListener('abort', abort);
        };
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (fn === reject && options.operation) {
                console.warn('[media probe failed]', JSON.stringify({
                    operation: options.operation,
                    elapsedMs: Date.now() - probeStartedAt,
                    message: String(value?.message || value).slice(0, 400)
                }));
            }
            fn(value);
        };
        const terminate = () => {
            if (ffprobe.exitCode !== null || ffprobe.signalCode !== null) return;
            try { ffprobe.kill('SIGTERM'); } catch {}
            killHandle = setTimeout(() => {
                if (ffprobe.exitCode === null && ffprobe.signalCode === null) {
                    try { ffprobe.kill('SIGKILL'); } catch {}
                }
            }, 1500);
            killHandle.unref?.();
        };
        const abort = () => terminate();
        const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
        timer.unref?.();
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
        ffprobe.stdout.on('data', d => {
            if (stdout.length + d.length > 1024 * 1024) {
                terminate();
                return finish(reject, new Error('FFprobe devolvió demasiados metadatos.'));
            }
            stdout += d.toString();
        });
        ffprobe.stderr.on('data', d => {
            if (stderr.length < 64 * 1024) stderr += d.toString().slice(0, 64 * 1024 - stderr.length);
        });
        ffprobe.on('error', error => finish(reject, error));
        ffprobe.on('close', code => {
            if (timedOut) return finish(reject, new Error('FFprobe superó el tiempo máximo de inspección.'));
            if (options.signal?.aborted) return finish(reject, new Error('La inspección del vídeo fue cancelada.'));
            if (code !== 0) return finish(reject, new Error(stderr || 'No se pudo verificar el archivo multimedia.'));
            try {
                const probe = JSON.parse(stdout);
                const streams = probe.streams || [];
                const videoStream = streams.find(s => s.codec_type === 'video');
                const audioStream = streams.find(s => s.codec_type === 'audio');
                const streamBitrate = Number(videoStream?.bit_rate || 0);
                const formatBitrate = Number(probe.format?.bit_rate || 0);
                if (options.operation) console.info('[media probe timing]', JSON.stringify({ operation: options.operation, elapsedMs: Date.now() - probeStartedAt, video: Boolean(videoStream), audio: Boolean(audioStream) }));
                resolve({
                    video: !!videoStream,
                    audio: !!audioStream,
                    width: videoStream ? Number(videoStream.width || 0) : 0,
                    height: videoStream ? Number(videoStream.height || 0) : 0,
                    videoCodec: videoStream ? String(videoStream.codec_name || '') : '',
                    videoProfile: videoStream ? String(videoStream.profile || '') : '',
                    videoLevel: videoStream ? Number(videoStream.level || 0) : 0,
                    pixelFormat: videoStream ? String(videoStream.pix_fmt || '') : '',
                    frameRate: videoStream ? String(videoStream.avg_frame_rate || videoStream.r_frame_rate || '') : '',
                    audioCodec: audioStream ? String(audioStream.codec_name || '') : '',
                    audioSampleRate: audioStream ? Number(audioStream.sample_rate || 0) : 0,
                    audioChannels: audioStream ? Number(audioStream.channels || 0) : 0,
                    formatName: String(probe.format?.format_name || ''),
                    bitrateKbps: (streamBitrate || formatBitrate) / 1000,
                    duration: Number(probe.format?.duration || 0)
                });
            } catch {
                reject(new Error('FFprobe devolvió información multimedia inválida.'));
            }
        });
    });
}

// Genera un MP4 reconocible por galerías Android: conserva los streams compatibles
// y recodifica solo cuando el códec no es apropiado para MP4/galerías comunes.
async function remuxFragmentedMp4(inputPath, tempDir, id, sourceProbe, signal) {
    const root = await fs.promises.realpath(tempDir);
    const inputRealPath = await fs.promises.realpath(inputPath);
    const relativeInput = path.relative(root, inputRealPath);
    if (!relativeInput || relativeInput.startsWith('..' + path.sep) || path.isAbsolute(relativeInput)) {
        throw new Error('El archivo de origen está fuera del directorio temporal de esta descarga.');
    }
    const inputStat = await fs.promises.lstat(inputRealPath);
    if (!inputStat.isFile() || inputStat.isSymbolicLink() || inputStat.size <= 0 || inputStat.size > 512 * 1024 * 1024) {
        throw new Error('El archivo de origen no es un vídeo regular o supera el límite permitido.');
    }
    if (!sourceProbe?.video || !sourceProbe?.audio || !Number.isInteger(sourceProbe.width) ||
        !Number.isInteger(sourceProbe.height) || sourceProbe.width < 1 || sourceProbe.height < 1) {
        throw new Error('El vídeo de origen no superó la validación de pistas y dimensiones.');
    }

    const outputPath = path.join(root, id + '-android-compatible.mp4');
    const partialPath = outputPath + '.partial';
    await fs.promises.rm(partialPath, { force: true }).catch(() => {});
    try {
        await runFfmpeg([
            '-hide_banner', '-loglevel', 'error', '-y',
            '-protocol_whitelist', 'file,pipe',
            '-i', inputRealPath,
            '-map', '0:v:0', '-map', '0:a?',
            '-map_metadata', '0', '-map_chapters', '0',
            '-sn', '-dn',
            '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4',
            partialPath
        ], { timeoutMs: 4 * 60 * 1000, killGraceMs: 2500, signal, operation: 'video-fragmented-mp4-remux' });

        const partialStat = await fs.promises.lstat(partialPath);
        if (!partialStat.isFile() || partialStat.isSymbolicLink() || partialStat.size <= 0 ||
            partialStat.size > 512 * 1024 * 1024) {
            throw new Error('El MP4 reempaquetado está vacío o supera el límite permitido.');
        }
        const outputProbe = await probeMedia(partialPath, { timeoutMs: 20000, signal, operation: 'video-remux-output-validation' });
        if (!outputProbe.video || !outputProbe.audio || outputProbe.formatName.split(',').every(name => name !== 'mp4')) {
            throw new Error('El resultado no es un MP4 completo con audio y vídeo.');
        }
        if (outputProbe.width !== sourceProbe.width || outputProbe.height !== sourceProbe.height ||
            outputProbe.videoCodec !== sourceProbe.videoCodec ||
            outputProbe.videoProfile !== sourceProbe.videoProfile ||
            outputProbe.videoLevel !== sourceProbe.videoLevel ||
            outputProbe.pixelFormat !== sourceProbe.pixelFormat ||
            outputProbe.frameRate !== sourceProbe.frameRate ||
            outputProbe.audioCodec !== sourceProbe.audioCodec ||
            outputProbe.audioSampleRate !== sourceProbe.audioSampleRate ||
            outputProbe.audioChannels !== sourceProbe.audioChannels) {
            throw new Error('El reempaquetado no conservó exactamente las propiedades de audio y vídeo.');
        }
        if (sourceProbe.duration > 0 && outputProbe.duration > 0 &&
            Math.abs(outputProbe.duration - sourceProbe.duration) > Math.max(0.5, sourceProbe.duration * 0.01)) {
            throw new Error('La duración del resultado no coincide con la del archivo original.');
        }
        if (await isFragmentedMp4(partialPath)) {
            throw new Error('El resultado sigue siendo un MP4 fragmentado.');
        }
        await fs.promises.rename(partialPath, outputPath);
        const finalStat = await fs.promises.lstat(outputPath);
        return { path: outputPath, probe: outputProbe, bytes: finalStat.size };
    } catch (error) {
        await fs.promises.rm(partialPath, { force: true }).catch(() => {});
        await fs.promises.rm(outputPath, { force: true }).catch(() => {});
        throw error;
    }
}

async function finalizeOriginalStreams(videoPath, audioPath, tempDir, id, jobId = '', signal = undefined) {
    // Cuando el proveedor entrega vídeo y audio por separado, solo se remultiplexan.
    // Matroska permite conservar códecs diversos sin forzar H.264/AAC ni reescalar.
    const finalPath = path.join(tempDir, id + '-original.mkv');
    const args = [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', videoPath, '-i', audioPath,
        '-map', '0', '-map', '1',
        '-map_metadata', '0', '-map_chapters', '0',
        '-c', 'copy', '-f', 'matroska',
        '-progress', 'pipe:2', '-nostats', finalPath
    ];
    await runFfmpeg(args, {
        timeoutMs: 4 * 60 * 1000,
        killGraceMs: 2500,
        signal,
        operation: 'video-separate-streams-remux',
        onProgress: chunk => {
            if (jobId && /out_time_ms=/.test(chunk)) {
                updateDownloadJob(jobId, {
                    status: 'active', phase: 'uniendo pistas sin recodificar',
                    message: 'Conservando los streams originales.'
                });
            }
        }
    });
    return finalPath;
}

function openGenDownloadAudioStream(url, signal, onRetry) {
    const output = new PassThrough();
    const maxBytes = 250 * 1024 * 1024;
    let received = 0, retryCount = 0, expectedTotal = null, closed = false, activeSource = null;
    output.once('close', () => {
        closed = true;
        activeSource?.destroy();
    });

    const retryOrFail = error => {
        if (closed || output.destroyed) return;
        const permanent = Boolean(error?.permanent) || (Number(error?.status) >= 400 && Number(error?.status) < 500) ||
            /tamaño máximo|tamaño esperado|Content-Range inválido/i.test(String(error?.message || ''));
        if (permanent || retryCount >= 3 || received >= maxBytes) {
            output.destroy(error);
            return;
        }
        retryCount++;
        onRetry?.({ attempt: retryCount, bytesReceived: received, errorType: error?.name || 'Error' });
        const delay = Math.min(1000 * retryCount, 5000);
        const timer = setTimeout(() => pump(received).catch(retryOrFail), delay);
        timer.unref?.();
    };

    async function requestRange(offset) {
        let current = url;
        for (let redirects = 0; redirects <= 4; redirects++) {
            await assertPublicHttpsUrl(current);
            const connectController = new AbortController();
            const connectTimer = setTimeout(() => connectController.abort(new Error('El proveedor tardó demasiado en abrir la pista de audio.')), 120000);
            let response;
            try {
                response = await fetch(current, {
                    redirect: 'manual', signal: signal || connectController.signal,
                    headers: {
                        'User-Agent': 'MediaGrabPro/1.0',
                        Accept: '*/*',
                        'Accept-Encoding': 'identity',
                        Range: 'bytes=' + offset + '-'
                    }
                });
            } finally {
                clearTimeout(connectTimer);
            }
            if ([301, 302, 303, 307, 308].includes(response.status)) {
                const location = response.headers.get('location');
                await response.body?.cancel().catch(() => {});
                if (!location || redirects === 4) throw new Error('El proveedor redirigió demasiadas veces el audio.');
                current = new URL(location, current).toString();
                continue;
            }
            if (!response.ok || !response.body) {
                await response.body?.cancel().catch(() => {});
                const error = new Error('El proveedor no pudo entregar la pista de audio (HTTP ' + response.status + ').');
                error.status = response.status;
                throw error;
            }

            const contentRange = response.headers.get('content-range');
            const rangeMatch = contentRange && /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange);
            if (response.status === 206) {
                if (!rangeMatch || Number(rangeMatch[1]) !== offset) {
                    await response.body.cancel().catch(() => {});
                    throw new Error('Content-Range inválido al reanudar el audio.');
                }
                if (rangeMatch[3] !== '*') {
                    const total = Number(rangeMatch[3]);
                    if (expectedTotal !== null && expectedTotal !== total) {
                        await response.body.cancel().catch(() => {});
                        throw new Error('Content-Range inválido: cambió el tamaño del audio.');
                    }
                    expectedTotal = total;
                }
            } else if (offset > 0) {
                await response.body.cancel().catch(() => {});
                throw new Error('El proveedor no admite reanudar la pista de audio por rangos.');
            } else {
                const contentLength = Number(response.headers.get('content-length') || 0);
                if (contentLength > 0) expectedTotal = contentLength;
            }

            const contentLength = Number(response.headers.get('content-length') || 0);
            if (contentLength > maxBytes || (expectedTotal !== null && expectedTotal > maxBytes)) {
                await response.body.cancel().catch(() => {});
                const error = new Error('El audio supera el límite de tamaño permitido.');
                error.permanent = true;
                throw error;
            }
            return { response, sourceHost: new URL(current).hostname };
        }
        throw new Error('No se pudo resolver el enlace de audio del proveedor.');
    }

    async function pump(offset) {
        if (closed || output.destroyed) return;
        const { response, sourceHost } = await requestRange(offset);
        const source = Readable.fromWeb(response.body);
        activeSource = source;
        let ended = false, retrying = false, idleTimer = null;
        const resetIdleTimer = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => retry(new Error('El proveedor dejó de transmitir la pista de audio.')), 90000);
            idleTimer.unref?.();
        };
        const retry = error => {
            if (retrying || closed || output.destroyed) return;
            retrying = true;
            clearTimeout(idleTimer);
            source.unpipe(output);
            source.destroy();
            retryOrFail(error);
        };

        source.once('error', retry);
        source.once('end', () => {
            ended = true;
            clearTimeout(idleTimer);
            if (expectedTotal !== null && received < expectedTotal) {
                retry(new Error('La conexión terminó antes de completar el audio.'));
                return;
            }
            output.end();
        });
        source.once('close', () => {
            if (!ended && !retrying) retry(new Error('La conexión del proveedor se cerró antes de completar el audio.'));
        });
        source.on('data', chunk => {
            received += chunk.length;
            if (received > maxBytes || (expectedTotal !== null && received > expectedTotal)) {
                retry(new Error('El audio supera el tamaño esperado o el límite permitido.'));
                return;
            }
            resetIdleTimer();
        });
        resetIdleTimer();
        source.pipe(output, { end: false });
        output.sourceHost = sourceHost;
    }

    pump(0).catch(retryOrFail);
    return { stream: output, sourceHost: new URL(url).hostname };
}

async function downloadGenDownloadAudio(url, destination, signal) {
    if (!isAllowedGenDownloadStreamUrl(url)) {
        throw new Error('El enlace de audio del proveedor no superó la validación.');
    }
    let current = url;
    for (let redirects = 0; redirects <= 4; redirects++) {
        if (!isAllowedGenDownloadStreamUrl(current)) {
            throw new Error('El destino de redirección del audio no pertenece a un CDN permitido.');
        }
        await assertPublicHttpsUrl(current);
        const response = await fetch(current, { redirect: 'manual', signal, headers: { 'User-Agent': 'MediaGrabPro/1.0', Accept: '*/*' } });
        if ([301,302,303,307,308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel().catch(() => {});
            if (!location || redirects === 4) throw new Error('El proveedor redirigió demasiadas veces el audio.');
            current = new URL(location, current).toString();
            continue;
        }
        if (!response.ok || !response.body) throw new Error('El proveedor no pudo entregar la pista de audio.');
        const maxBytes = 512 * 1024 * 1024;
        if (Number(response.headers.get('content-length') || 0) > maxBytes) {
            await response.body.cancel().catch(() => {});
            throw new Error('El audio supera el límite de tamaño permitido.');
        }
        let received = 0;
        const limiter = new Transform({ transform(chunk, encoding, callback) {
            received += chunk.length;
            callback(received > maxBytes ? new Error('El audio supera el límite de tamaño permitido.') : null, received > maxBytes ? undefined : chunk);
        }});
        await pipelineAsync(Readable.fromWeb(response.body), limiter, fs.createWriteStream(destination));
        return { bytes: received, sourceHost: new URL(current).hostname };
    }
    throw new Error('No se pudo resolver el enlace de audio del proveedor.');
}

async function downloadGenDownloadVideo(url, destination, signal, options = {}) {
    if (!isAllowedGenDownloadStreamUrl(url)) throw new Error('El enlace de vídeo del proveedor no superó la validación.');
    const timeout = createTimeoutSignal(signal, 4 * 60 * 1000);
    const maxBytes = 512 * 1024 * 1024;
    // Match the pinned-IPv4 transport used by remote FFprobe. Some CDN hosts
    // advertise IPv6 routes that stall from our server network; Node fetch may
    // wait on that route before returning headers. A browser UA is also used
    // by the provider's own signed-stream probe.
    const firstByteTimeoutMs = Math.max(45000, Math.min(60000, Number(options.firstByteTimeoutMs) || 45000));
    const bodyIdleTimeoutMs = 45000;
    const startedAt = Date.now();
    let responseHeadersAt = 0, firstByteAt = 0, phase = 'dns', phaseTimer = null, abortReason = null;
    const armTimer = (ms, nextPhase, code) => {
        clearTimeout(phaseTimer); phase = nextPhase;
        phaseTimer = setTimeout(() => { abortReason = { phase: nextPhase, code }; timeout.abort(new Error(code)); }, ms);
        phaseTimer.unref?.();
    };
    const clearPhaseTimer = () => { clearTimeout(phaseTimer); phaseTimer = null; };
    const requestHeaders = {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
        Accept: 'video/mp4,video/webm,application/octet-stream;q=0.9,*/*;q=0.1',
        'Accept-Encoding': 'identity'
    };
    async function openPinnedStream(currentUrl) {
        let parsed;
        try { parsed = new URL(currentUrl); } catch { throw new Error('La URL del proveedor no es válida.'); }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
            !isAllowedGenDownloadStreamUrl(parsed.toString())) {
            throw new Error('La URL o redirección del proveedor no superó la política HTTPS.');
        }
        phase = 'dns';
        const records = await resolveAndAssertPublicHost(parsed.hostname);
        const ipv4 = records.find(record => record.family === 4);
        if (!ipv4) {
            const error = new Error('El host de GenDownload no ofreció una ruta IPv4 pública.');
            error.code = 'GENDOWNLOAD_NO_PUBLIC_IPV4';
            error.phase = 'dns';
            throw error;
        }
        console.info('[provider video dns]', JSON.stringify({
            provider: 'gendownload', platform: options.platform || null,
            host: parsed.hostname, addressFamily: 4, elapsedMs: Date.now() - startedAt
        }));
        return await new Promise((resolve, reject) => {
            let settled = false;
            let headerTimer = null;
            let request;
            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                clearTimeout(headerTimer);
                fn(value);
            };
            try {
                phase = 'connecting';
                request = https.request(parsed, {
                    method: 'GET',
                    headers: requestHeaders,
                    servername: parsed.hostname,
                    lookup: (_hostname, lookupOptions, callback) => {
                        if (lookupOptions?.all) callback(null, [{ address: ipv4.address, family: 4 }]);
                        else callback(null, ipv4.address, 4);
                    }
                }, response => {
                    clearTimeout(headerTimer);
                    responseHeadersAt = Date.now();
                    phase = 'response_headers';
                    console.info('[provider video response]', JSON.stringify({
                        provider: 'gendownload', platform: options.platform || null,
                        host: parsed.hostname, status: response.statusCode || 0,
                        contentType: response.headers['content-type'] || null,
                        elapsedMs: responseHeadersAt - startedAt
                    }));
                    finish(resolve, { response, url: currentUrl });
                });
                request.once('socket', socket => {
                    socket.once('connect', () => {
                        console.info('[provider video tcp connected]', JSON.stringify({
                            provider: 'gendownload', platform: options.platform || null,
                            host: parsed.hostname, elapsedMs: Date.now() - startedAt
                        }));
                    });
                    socket.once('secureConnect', () => {
                        console.info('[provider video tls connected]', JSON.stringify({
                            provider: 'gendownload', platform: options.platform || null,
                            host: parsed.hostname, elapsedMs: Date.now() - startedAt
                        }));
                    });
                });
                request.setTimeout(firstByteTimeoutMs, () => {
                    abortReason = { phase: responseHeadersAt ? 'streaming_body' : 'waiting_headers',
                        code: responseHeadersAt ? 'GENDOWNLOAD_SOCKET_IDLE_TIMEOUT' : 'GENDOWNLOAD_HEADERS_TIMEOUT' };
                    const error = new Error(abortReason.code);
                    error.code = abortReason.code;
                    error.phase = abortReason.phase;
                    request.destroy(error);
                });
                const abortRequest = () => request.destroy(timeout.signal.reason instanceof Error
                    ? timeout.signal.reason : new Error('La descarga del proveedor fue cancelada.'));
                if (timeout.signal.aborted) abortRequest();
                else timeout.signal.addEventListener('abort', abortRequest, { once: true });
                request.once('close', () => timeout.signal.removeEventListener('abort', abortRequest));
                request.once('error', error => {
                    if (!error.phase) error.phase = phase;
                    finish(reject, error);
                });
                headerTimer = setTimeout(() => {
                    abortReason = { phase: 'waiting_headers', code: 'GENDOWNLOAD_HEADERS_TIMEOUT' };
                    const error = new Error(abortReason.code);
                    error.code = abortReason.code;
                    error.phase = abortReason.phase;
                    request.destroy(error);
                }, firstByteTimeoutMs);
                headerTimer.unref?.();
                request.end();
            } catch (error) {
                finish(reject, error);
            }
        });
    }
    try {
        console.info('[provider video request]', JSON.stringify({
            provider: 'gendownload', platform: options.platform || null,
            sourceHost: new URL(url).hostname, formatId: options.formatId || null,
            transport: 'https_pinned_ipv4', firstByteTimeoutMs, bodyIdleTimeoutMs
        }));
        let currentUrl = url;
        let opened = null;
        for (let redirects = 0; redirects <= 4; redirects++) {
            armTimer(firstByteTimeoutMs, 'waiting_headers', 'GENDOWNLOAD_HEADERS_TIMEOUT');
            opened = await openPinnedStream(currentUrl);
            clearPhaseTimer();
            const response = opened.response;
            const status = Number(response.statusCode || 0);
            if ([301, 302, 303, 307, 308].includes(status)) {
                const location = response.headers.location;
                response.resume();
                if (!location || redirects === 4) throw new Error('GenDownload devolvió demasiadas redirecciones.');
                const nextUrl = new URL(location, currentUrl).toString();
                if (!isAllowedGenDownloadStreamUrl(nextUrl)) {
                    throw new Error('La redirección de GenDownload no pertenece a un host multimedia permitido.');
                }
                console.info('[provider video redirect]', JSON.stringify({
                    provider: 'gendownload', platform: options.platform || null,
                    fromHost: new URL(currentUrl).hostname, toHost: new URL(nextUrl).hostname,
                    status, redirectCount: redirects + 1
                }));
                currentUrl = nextUrl;
                continue;
            }
            break;
        }
        if (!opened) throw new Error('GenDownload no devolvió una respuesta HTTP.');
        const response = opened.response;
        const status = Number(response.statusCode || 0);
        if (status < 200 || status >= 300) {
            response.resume();
            const error = new Error('GenDownload no pudo entregar el vídeo (HTTP ' + status + ').');
            error.code = 'GENDOWNLOAD_HTTP_' + status;
            error.phase = 'response_headers';
            throw error;
        }
        const contentType = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (contentType && !['video/mp4','video/webm','application/octet-stream','binary/octet-stream'].includes(contentType)) {
            response.resume();
            const error = new Error('GenDownload devolvió un tipo de contenido inesperado.');
            error.code = 'GENDOWNLOAD_UNEXPECTED_CONTENT_TYPE';
            error.phase = 'response_headers';
            throw error;
        }
        const declaredSize = Number(response.headers['content-length'] || 0);
        if (declaredSize > maxBytes) {
            response.destroy();
            throw new Error('El vídeo supera el límite de tamaño permitido.');
        }
        let received = 0;
        armTimer(firstByteTimeoutMs, 'waiting_first_byte', 'GENDOWNLOAD_FIRST_BYTE_TIMEOUT');
        const limiter = new Transform({
            transform(chunk, encoding, callback) {
                if (!firstByteAt) firstByteAt = Date.now();
                armTimer(bodyIdleTimeoutMs, 'streaming_body', 'GENDOWNLOAD_BODY_IDLE_TIMEOUT');
                received += chunk.length;
                callback(received > maxBytes ? new Error('El vídeo supera el límite de tamaño permitido.') : null,
                    received > maxBytes ? undefined : chunk);
            },
            flush(callback) { clearPhaseTimer(); callback(); }
        });
        try {
            await pipelineAsync(response, limiter, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
        } catch (error) {
            await fs.promises.rm(destination, { force: true }).catch(() => {});
            if (abortReason) {
                const timed = new Error('GenDownload no entregó datos a tiempo (' + abortReason.phase + ').');
                timed.code = abortReason.code; timed.phase = abortReason.phase; timed.providerError = 'stream_timeout';
                throw timed;
            }
            throw error;
        }
        clearPhaseTimer();
        if (!received || (declaredSize > 0 && received !== declaredSize)) {
            await fs.promises.rm(destination, { force: true }).catch(() => {});
            throw new Error('El tamaño del vídeo recibido no coincide con la respuesta del proveedor.');
        }
        const disposition = String(response.headers['content-disposition'] || '');
        const filenameMatch = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
        let decodedProviderFilename = null;
        if (filenameMatch) { try { decodedProviderFilename = decodeURIComponent(filenameMatch[1].replace(/"$/, '')); } catch { decodedProviderFilename = filenameMatch[1].replace(/"$/, ''); } }
        return {
            bytes: received, sourceHost: new URL(currentUrl).hostname, responseUrl: currentUrl,
            contentType, declaredSize: declaredSize || null,
            contentRange: response.headers['content-range'] || null,
            contentDisposition: disposition ? disposition.slice(0,300) : null,
            providerFilename: decodedProviderFilename ? safeFilename(decodedProviderFilename) : null,
            etag: response.headers.etag || null, lastModified: response.headers['last-modified'] || null,
            transferTimings: { responseHeadersMs: responseHeadersAt-startedAt,
                firstByteMs: firstByteAt ? firstByteAt-startedAt : null,
                bodyTransferMs: firstByteAt ? Date.now()-firstByteAt : null, totalMs: Date.now()-startedAt }
        };
    } catch (error) {
        const reportedError = abortReason ? Object.assign(
            new Error('GenDownload no entregó datos a tiempo (' + abortReason.phase + ').'),
            { code: abortReason.code, phase: abortReason.phase, providerError: 'stream_timeout' }
        ) : error;
        console.warn('[provider video transfer failed]', JSON.stringify({
            provider:'gendownload', platform:options.platform || null,
            sourceHost:(()=>{try{return new URL(url).hostname}catch{return null}})(),
            phase:reportedError?.phase || phase, code:reportedError?.code || reportedError?.name || 'GENDOWNLOAD_TRANSFER_FAILED',
            elapsedMs:Date.now()-startedAt, responseHeadersMs:responseHeadersAt ? responseHeadersAt-startedAt : null,
            firstByteMs:firstByteAt ? firstByteAt-startedAt : null, abortReason:abortReason?.code || null
        }));
        throw reportedError;
    } finally { clearPhaseTimer(); timeout.cleanup(); }
}

async function runFfmpeg(args, options = {}) {
    const ffmpegStartedAt = Date.now();
    return new Promise((resolve, reject) => {
        const child = spawn('ffmpeg', ['-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '', settled = false, timedOut = false, killHandle;
        const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12 * 60 * 1000;
        const killGraceMs = Number.isFinite(Number(options.killGraceMs)) ? Math.max(250, Math.min(10000, Number(options.killGraceMs))) : 2500;
        const cleanup = () => {
            clearTimeout(timer);
            clearTimeout(killHandle);
            options.signal?.removeEventListener('abort', abort);
        };
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            cleanup();
            fn(value);
        };
        const terminate = () => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            try { child.kill('SIGTERM'); } catch {}
            clearTimeout(killHandle);
            killHandle = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                    try { child.kill('SIGKILL'); } catch {}
                }
            }, killGraceMs);
            killHandle.unref?.();
        };
        const abort = () => terminate();
        const timer = setTimeout(() => {
            timedOut = true;
            terminate();
        }, timeoutMs);
        timer.unref?.();
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
        child.stderr.on('data', chunk => {
            const textChunk = chunk.toString();
            if (stderr.length < 128 * 1024) stderr += textChunk.slice(0, 128 * 1024 - stderr.length);
            if (typeof options.onProgress === 'function') {
                try { options.onProgress(textChunk); } catch {}
            }
        });
        child.on('error', error => finish(reject, error));
        child.on('close', code => {
            if (timedOut) return finish(reject, new Error('FFmpeg superó el límite de procesamiento.'));
            if (options.signal?.aborted) return finish(reject, new Error('El procesamiento FFmpeg fue cancelado.'));
            if (code !== 0) {
                if (options.operation) console.warn('[ffmpeg operation failed]', JSON.stringify({ operation: options.operation, elapsedMs: Date.now() - ffmpegStartedAt, exitCode: code }));
                return finish(reject, new Error(stderr || 'FFmpeg no pudo procesar el archivo.'));
            }
            if (options.operation) console.info('[ffmpeg operation timing]', JSON.stringify({ operation: options.operation, elapsedMs: Date.now() - ffmpegStartedAt }));
            finish(resolve, {});
        });
    });
}

async function resolveAudioSourceForTranscription(formatToken) {
    const tokenEntry = publicAudioFormatTokens.get(String(formatToken || ''));
    if (!tokenEntry || tokenEntry.expiresAt <= Date.now()) throw new Error('La selección de audio caducó.');
    const url = tokenEntry.sourceUrl;
    await assertPublicHttpUrl(url);
    const platform = detectPlatform(url);
    const timeout = createTimeoutSignal(undefined, 12 * 60 * 1000);
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediagrab-transcription-source-'));
    const startedAt = Date.now();
    try {
        const findSelectedAudio = data => {
            const candidates = deduplicateAudioFormats(data.audioFormats);
            return candidates.find(item => String(item.formatId) === tokenEntry.formatId) ||
                candidates.find(item => audioFormatFingerprint(item) === tokenEntry.fingerprint);
        };
        let info = await getInfo(url, platform, false, timeout.signal);
        let selected = findSelectedAudio(info);
        if (!selected) throw new Error('La pista seleccionada ya no está disponible.');
        const ext = String(selected.ext || 'bin').match(/^[a-z0-9]{1,8}$/i)?.[0] || 'bin';
        const outputPath = path.join(tempDir, 'source.' + ext);
        if (String(selected.formatId).startsWith('gendownload-audio-')) {
            let providerFormat = infoCache.get(url)?.providerAudioFormats?.find(item => item.formatId === selected.formatId);
            if (!providerFormat || !isAllowedGenDownloadStreamUrl(providerFormat.url)) {
                info = await getInfo(url, platform, true, timeout.signal);
                selected = findSelectedAudio(info);
                providerFormat = infoCache.get(url)?.providerAudioFormats?.find(item => item.formatId === selected?.formatId);
            }
            if (!selected || !providerFormat || !isAllowedGenDownloadStreamUrl(providerFormat.url)) {
                throw new Error('El enlace temporal de audio caducó o no pudo validarse.');
            }
            // La pista se transmite a FFmpeg mediante un stream validado salto a salto.
            // Así evitamos tanto el archivo intermedio como redirecciones HTTP sin validar.
            await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
            console.info('[transcription source resolved]', JSON.stringify({ provider: 'gendownload', platform, ext, sourceHost: new URL(providerFormat.url).hostname, elapsedMs: Date.now() - startedAt }));
            return {
                url: providerFormat.url,
                subtitleSourceUrl: url,
                openStream: onRetry => openGenDownloadAudioStream(providerFormat.url, undefined, onRetry),
                filename: 'audio.' + ext,
                size: Number(selected.filesize || 0) || 0,
                durationSeconds: Number(info.duration || 0) || 0
            };
        } else {
            const base = buildBaseArgs(platform);
            const args = [...cookieFileArgs(platform), '--no-warnings', '--no-playlist', '--no-part', '--no-overwrites',
                '--format', String(selected.formatId), '--output', outputPath,
                ...(base.jsRuntimes ? ['--js-runtimes', base.jsRuntimes] : []),
                ...(base.extractorArgs ? ['--extractor-args', base.extractorArgs] : []),
                ...(base.userAgent ? ['--user-agent', base.userAgent] : []), '--', url];
            const sourceSlot = await acquireDownloadSlot(timeout.signal);
            try {
                const downloadStats = downloadSemaphore.getStats();
                console.info('[transcription source queue]', JSON.stringify({
                    platform, waitMs: sourceSlot.waitMs, active: downloadStats.active,
                    queued: downloadStats.queued, maxActive: MAX_ACTIVE_DOWNLOADS
                }));
                await runBinary(args, { timeoutMs: 12 * 60 * 1000, signal: timeout.signal });
            } finally {
                sourceSlot.release();
            }
        }
        const stat = await fs.promises.stat(outputPath);
        if (!stat.size || stat.size > 250 * 1024 * 1024) throw new Error('La pista supera el tamaño máximo permitido o está vacía.');
        const probe = await probeMedia(outputPath);
        if (!probe.audio) throw new Error('La opción seleccionada no contiene una pista de audio.');
        console.info('[transcription source ready]', JSON.stringify({ platform, bytes: stat.size, elapsedMs: Date.now() - startedAt }));
        return { path: outputPath, filename: 'audio.' + ext, subtitleSourceUrl: url };
    } catch (error) {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        throw error;
    } finally {
        timeout.cleanup();
    }
}

app.post('/api/download-audio', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    const token = String(req.body?.formatId || '');
    const tokenEntry = publicAudioFormatTokens.get(token);
    if (!url || !tokenEntry || tokenEntry.expiresAt <= Date.now() || tokenEntry.sourceUrl !== url) {
        return res.status(400).json({ error: 'La selección de audio caducó. Analiza el enlace otra vez.' });
    }
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const platform = detectPlatform(url);
    const analysisId = String(req.body?.analysisId || '');
    if (/^[a-f0-9]{12}$/i.test(analysisId) && genDownloadAnalysisJobs.get(analysisId)?.url === url) cancelGenDownloadAnalysis(analysisId, 'download_started');
    const jobId = String(req.body?.jobId || '');
    if (jobId && !/^[a-f0-9]{16,32}$/i.test(jobId)) return res.status(400).json({ error: 'ID de descarga no válido.' });
    if (jobId) updateDownloadJob(jobId, { kind: 'audio', status: 'active', phase: 'conectando al servidor', percent: 10 });
    const startedAt = Date.now(), controller = new AbortController();
    let clientDisconnected = false, slot, tempDir;
    res.on('close', () => { if (!res.writableEnded) { clientDisconnected = true; controller.abort(); } });
    try {
        slot = await acquireDownloadSlot(controller.signal);
        updateDownloadJob(jobId, { kind: 'audio', status: 'active', phase: 'esperando proveedor', percent: 25 });
        tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediagrab-audio-'));
        updateDownloadJob(jobId, { kind: 'audio', status: 'active', phase: 'obteniendo audio', percent: 45 });
        let info = await getInfo(url, platform, false, controller.signal);
        const availableAudioFormats = deduplicateAudioFormats(info.audioFormats);
        let selected = availableAudioFormats.find(f => String(f.formatId) === tokenEntry.formatId) ||
            availableAudioFormats.find(f => audioFormatFingerprint(f) === tokenEntry.fingerprint);
        if (!selected || !/^[A-Za-z0-9_.-]{1,200}$/.test(String(selected.formatId || ''))) throw new Error('La pista seleccionada ya no está disponible. Analiza el enlace otra vez.');
        const ext = String(selected.ext || '').match(/^[a-z0-9]{1,8}$/i)?.[0] || 'bin';
        const sourcePath = path.join(tempDir, 'source.' + ext), outputPath = path.join(tempDir, 'audio.mp3');
        if (String(selected.formatId).startsWith('gendownload-audio-')) {
            const cached = infoCache.get(url);
            const providerFormat = cached?.providerAudioFormats?.find(f => f.formatId === selected.formatId);
            if (!providerFormat || !isAllowedGenDownloadStreamUrl(providerFormat.url)) throw new Error('El enlace de audio del proveedor caducó. Analiza el vídeo de nuevo.');
            const result = await downloadGenDownloadAudio(providerFormat.url, sourcePath, controller.signal);
            console.info('[audio provider download]', JSON.stringify({ provider: 'gendownload', platform, ext: selected.ext || null, bytes: result.bytes, sourceHost: result.sourceHost }));
        } else {
            const base = buildBaseArgs(platform);
            const args = [...cookieFileArgs(platform), '--no-warnings', '--no-playlist', '--no-part', '--no-overwrites',
                '--format', selected.formatId, '--output', sourcePath,
                ...(base.jsRuntimes ? ['--js-runtimes', base.jsRuntimes] : []),
                ...(base.extractorArgs ? ['--extractor-args', base.extractorArgs] : []),
                ...(base.userAgent ? ['--user-agent', base.userAgent] : []), '--', url];
            const retryStartedAt = Date.now();
            const retryResult = await runAudioDownloadWithInstagramRetry({
                platform,
                signal: controller.signal,
                selected,
                selectedFingerprint: tokenEntry.fingerprint,
                fingerprint: audioFormatFingerprint,
                download: async (format, attempt) => {
                    if (attempt > 0) await fs.promises.rm(sourcePath, { force: true });
                    const attemptArgs = [...cookieFileArgs(platform), '--no-warnings', '--no-playlist', '--no-part', '--no-overwrites',
                        '--format', format.formatId, '--output', sourcePath,
                        ...(base.jsRuntimes ? ['--js-runtimes', base.jsRuntimes] : []),
                        ...(base.extractorArgs ? ['--extractor-args', base.extractorArgs] : []),
                        ...(base.userAgent ? ['--user-agent', base.userAgent] : []), '--', url];
                    await runBinary(attemptArgs, { timeoutMs: 12 * 60 * 1000, signal: controller.signal });
                },
                refreshInfo: async () => {
                    const refreshed = await getInfo(url, platform, true, controller.signal);
                    return { ...refreshed, audioFormats: deduplicateAudioFormats(refreshed.audioFormats) };
                },
                onRetry: primaryError => console.warn('[instagram audio refresh retry]', JSON.stringify({
                    platform, reason: 'empty_media_response', attempt: 1,
                    processExitCode: Number.isInteger(primaryError?.code) ? primaryError.code : null,
                    processSignal: primaryError?.signal || null
                })),
                onRetryFailure: (retryError, primaryError) => console.warn('[instagram audio refresh retry failed]', JSON.stringify({
                    platform,
                    elapsedMs: Date.now() - retryStartedAt,
                    primaryProcessExitCode: Number.isInteger(primaryError?.code) ? primaryError.code : null,
                    primaryProcessSignal: primaryError?.signal || null,
                    retryProcessExitCode: Number.isInteger(retryError?.code) ? retryError.code : null,
                    retryProcessSignal: retryError?.signal || null,
                    message: String(retryError?.stderr || retryError?.message || retryError).slice(0, 500)
                }))
            });
            if (retryResult.retried) {
                info = retryResult.info;
                selected = retryResult.selected;
                console.info('[instagram audio refresh retry success]', JSON.stringify({
                    platform, elapsedMs: Date.now() - retryStartedAt
                }));
            }
            const sourceStat = await fs.promises.stat(sourcePath);
            if (!sourceStat.size || sourceStat.size > 512 * 1024 * 1024) throw new Error('El proveedor no entregó un archivo de audio válido o superó el límite.');
        }
        const sourceProbe = await probeMedia(sourcePath, { operation: 'audio-source-validation' });
        if (!sourceProbe.audio) throw new Error('El archivo seleccionado no contiene una pista de audio válida.');
        updateDownloadJob(jobId, { kind: 'audio', status: 'active', phase: 'preparando audio', percent: 85 });
        const mp3Mode = getMp3ProcessingMode(sourceProbe, selected.ext);
        let finalPath = outputPath;
        let finalProbe;
        if (mp3Mode === 'passthrough') {
            // Ya es MP3: no abrir FFmpeg ni volver a inspeccionar el mismo archivo.
            finalPath = sourcePath;
            finalProbe = sourceProbe;
            console.info('[audio processing decision]', JSON.stringify({ mode: mp3Mode, sourceCodec: sourceProbe.audioCodec, sourceExt: selected.ext || null }));
        } else {
            const audioCodec = mp3Mode === 'stream-copy' ? 'copy' : 'libmp3lame';
            const ffmpegArgs = ['-hide_banner','-loglevel','error','-y','-i',sourcePath,'-map','0:a:0','-vn','-codec:a',audioCodec];
            if (mp3Mode === 'transcode') ffmpegArgs.push('-q:a','2');
            ffmpegArgs.push('-f','mp3',outputPath);
            console.info('[audio processing decision]', JSON.stringify({ mode: mp3Mode, sourceCodec: sourceProbe.audioCodec, sourceExt: selected.ext || null }));
            await runFfmpeg(ffmpegArgs, { timeoutMs: 12 * 60 * 1000, signal: controller.signal, operation: mp3Mode === 'stream-copy' ? 'audio-mp3-container-remux' : 'audio-to-mp3-transcode' });
            finalProbe = await probeMedia(outputPath, { operation: 'audio-output-validation' });
        }
        const stat = await fs.promises.stat(finalPath);
        if (!finalProbe.audio || finalProbe.audioCodec !== 'mp3' || !stat.size) throw new Error('La conversión no produjo un MP3 válido.');
        const filename = safeFilename((info.title || 'audio') + '.mp3');
        const ascii = filename.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_').replace(/[\r\n]/g, '_');
        res.setHeader('Content-Type','audio/mpeg');
        res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
        res.setHeader('Content-Length',stat.size); res.setHeader('Cache-Control','no-store');
        updateDownloadJob(jobId,{kind:'audio',status:'completed',phase:'descarga iniciada',percent:100,message:'La descarga de audio ya se inició en el navegador.'});
        await pipelineAsync(fs.createReadStream(finalPath),res);
        console.info('[audio download completed]',JSON.stringify({provider:String(selected.formatId).startsWith('gendownload-audio-')?'gendownload':'yt-dlp',platform,sourceExt:selected.ext||null,outputBytes:stat.size,elapsedMs:Date.now()-startedAt}));
    } catch(error) {
        const detail = String(error?.stderr || error?.message || error || '');
        const publicError = buildPublicError(platform, detail + ' ' + String(error?.code || ''));
        const message = publicError.error;
        console.error('[audio download failed]',JSON.stringify({
            platform,
            diagnosticCode: publicError.failureCode,
            processExitCode: Number.isInteger(error?.code) ? error.code : null,
            processSignal: error?.signal || null,
            elapsedMs: Date.now() - startedAt,
            message: detail.slice(0, 800)
        }));
        updateDownloadJob(jobId,{status:clientDisconnected?'cancelled':'error',phase:'error',percent:0,message:clientDisconnected?'La descarga de audio se interrumpió.':message});
        if(!clientDisconnected && !res.destroyed && !res.headersSent) res.status(502).json({error:message});
        else if(!res.destroyed && !res.writableEnded) res.destroy(error);
    } finally {
        if(tempDir) await fs.promises.rm(tempDir,{recursive:true,force:true}).catch(()=>{});
        if(slot) slot.release();
    }
});

app.post('/api/download-best', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    const height = Number(req.body?.height);
    const requestedPublicFormatId = String(req.body?.formatId || '');
    let requestedFormatId = '';
    let requestedCacheEntry = null;
    let requestedTokenEntry = null;
    if (requestedPublicFormatId) {
        const tokenEntry = publicFormatTokens.get(requestedPublicFormatId);
        if (!tokenEntry || tokenEntry.expiresAt <= Date.now() || tokenEntry.sourceUrl !== url) {
            return res.status(400).json({ error: 'La selección de calidad caducó. Analiza el enlace otra vez.' });
        }
        requestedFormatId = tokenEntry.formatId;
        requestedCacheEntry = tokenEntry.cacheEntry || null;
        requestedTokenEntry = tokenEntry;
    }

    if (!url) return res.status(400).json({ error: 'URL no válida.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const platform = detectPlatform(url);
    const unverifiedGenDownloadSelection = Number(height) === 0 &&
        /^gendownload-\d+$/.test(requestedFormatId);
    if (!validHeight(height, platform) && !unverifiedGenDownloadSelection) {
        return res.status(400).json({ error: 'Calidad no válida. Vuelve a analizar el vídeo.' });
    }
    if (requestedFormatId && !/^[\w.-]{1,200}$/.test(requestedFormatId)) {
        return res.status(400).json({ error: 'La pista seleccionada no es válida. Vuelve a analizar el vídeo.' });
    }

    const jobId = String(req.body?.jobId || '');
    if (jobId && !/^[a-f0-9]{16,32}$/i.test(jobId)) return res.status(400).json({ error: 'ID de descarga no válido.' });
    if (jobId) updateDownloadJob(jobId, { kind: 'video', status: 'active', phase: 'conectando al servidor', percent: 10 });
    const requestStartedAt = Date.now();
    let clientDisconnected = false;
    const downloadAbortController = new AbortController();
    res.on('close', () => {
        if (!res.writableEnded) {
            clientDisconnected = true;
            downloadAbortController.abort();
            console.warn('[download client disconnected]', JSON.stringify({ platform, height, elapsedMs: Date.now() - requestStartedAt }));
        }
    });
    let slot;
    try {
        slot = await acquireDownloadSlot(downloadAbortController.signal);
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        if (clientDisconnected || res.destroyed) {
            updateDownloadJob(jobId, { status: 'cancelled', phase: 'cancelled', message: 'La descarga se canceló antes de obtener un cupo.' });
            return;
        }
        console.error('[download preparation failed]', JSON.stringify({ jobId, code: error?.code, message: detail.slice(0, 1000) }));
        const safeMessage = /busy|limit|queue/i.test(detail)
            ? 'Hay muchas descargas en curso. Espera un momento y vuelve a intentarlo.'
            : 'No se pudo preparar esta descarga. Vuelve a analizar el enlace e inténtalo otra vez.';
        updateDownloadJob(jobId, { status: 'error', phase: 'error', message: safeMessage });
        return res.status(error.statusCode || 503).json({ error: safeMessage });
    }
    updateDownloadJob(jobId, { kind: 'video', status: 'active', phase: 'esperando proveedor', percent: 25 });
    const downloadStats = downloadSemaphore.getStats();
    console.log('[download queue]', JSON.stringify({ platform, height, waitMs: slot.waitMs, active: downloadStats.active, queued: downloadStats.queued, maxActive: MAX_ACTIVE_DOWNLOADS }));
    let tempDir;
    const id = crypto.randomBytes(8).toString('hex');
    try {
        tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediagrab-'));
        const outputTemplate = path.join(tempDir, `${id}.%(ext)s`);
        // No devolvemos datos privados del extractor al cliente.
        // Solo usamos la información pública ya filtrada para obtener título.
        // Volver a consultar los formatos para no descargar con un formatId obsoleto.
        const info = requestedCacheEntry?.data || await getInfo(url, platform, false, downloadAbortController.signal);
        // La calidad elegida es una identidad de formato, no solo una etiqueta
        // "720p". Si el formato ya no existe, no sustituirlo por otra pista ni
        // combinar audio/vídeo de resoluciones distintas de forma silenciosa.
        // Una calidad anunciada es un compromiso: resolver únicamente la pista
        // exacta seleccionada; nunca sustituirla por una resolución inferior.
        // Si el usuario eligió una pista mientras FFprobe aún no había terminado,
        // el análisis puede finalizar justo antes de que llegue esta petición. El ID
        // opaco sigue identificando la misma pista: no rechazarla por ese cambio de estado.
        let selected = unverifiedGenDownloadSelection && /^gendownload-\d+$/.test(requestedFormatId)
            ? info.formats.find(format => String(format.formatId) === requestedFormatId)
            : selectExactVideoFormat(info.formats, height, requestedFormatId, platform);
        if (!selected || !isAdvertisableVideoFormat(selected, platform)) {
            throw new Error('La pista seleccionada ya no está disponible. Vuelve a analizar el enlace.');
        }

        let selectedHeight = Number(selected.height);
        console.log('[download selection]', JSON.stringify({
            diagnosticId: requestedTokenEntry?.diagnosticId || requestedCacheEntry?.diagnosticId || null,
            platform, requestedHeight: height, selectedHeight,
            requestedFormatId: requestedFormatId || null,
            selectedFormatId: selected.formatId,
            selectedWidth: Number(selected.width || 0),
            selectedBitrateKbps: Number(selected.bitrateKbps || 0),
            selectedVideoBitrateKbps: Number(selected.videoBitrateKbps || 0),
            selectedTotalBitrateKbps: Number(selected.totalBitrateKbps || 0),
            selectedFilesize: Number(selected.filesize || 0),
            ...(platform === 'tiktok' ? { selectedProviderIndex: Number.isInteger(selected.providerIndex) ? selected.providerIndex : null } : {}),
            exactFormat: Boolean(requestedFormatId),
            extractionProvider: String(selected.formatId || '').startsWith('gendownload-') ? 'gendownload' : (String(selected.formatId || '').startsWith('cobalt-direct') ? 'cobalt' : (String(selected.formatId || '').startsWith('tiktok-direct-') ? 'tiktok-web' : 'yt-dlp'))
        }));

        // Las descargas de proveedores externos nunca se redirigen al navegador:
        // se validan y descargan en un temporal privado para aplicar las mismas
        // comprobaciones de formato, límites y normalización que a yt-dlp.
        let providerDownloadResult = null;
        if (String(selected.formatId || '').startsWith('cobalt-direct')) {
            throw new Error('La descarga directa de Cobalt está deshabilitada hasta disponer de un host de medios verificable. Se evita entregar un archivo sin inspección.');
        }

        if (String(selected.formatId || '').startsWith('gendownload-')) {
            const cachedExtraction = requestedCacheEntry || infoCacheEntryByData.get(info) || infoCache.get(url);
            let providerFormat = cachedExtraction?.providerFormats?.find(item =>
                item.formatId === selected.formatId && Number(item.height) === selectedHeight
            );
            if (!providerFormat || !isAllowedGenDownloadStreamUrl(providerFormat.url)) {
                throw new Error('El enlace de descarga de GenDownload caducó o no pudo validarse. Analiza el enlace de nuevo.');
            }
            const extension = String(providerFormat.ext || 'mp4').toLowerCase();
            if (!/^(mp4|m4v|webm|mov)$/.test(extension)) {
                throw new Error('El proveedor devolvió una extensión de vídeo no permitida.');
            }
            const providerDir = path.join(tempDir, 'provider-download');
            await fs.promises.mkdir(providerDir, { recursive: false, mode: 0o700 });
            const providerPath = path.join(providerDir, id + '.' + extension);
            updateDownloadJob(jobId, {
                status: 'active', phase: 'descargando desde proveedor', percent: 65,
                message: 'Recibiendo el archivo para comprobar su compatibilidad.'
            });
            const receiveAndVerify = async currentProviderFormat => {
                const received = await downloadGenDownloadVideo(currentProviderFormat.url, providerPath, downloadAbortController.signal,
                    { platform, formatId: selected.formatId, firstByteTimeoutMs: 45000 });
                const providerStat = await fs.promises.lstat(providerPath);
                if (!providerStat.isFile() || providerStat.isSymbolicLink() || providerStat.size !== received.bytes || providerStat.size <= 0) {
                    throw new Error('El archivo recibido del proveedor no superó la verificación de almacenamiento.');
                }
                return received;
            };
            let received = null;
            let providerError = null;
            try {
                received = await receiveAndVerify(providerFormat);
            } catch (error) {
                providerError = error;
            }

            // GenDownload stream URLs are signed and may become stale or get
            // held by an aborted background probe. On a confirmed transport
            // timeout, refresh the exact selected format once before yt-dlp.
            const refreshableStreamFailure = providerError &&
                (/^GENDOWNLOAD_(?:HEADERS|FIRST_BYTE|SOCKET_IDLE|BODY_IDLE)_TIMEOUT$/.test(String(providerError.code || '')) ||
                    /^GENDOWNLOAD_HTTP_5\d\d$/.test(String(providerError.code || '')));
            if (!received && platform === 'youtube' && refreshableStreamFailure &&
                !downloadAbortController.signal.aborted && !clientDisconnected) {
                try {
                    console.warn('[youtube GenDownload signed URL refresh]', JSON.stringify({
                        formatId: selected.formatId, reason: providerError.code,
                        phase: providerError.phase || null
                    }));
                    const refreshedExternal = await getGenDownloadInfo(url, platform, downloadAbortController.signal, {
                        timeoutMs: 60000, diagnosticId: requestedTokenEntry?.diagnosticId || info.diagnosticId
                    });
                    const refreshedData = refreshedExternal?.data;
                    if (!refreshedData || !Array.isArray(refreshedExternal?.providerFormats)) {
                        throw new Error('GenDownload no devolvió formatos válidos al renovar el enlace firmado.');
                    }
                    const refreshedEntry = {
                        time: Date.now(),
                        data: refreshedData,
                        providerFormats: refreshedExternal.providerFormats,
                        providerAudioFormats: refreshedExternal.providerAudioFormats || [],
                        providerRawMetadata: refreshedExternal.rawProviderMetadata || null,
                        providerName: 'gendownload'
                    };
                    const refreshedCandidate = refreshedEntry?.providerFormats?.find(item =>
                        String(item.formatId) === String(selected.formatId)
                    );
                    const refreshedFormat = refreshedCandidate &&
                        String(refreshedCandidate.label || '').trim().toLowerCase() === String(providerFormat.label || '').trim().toLowerCase() &&
                        String(refreshedCandidate.ext || '').trim().toLowerCase() === String(providerFormat.ext || '').trim().toLowerCase() &&
                        Number(refreshedCandidate.providerReportedWidth || 0) === Number(providerFormat.providerReportedWidth || 0) &&
                        Number(refreshedCandidate.providerReportedHeight || 0) === Number(providerFormat.providerReportedHeight || 0) &&
                        isAllowedGenDownloadStreamUrl(refreshedCandidate.url)
                        ? refreshedCandidate : null;
                    console.info('[youtube GenDownload refreshed format match]', JSON.stringify({
                        cacheEntryAvailable: Boolean(refreshedEntry),
                        providerFormatCount: refreshedEntry?.providerFormats?.length || 0,
                        selectedFormatId: selected.formatId,
                        candidateFound: Boolean(refreshedCandidate),
                        expectedLabel: String(providerFormat.label || '').slice(0, 40),
                        candidateLabel: String(refreshedCandidate?.label || '').slice(0, 40),
                        expectedExt: String(providerFormat.ext || '').slice(0, 12),
                        candidateExt: String(refreshedCandidate?.ext || '').slice(0, 12),
                        candidateUrlAllowed: Boolean(refreshedCandidate && isAllowedGenDownloadStreamUrl(refreshedCandidate.url))
                    }));
                    if (!refreshedFormat) throw new Error('GenDownload no devolvió la misma pista al renovar el enlace firmado.');
                    providerFormat = refreshedFormat;
                    cacheInfoEntry(url, refreshedEntry);
                    if (requestedTokenEntry && typeof requestedTokenEntry === 'object') requestedTokenEntry.cacheEntry = refreshedEntry;
                    received = await downloadGenDownloadVideo(providerFormat.url, providerPath, downloadAbortController.signal,
                        { platform, formatId: selected.formatId, firstByteTimeoutMs: 60000 });
                    const refreshedStat = await fs.promises.lstat(providerPath);
                    if (!refreshedStat.isFile() || refreshedStat.isSymbolicLink() ||
                        refreshedStat.size !== received.bytes || refreshedStat.size <= 0) {
                        throw new Error('El archivo renovado de GenDownload no superó la verificación de almacenamiento.');
                    }
                    console.info('[youtube GenDownload signed URL refresh success]', JSON.stringify({
                        formatId: selected.formatId, sourceHost: received.sourceHost,
                        bytes: received.bytes, transferTimings: received.transferTimings
                    }));
                } catch (refreshError) {
                    providerError = refreshError;
                    console.warn('[youtube GenDownload signed URL refresh failed]', JSON.stringify({
                        formatId: selected.formatId, code: refreshError?.code || refreshError?.name || 'refresh_failed',
                        phase: refreshError?.phase || null, message: String(refreshError?.message || refreshError).slice(0, 220)
                    }));
                }
            }

            if (received) {
                providerDownloadResult = { outputDir:providerDir, route:'gendownload-secure-server-download',
                    selector:String(selected.formatId), elapsedMs:Date.now()-requestStartedAt };
                console.info('[provider video received]', JSON.stringify({
                    provider:'gendownload', platform, ext:extension, bytes:received.bytes, sourceHost:received.sourceHost,
                    contentType:received.contentType, declaredSize:received.declaredSize, contentRange:received.contentRange,
                    providerFilename:received.providerFilename, etag:received.etag, lastModified:received.lastModified,
                    transferTimings: received.transferTimings
                }));
            } else {
                if (platform !== 'youtube' || !canUseFallback(platform,'yt-dlp') ||
                    downloadAbortController.signal.aborted || clientDisconnected) throw providerError;
                console.warn('[youtube GenDownload stream fallback]', JSON.stringify({
                    reason:providerError?.code || providerError?.name || 'provider_transfer_failed',
                    phase:providerError?.phase || null, elapsedMs:Date.now()-requestStartedAt
                }));
                try {
                    const fallback = await downloadYoutubeGenDownloadFallback(
                        url, selected, outputTemplate, downloadAbortController.signal,
                        requestedTokenEntry?.diagnosticId || requestedCacheEntry?.diagnosticId || info.diagnosticId || null
                    );
                    selected = fallback.selected;
                    selectedHeight = Number(selected.height);
                    providerDownloadResult = fallback.downloadResult;
                } catch (fallbackError) {
                    console.warn('[youtube download fallback failed]', JSON.stringify({
                        diagnosticId: requestedTokenEntry?.diagnosticId || requestedCacheEntry?.diagnosticId || info.diagnosticId || null,
                        platform: 'youtube',
                        provider: 'yt-dlp',
                        reason: 'gendownload_stream_failed',
                        code: fallbackError?.code || null,
                        name: fallbackError?.name || null,
                        message: String(fallbackError?.stderr || fallbackError?.message || fallbackError).slice(0, 600)
                    }));
                    throw fallbackError;
                }
            }
        }

        const browserDirectUrl = providerDownloadResult ? null : await getBrowserDirectUrl(url, platform, selected, downloadAbortController.signal);
        if (browserDirectUrl) {
            const sourceHost = new URL(browserDirectUrl).hostname;
            updateDownloadJob(jobId, {
                status: 'completed', phase: 'descarga directa en el navegador', percent: 100,
                message: 'El navegador recibe el vídeo directamente desde la plataforma. Revisa la carpeta Descargas.'
            });
            res.setHeader('Cache-Control', 'no-store');
            console.log('[mobile direct delivery]', JSON.stringify({
                platform, selectedHeight, sourceHost, elapsedMs: Date.now() - requestStartedAt
            }));
            res.redirect(302, browserDirectUrl);
            return;
        }

        updateDownloadJob(jobId, { status: 'active', phase: 'obteniendo video', percent: 65 });
        const downloadResult = providerDownloadResult || await downloadWithHeight(url, platform, selected, outputTemplate, downloadAbortController.signal);
        updateDownloadJob(jobId, { status: 'active', phase: 'preparando video', percent: 85 });
        console.log(`[download winner] platform=${platform} requested=${height}p selected=${selectedHeight}p route=${downloadResult.route} selector=${downloadResult.selector}`);

        const mediaExtensions = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.m4a', '.mp3', '.aac', '.opus', '.ogg', '.ts']);
        const files = (await fs.promises.readdir(downloadResult.outputDir)).filter(name => {
            const lower = name.toLowerCase();
            return !lower.endsWith('.part') && !lower.endsWith('.ytdl') && !lower.endsWith('.json') && mediaExtensions.has(path.extname(lower));
        });
        if (!files.length) throw new Error('yt-dlp no generó un archivo multimedia.');

        // Inspeccionar cada archivo: no asumir que el primer MP4 es el vídeo.
        const inspected = [];
        // FFprobe trabaja sobre archivos independientes. Procesamos como máximo
        // dos a la vez: solapamos I/O sin saturar el CPU fraccional de Render.
        for (let offset = 0; offset < files.length; offset += 2) {
            const batch = files.slice(offset, offset + 2);
            const results = await Promise.all(batch.map(async name => {
                const fullPath = path.join(downloadResult.outputDir, name);
                const probeStartedAt = Date.now();
                try {
                    const mediaFacts = await probeMedia(fullPath, {
                        signal: downloadAbortController.signal,
                        operation: 'video-source-validation'
                    });
                    const stat = await fs.promises.stat(fullPath);
                    console.info('[media metadata discovered]', JSON.stringify({
                        platform, file: path.basename(name), bytes: Number(stat.size),
                        probeElapsedMs: Date.now() - probeStartedAt,
                        video: Boolean(mediaFacts.video), audio: Boolean(mediaFacts.audio),
                        width: mediaFacts.width || null, height: mediaFacts.height || null,
                        videoCodec: mediaFacts.videoCodec || null, audioCodec: mediaFacts.audioCodec || null,
                        fps: mediaFacts.frameRate || null, bitrateKbps: mediaFacts.bitrateKbps || null,
                        duration: mediaFacts.duration || null
                    }));
                    return { path: fullPath, ...mediaFacts };
                } catch (probeError) {
                    console.warn('[media probe skipped]', JSON.stringify({
                        platform, file: path.basename(name),
                        elapsedMs: Date.now() - probeStartedAt,
                        message: String(probeError?.message || probeError).slice(0, 400)
                    }));
                    return null;
                }
            }));
            inspected.push(...results.filter(Boolean));
        }
        const videoFile = inspected.find(f => f.video);
        if (!videoFile) throw new Error('La plataforma no entregó una pista de vídeo válida para esta calidad.');

        let finalPath;
        let finalProbe;
        let agentDecision = 'archivo_original_passthrough_sin_conversion';
        if (videoFile.audio) {
            // El probe inicial ya verificó ambas pistas. Reutilizamos sus metadatos
            // cuando el archivo pasa intacto, evitando una segunda inspección.
            finalPath = videoFile.path;
            finalProbe = videoFile;
            const extension = path.extname(videoFile.path).toLowerCase();
            if (extension === '.mp4' || extension === '.m4v') {
                const fragmented = await isFragmentedMp4(videoFile.path);
                if (fragmented) {
                    updateDownloadJob(jobId, {
                        status: 'active', phase: 'optimizando compatibilidad MP4',
                        percent: 90, message: 'Ajustando el contenedor sin modificar la calidad.'
                    });
                    const remuxed = await remuxFragmentedMp4(
                        videoFile.path, tempDir, id, videoFile, downloadAbortController.signal
                    );
                    finalPath = remuxed.path;
                    // remuxFragmentedMp4 ya inspeccionó y validó el archivo de salida.
                    finalProbe = remuxed.probe;
                    agentDecision = 'remux_mp4_fragmentado_stream_copy_sin_recodificar';
                    console.info('[fragmented mp4 remuxed]', JSON.stringify({
                        platform, sourceWidth: videoFile.width, sourceHeight: videoFile.height,
                        finalWidth: remuxed.probe.width, finalHeight: remuxed.probe.height,
                        videoCodec: remuxed.probe.videoCodec, audioCodec: remuxed.probe.audioCodec,
                        bytes: remuxed.bytes
                    }));
                }
            }
        } else {
            const audioFile = inspected.find(f => f.audio && !f.video);
            if (!audioFile) {
                // Una fuente sin audio es válida: conservar y entregar el vídeo original.
                finalPath = videoFile.path;
                finalProbe = videoFile;
                agentDecision = 'video_sin_audio_passthrough_sin_conversion';
            } else {
                // Solo cambia el contenedor para alojar ambas pistas; -c copy evita
                // cualquier recodificación de audio o vídeo.
                finalPath = await finalizeOriginalStreams(videoFile.path, audioFile.path, tempDir, id, jobId, downloadAbortController.signal);
                finalProbe = await probeMedia(finalPath, {
                    signal: downloadAbortController.signal,
                    operation: 'video-merged-output-validation'
                });
                agentDecision = 'remux_matroska_stream_copy_sin_recodificar';
            }
        }

        const phaseAfterFinalizeMs = Date.now() - requestStartedAt;
        if (!finalProbe?.video) throw new Error('El archivo final no contiene vídeo.');
        // La altura anunciada por el proveedor no basta: FFprobe debe confirmar
        // que el archivo recibido conserva exactamente la calidad seleccionada.
        // Si GenDownload u otro proveedor etiqueta mal una pista, nunca la
        // entregamos como si fuera la resolución pedida.
        const qualityVerification = selected.qualityUnverified === true
            ? assertDetectedVideoDimensions(finalProbe.height, finalProbe.width, platform === 'youtube' ? {
                width: selected.providerReportedWidth,
                height: selected.providerReportedHeight,
                quality: selected.quality,
                platform
            } : undefined)
            : assertDeliveredVideoHeight(selectedHeight, finalProbe.height, Number(selected.width || 0), Number(finalProbe.width || 0), platform);
        console.info('[download quality verified]', JSON.stringify({
            platform, requestedHeight: height, selectedHeight,
            actualHeight: qualityVerification.actualHeight, normalizedQualityHeight: qualityVerification.qualityHeight || null,
            providerQualityTier: qualityVerification.providerQualityTier || null, verified: qualityVerification.verified,
            verificationMode: qualityVerification.verificationMode || 'exact-selected-tier',
            provider: String(selected.formatId || '').startsWith('gendownload-') ? 'gendownload' : 'yt-dlp'
        }));

        const stat = await fs.promises.stat(finalPath);
        if (!stat.size) throw new Error('El archivo generado está vacío.');

        const finalExtension = path.extname(finalPath).toLowerCase().replace(/^\./, '') || 'mp4';
        const mimeByExtension = {
            mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime',
            webm: 'video/webm', mkv: 'video/x-matroska', ts: 'video/mp2t'
        };
        res.setHeader('Content-Type', mimeByExtension[finalExtension] || 'application/octet-stream');
        res.setHeader(
            'Content-Disposition',
            contentDisposition(info.title, platform === 'youtube' ? qualityVerification.qualityHeight : finalProbe.height, finalExtension)
        );
        res.setHeader('X-Requested-Height', selected.qualityUnverified === true ? 'unreported' : String(height));
        res.setHeader('X-Actual-Width', String(finalProbe.width));
        res.setHeader('X-Actual-Height', String(finalProbe.height));
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Cache-Control', 'no-store');
        updateDownloadJob(jobId, { status: 'completed', phase: 'descarga iniciada', percent: 100, message: 'La descarga ya se inició en el navegador.' });

        const deliveredAverageRateBps = Number(finalProbe.duration) > 0 ? Math.round((stat.size * 8) / Number(finalProbe.duration)) : 0;
        console.log('[mini-agent decision]', JSON.stringify({ platform, requestedHeight: height, selectedHeight, selectedWidth: Number(selected.width || 0), selectedBitrateKbps: Number(selected.bitrateKbps || 0), decision: agentDecision, videoCodec: videoFile.videoCodec, audioCodec: videoFile.audioCodec, sourceWidth: videoFile.width, sourceHeight: videoFile.height, sourceBitrateKbps: Number(videoFile.bitrateKbps || 0), finalWidth: Number(finalProbe.width || 0), finalHeight: Number(finalProbe.height || 0), finalBitrateKbps: Number(finalProbe.bitrateKbps || 0), deliveredAverageRateBps, durationSeconds: Number(finalProbe.duration || 0), downloadMs: downloadResult.elapsedMs, preparationAndFinalizationMs: Math.max(0, phaseAfterFinalizeMs - downloadResult.elapsedMs), bytes: stat.size }));
        await pipelineAsync(fs.createReadStream(finalPath), res);
        console.log('[download delivered]', JSON.stringify({ platform, requestedHeight: height, actualWidth: finalProbe.width, actualHeight: finalProbe.height, bytes: stat.size, elapsedMs: Date.now() - requestStartedAt, clientDisconnected }));
    } catch (error) {
        // Detalle completo solo en el servidor. El usuario recibe un mensaje
        // limpio y sin URLs internas, comandos, cookies o trazas.
        console.error('[download failed]', JSON.stringify({ platform, height, elapsedMs: Date.now() - requestStartedAt, headersSent: res.headersSent, clientDisconnected, message: String(error?.stderr || error?.message || error).slice(0, 1200), providerError: String(error?.providerError || '').slice(0, 1000) }));
        updateDownloadJob(jobId, { status: clientDisconnected ? 'cancelled' : 'error', phase: clientDisconnected ? 'cancelado' : 'error', percent: 0, message: clientDisconnected ? 'La descarga se canceló al cerrar la conexión.' : 'No se pudo completar la descarga.' });

        if (!res.headersSent) {
            const detail = String(error?.stderr || error?.message || error || '');
            const publicMessage = buildPublicError(platform, detail).error;
            updateDownloadJob(jobId, { status: 'error', phase: 'error', message: publicMessage });
            if (req.accepts('html')) {
                res.status(500).type('html').send(
                    '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                    '<title>Descarga no completada</title><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;padding:2rem;max-width:40rem;margin:auto">' +
                    '<h2>La descarga no se pudo completar</h2><p>' + escapeHtml(publicMessage) + '</p>' +
                    '<p><a style="color:#a5b4fc" href="/">Volver a MediaGrab</a></p></body></html>'
                );
            } else {
                res.status(500).json({ error: publicMessage });
            }
        }
    } finally {
        if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        slot.release();
    }
});

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Servidor activo en el puerto ${PORT}`);
    console.log(`yt-dlp: ${YTDLP_BINARY}`);
});