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
const { getPlatformProviderPolicy, canUseFallback, shouldFallbackWhenNoMuxedFormats, shouldFallbackOnEmptyResult } = require('./platform-provider-policy');
const { tryIndependentProviderFallback } = require('./provider-fallback');
const { assertDeliveredVideoHeight, assertDetectedVideoDimensions, assertQualityLabelCompatible, getReportedQualityHeight } = require('./media-quality');
const { isAllowedGenDownloadStreamUrl: isAllowedGenDownloadStreamUrlPolicy, isAllowedGenDownloadMediaHost, describeProviderPayloadShape } = require('./gendownload-policy');
const { probeGenDownloadFormats, setRemoteProbeAdmissionPaused } = require('./gendownload-format-probe');
const { getQualityHeight, getQualityCategory, getQualityLabel, isNullQualityVideoFormat, isAdvertisableVideoFormat, isMergeFallbackVideoFormat, mayContainMuxedVideo, getSelectableVideoFormats, isSelectableVideoFormat, selectExactVideoFormat, selectQualityCategories, isFormatInQualityCategory } = require('./download-quality-policy');
const { createSemaphore } = require('./yt-dlp-semaphore');
const { getMp3ProcessingMode } = require('./audio-processing-policy');
const { downloadGenDownloadAudioWithRefresh } = require('./gendownload-audio-policy');
const { createResourceAdmissionController } = require('./resource-admission');
const { buildPublicError } = require('./extraction-errors');
const { readProviderErrorSummary } = require('./gendownload-error-response');
const { runAudioDownloadWithInstagramRetry } = require('./instagram-audio-retry');
const { createTranscriptionRouter } = require('./transcription/router');
const { getTranscriptionFormatSelector } = require('./transcription/source-format');
const { enrichTikTokCreatorPage, getTikTokCreatorFromVideoUrl, isTikTokVideoUrl, mergeTikTokVideoIntoEntries } = require('./transcription/tiktok_creator');
const { getProviderUrlExpiresAt, getTemporaryPermissionExpiresAt } = require('./download-expiration');
const { getBestProgressiveDirectFormat } = require('./browser-direct-delivery');
const { createSelectionToken, readSelectionToken } = require('./selection-token');
const { audioFormatFingerprint } = require('./audio-format-fingerprint');

const app = express();
const pipelineAsync = promisify(pipeline);
const YTDLP_BINARY = process.env.YTDLP_BINARY || '/usr/local/bin/yt-dlp';
const TIKTOK_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 OPR/118.0.0.0';
const GENDOWNLOAD_STREAM_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const PUBLIC_FORMAT_PERMISSION_TTL_MS = 5 * 60 * 1000;
// Audio choices must survive a long video download; the source metadata can be refreshed on use.
const AUDIO_SELECTION_TOKEN_TTL_MS = 30 * 60 * 1000;
// Contexto efímero ligado al objeto de una extracción concreta. No indexa por URL
// ni conserva resultados entre peticiones; desaparece cuando el objeto se libera.
const providerContextByData = new WeakMap();
// Tokens opacos para seleccionar formatos sin exponer IDs internos de extractores al navegador.
// Video/audio selection capabilities are encrypted and self-contained across Render instances.
const publicTranscriptionSourceTokens = new Map();
const transcriptionSourceTokenRateLimits = new Map();
const localSelectionTokenSecret = process.env.RENDER_SERVICE_ID ? '' : crypto.randomBytes(32).toString('hex');
function getSelectionTokenSecret() {
    const secret = String(process.env.SELECTION_TOKEN_SECRET || localSelectionTokenSecret);
    if (Buffer.byteLength(secret) < 32) throw new Error('SELECTION_TOKEN_SECRET debe contener al menos 32 bytes.');
    return secret;
}

function allowTranscriptionSourceTokenRequest(req) {
    const now = Date.now();
    const windowMs = 60 * 60 * 1000;
    for (const [key, entry] of transcriptionSourceTokenRateLimits) {
        if (now - entry.startedAt >= windowMs) transcriptionSourceTokenRateLimits.delete(key);
    }
    const key = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const entry = transcriptionSourceTokenRateLimits.get(key);
    if (entry && entry.count >= 10) return false;
    transcriptionSourceTokenRateLimits.set(key, entry
        ? { ...entry, count: entry.count + 1 }
        : { startedAt: now, count: 1 });
    while (transcriptionSourceTokenRateLimits.size > 4096) {
        transcriptionSourceTokenRateLimits.delete(transcriptionSourceTokenRateLimits.keys().next().value);
    }
    return true;
}
// Las URLs firmadas de TikTok se conservan solo durante la operación que las obtiene.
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
const GENDOWNLOAD_ANALYSIS_BUDGET_MS = 15000;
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
        format.qualityUnverified = metadata.qualityUnverified === true &&
            !(format.providerReportedHeight || metadata.height);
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

    const hasSequentialSignedStream = cacheEntry.providerFormats.some(format => {
        try {
            const stream = new URL(format.url);
            return ['gendownload.com', 'dl.gendownload.com'].includes(stream.hostname.toLowerCase()) &&
                stream.pathname === '/api/stream';
        } catch { return false; }
    });
    const existing = genDownloadAnalysisJobs.get(diagnosticId);
    if (existing && existing.url === url) return existing;
    if (existing && existing.status === 'running') cancelGenDownloadAnalysis(diagnosticId, 'superseded');

    const now = Date.now();
    const controller = new AbortController();
    const analysisBudgetMs = hasSequentialSignedStream
        ? Math.min(120000, Math.max(45000, GENDOWNLOAD_ANALYSIS_BUDGET_MS))
        : GENDOWNLOAD_ANALYSIS_BUDGET_MS;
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
            formatId: format.formatId, url: format.url,
            width: 0, height: 0, detectedWidth: null, detectedHeight: null,
            providerReportedWidth: format.providerReportedWidth || null,
            providerReportedHeight: format.providerReportedHeight || null,
            label: format.label || '', ext: format.ext || '',
            qualityUnverified: true, metadataVerified: false
        })),
        providerAudioFormats: []
    };
    const job = {
        diagnosticId, url, cacheEntry: analysisCacheEntry, controller, status: 'running',
        createdAt: now, updatedAt: now, completed: 0, revision: 0,
        total: analysisCacheEntry.providerFormats.length,
        publicTokens: new Map(), timer: null
    };
    job.timer = setTimeout(() => cancelGenDownloadAnalysis(diagnosticId, 'budget_exceeded'), analysisBudgetMs);
    job.timer.unref?.();
    genDownloadAnalysisJobs.set(diagnosticId, job);
    pruneGenDownloadAnalysisJobs();

    const prepareProbeFormats = async () => {
        if (!hasSequentialSignedStream) return analysisCacheEntry.providerFormats.map(format => ({ ...format }));
        // /api/stream ignores byte ranges. Never inspect the URL reserved for the
        // user's download: obtain a fresh extraction and consume only those URLs.
        const probeExtraction = await getGenDownloadInfo(url, 'youtube', controller.signal, {
            timeoutMs: 60000, diagnosticId
        });
        if (!Array.isArray(probeExtraction?.providerFormats)) {
            throw new Error('GenDownload no devolvió enlaces independientes para verificar las pistas.');
        }
        const freshById = new Map(probeExtraction.providerFormats.map(format => [String(format.formatId), format]));
        const originalById = new Map(cacheEntry.providerFormats.map(format => [String(format.formatId), format]));
        const probeFormats = analysisCacheEntry.providerFormats.map(original => {
            const fresh = freshById.get(String(original.formatId));
            const initial = originalById.get(String(original.formatId));
            const sameLabel = String(fresh?.label || '').trim().toLowerCase() === String(initial?.label || '').trim().toLowerCase();
            const sameExt = String(fresh?.ext || '').trim().toLowerCase() === String(initial?.ext || '').trim().toLowerCase();
            if (!fresh?.url || fresh.url === original.url || !sameLabel || !sameExt) return null;
            return { ...original, url: fresh.url };
        }).filter(Boolean);
        if (!probeFormats.length) {
            throw new Error('No se pudieron obtener enlaces de inspección independientes de los enlaces de descarga.');
        }
        analysisCacheEntry.providerFormats = probeFormats;
        console.info('[gendownload isolated probe extraction]', JSON.stringify({
            diagnosticId, originalFormats: cacheEntry.providerFormats.length,
            isolatedProbeFormats: probeFormats.length, originalDownloadUrlsPreserved: true
        }));
        return probeFormats;
    };

    const onProgress = progress => {
        if (controller.signal.aborted || genDownloadAnalysisJobs.get(diagnosticId) !== job) return;
        const partial = analysisCacheEntry.providerFormats.map(format => {
            if (format.url !== progress.url) return format;
            if (!progress.result?.ok) return {
                ...format, width: 0, height: 0, qualityUnverified: true, metadataVerified: false
            };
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
            diagnosticId, platform: 'youtube',
            formatId: analysisCacheEntry.providerFormats.find(format => format.url === progress.url)?.formatId || null,
            elapsedMs: Number(progress.result?.elapsedMs || 0),
            queueWaitMs: Number(progress.result?.queueWaitMs || 0)
        };
        if (progress.result?.ok) {
            console.info('[gendownload remote probe success]', JSON.stringify({
                ...probeLog, actualWidth: progress.result.video.width,
                actualHeight: progress.result.video.height,
                hasAudio: Boolean(progress.result.audio),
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
    };

    Promise.resolve().then(prepareProbeFormats).then(probeFormats =>
        probeGenDownloadFormats(probeFormats, {
            concurrency: 2, budgetMs: analysisBudgetMs, signal: controller.signal, onProgress
        })
    ).then(probed => {
        if (controller.signal.aborted || genDownloadAnalysisJobs.get(diagnosticId) !== job) return;
        applyGenDownloadProbeSnapshot(analysisCacheEntry, probed);
        job.completed = probed.length;
        const unresolvedOriginalFormats = analysisCacheEntry.data.formats.filter(format =>
            format.metadataVerified !== true || format.qualityUnverified === true
        ).length;
        job.status = probed.some(format => format.metadataVerified) &&
            (probed.some(format => !format.metadataVerified) || unresolvedOriginalFormats > 0)
            ? 'partial'
            : (probed.every(format => format.metadataVerified) && unresolvedOriginalFormats === 0 ? 'completed' : 'failed');
        job.revision++;
        job.updatedAt = Date.now();
        console.info('[gendownload remote probe summary]', JSON.stringify({
            diagnosticId, platform: 'youtube',
            probed: probed.filter(format => format.metadataVerified).length,
            failed: probed.filter(format => !format.metadataVerified).length,
            elapsedMs: job.updatedAt - job.createdAt, formats: probed.length,
            isolatedProbeExtraction: hasSequentialSignedStream,
            unresolvedOriginalFormats
        }));
        releaseGenDownloadAnalysisProviderUrls(job);
    }).catch(error => {
        if (genDownloadAnalysisJobs.get(diagnosticId) !== job) return;
        job.status = controller.signal.aborted ? 'cancelled' : 'failed';
        job.errorCode = String(error?.code || error?.name || 'PROBE_FAILED').slice(0, 80);
        job.updatedAt = Date.now();
        console.warn('[gendownload background analysis error]', JSON.stringify({
            diagnosticId, platform: 'youtube', status: job.status, errorCode: job.errorCode,
            elapsedMs: job.updatedAt - job.createdAt
        }));
        releaseGenDownloadAnalysisProviderUrls(job);
    }).finally(() => clearTimeout(job.timer));
    return job;
}
function releaseGenDownloadAnalysisProviderUrls(job) {
    const entry = job?.cacheEntry;
    if (!entry) return;
    // El estado del análisis conserva solo metadatos para la interfaz.
    // Los enlaces firmados y metadatos crudos dejan de existir al terminar
    // o cancelar FFprobe; cada descarga obtiene una respuesta nueva.
    entry.providerFormats = [];
    entry.providerAudioFormats = [];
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
    releaseGenDownloadAnalysisProviderUrls(job);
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

function buildPublicDownloadOptions(internalFormats, publicFormats, unresolvedCandidates, platform) {
    const selected = selectQualityCategories(internalFormats, unresolvedCandidates, platform);
    const publicByInternalId = new Map(internalFormats.map((format, index) =>
        [String(format.formatId), publicFormats[index]]
    ));
    const options = Object.fromEntries(Object.entries(selected)
        .map(([category, format]) => {
            const publicFormat = publicByInternalId.get(String(format.formatId));
            if (!publicFormat?.formatId) return [category, null];
            const baseToken = readSelectionToken(publicFormat.formatId, getSelectionTokenSecret(), 'video');
            if (!baseToken) return [category, null];
            // Bind the permission to the exact winning category and source
            // dimensions. The browser cannot turn a Standard token into HD or
            // silently request another height.
            const categoryToken = createSelectionToken({
                ...baseToken,
                category,
                height: Number(format.height),
                qualityHeight: Number(format.qualityHeight),
                qualityClass: String(format.qualityClass || category)
            }, getSelectionTokenSecret());
            return [category, {
                ...publicFormat,
                formatId: categoryToken,
                qualityHeight: format.qualityHeight,
                qualityClass: String(format.qualityClass || category),
                qualityLabel: format.qualityLabel || getQualityLabel(format, category),
                category: format.category,
                expanded: format.expanded
            }];
        })
        .filter(([, format]) => Boolean(format)));

    if (!Object.keys(options).length && Array.isArray(unresolvedCandidates) && unresolvedCandidates.length) {
        const selectableIds = new Set(internalFormats.map(format => String(format.formatId)));
        const selectedSummary = Object.entries(selected).map(([category, format]) => ({
            category, formatId: String(format.formatId || ''),
            width: Number(format.width || 0), height: Number(format.height || 0),
            qualityHeight: Number(format.qualityHeight || 0)
        }));
        const candidateSummary = unresolvedCandidates.slice(0, 24).map(format => {
            const id = String(format?.formatId || '');
            return {
                formatId: id.slice(0, 100),
                width: Number(format?.width || 0),
                height: Number(format?.height || 0),
                quality: String(format?.quality || '').slice(0, 40) || null,
                qualityCategory: getQualityCategory(format),
                qualityHeight: getQualityHeight(format),
                hasAudio: typeof format?.hasAudio === 'boolean' ? format.hasAudio : null,
                audioCodec: String(format?.acodec || '').slice(0, 40) || null,
                videoCodec: String(format?.vcodec || '').slice(0, 40) || null,
                qualityUnverified: format?.qualityUnverified === true,
                metadataVerificationPending: format?.metadataVerificationPending === true,
                selectable: selectableIds.has(id),
                advertisable: isAdvertisableVideoFormat(format),
                mayContainMuxedVideo: mayContainMuxedVideo(format)
            };
        });
        const tokenSummary = selectedSummary.map(item => {
            const publicFormat = publicByInternalId.get(item.formatId);
            return {
                category: item.category,
                publicFormatPresent: Boolean(publicFormat?.formatId),
                tokenReadable: Boolean(publicFormat?.formatId &&
                    readSelectionToken(publicFormat.formatId, getSelectionTokenSecret(), 'video'))
            };
        });
        console.warn('[quality options empty]', JSON.stringify({
            platform,
            internalFormatCount: internalFormats.length,
            publicFormatCount: publicFormats.length,
            candidateCount: unresolvedCandidates.length,
            selectedCategories: selectedSummary,
            selectedTokenStatus: tokenSummary,
            candidates: candidateSummary
        }));
    }
    return options;
}

function getGenDownloadAnalysisPayload(job) {
    const internalFormats = getSelectableVideoFormats(job.cacheEntry.data.formats || []);
    const selectablePublicFormats = internalFormats
        .map(format => toPublicFormat(format, job.cacheEntry.data.duration, job.url, job.publicTokens, job.diagnosticId));
    const formats = internalFormats.filter(isAdvertisableVideoFormat)
        .map(format => toPublicFormat(format, job.cacheEntry.data.duration, job.url, job.publicTokens, job.diagnosticId));
    const verified = formats.filter(format => format.metadataVerified === true && format.hasAudio === true).length;
    const downloadOptions = buildPublicDownloadOptions(
        internalFormats, selectablePublicFormats, job.cacheEntry.data.formats, job.cacheEntry.data.platform
    );
    return {
        diagnosticId: job.diagnosticId, status: job.status, completed: job.completed,
        total: job.total, verified, revision: job.revision, updatedAt: job.updatedAt,
        cancelReason: job.cancelReason || null, formats, downloadOptions,
        metadataVerificationPending: job.status === 'running',
        metadataVerificationFailed: ['failed', 'cancelled'].includes(job.status),
        metadataVerificationIncomplete: job.status === 'partial',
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

function getProviderForOption(platform, optionValue) {
    const policy = getPlatformProviderPolicy(platform);
    const providers = [policy.primary, ...(policy.fallbacks || [])];
    const option = Number(optionValue || 1);
    return Number.isInteger(option) && option >= 1 ? (providers[option - 1] || null) : null;
}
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
    // Las cookies opcionales siguen disponibles para otras plataformas que las necesiten.
    if (platform === 'youtube' || isAdultVideoPlatform(platform) || platform === 'reddit') return [];
    const cookieFile = process.env.YTDLP_COOKIES_FILE;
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

function getTikTokHeight(candidate, video) {
    const direct = Number(candidate?.Height || candidate?.height || 0);
    if (Number.isInteger(direct) && direct > 0 && direct <= 4320) return direct;
    const named = String(candidate?.GearName || candidate?.gearName || '').match(/(4320|2160|1440|1080|960|720|540|480|360|240|144)/);
    if (named) return Number(named[1]);
    const fallback = Number(video?.height || 0);
    return Number.isInteger(fallback) && fallback > 0 && fallback <= 4320 ? fallback : 0;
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
        for (const item of (Array.isArray(video.bitrateInfo) ? video.bitrateInfo : [])) {
            const urls = item?.PlayAddr?.UrlList || item?.playAddr?.UrlList || item?.playAddr?.urlList || [];
            const mediaUrl = urls.find(isTikTokMediaUrl);
            const height = getTikTokHeight(item, video);
            if (mediaUrl && height) candidates.push({
                height,
                width: Number(item.Width || item.width || video.width || 0),
                fps: Number(item.Fps || item.fps || video.fps || 0),
                bitrate: Number(item.Bitrate || item.bitrate || 0),
                url: mediaUrl
            });
        }
        const playUrls = typeof video.playAddr === 'string'
            ? [video.playAddr]
            : (video.playAddr?.UrlList || video.playAddr?.urlList || []);
        const playUrl = playUrls.find(isTikTokMediaUrl);
        const playHeight = getTikTokHeight({}, video);
        if (playUrl && playHeight) candidates.push({
            height: playHeight, width: Number(video.width || 0), fps: Number(video.fps || 0), bitrate: 0, url: playUrl
        });
        const byDimensions = new Map();
        for (const item of candidates) {
            const key = String(item.width || 0) + 'x' + String(item.height);
            const current = byDimensions.get(key);
            if (!current || item.bitrate > current.bitrate) byDimensions.set(key, item);
        }
        const formats = [...byDimensions.values()].sort((a, b) => b.height - a.height || b.width - a.width || b.bitrate - a.bitrate).map(item => ({
            quality: item.height + 'p',
            height: item.height,
            width: item.width || null,
            fps: item.fps || null,
            ext: 'mp4',
            filesize: null,
            hasAudio: typeof video.hasAudio === 'boolean' ? video.hasAudio : null,
            bitrateKbps: Number(item.bitrate || 0) / 1000,
            formatId: 'tiktok-direct-' + String(item.width || 0) + 'x' + item.height
        }));
        if (!formats.length) throw new Error('TikTok no entregó enlaces multimedia con una resolución verificable.');
        const mediaByFormat = new Map();
        for (const item of byDimensions.values()) mediaByFormat.set('tiktok-direct-' + String(item.width || 0) + 'x' + item.height, {
            url: item.url, cookie, referer
        });
        const author = detail.author || {};
        const stats = detail.stats || {};
        const thumbnail = video.cover || video.originCover || video.dynamicCover || '';
        const result = {
            title: typeof detail.desc === 'string' && detail.desc.trim() ? detail.desc.trim().slice(0, 300) : 'Vídeo de TikTok',
            thumbnail: Array.isArray(thumbnail) ? thumbnail[0] || '' : String(thumbnail || ''),
            duration: Number(video.duration || 0),
            views: Number(stats.playCount || 0),
            likes: Number(stats.diggCount || 0),
            uploader: author.nickname || author.uniqueId || 'TikTok',
            platform: 'tiktok',
            formats
        };
        providerContextByData.set(result, { providerName: 'tiktok-web', mediaByFormat });
        return result;
    } finally {
        timeout.cleanup();
    }
}

async function downloadTikTokDirect(url, formatId, outputTemplate, parentSignal) {
    // Las URLs firmadas pueden expirar entre análisis y descarga: obtener una nueva
    // respuesta del proveedor dentro de esta operación y no guardarla por URL.
    const refreshedInfo = await getTikTokWebInfo(url, parentSignal);
    const media = providerContextByData.get(refreshedInfo)?.mediaByFormat.get(formatId);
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
function contentDisposition(name, height, extension = 'mp4') {    const safeExtension = /^[a-z0-9]{2,8}$/i.test(String(extension || '')) ? String(extension).toLowerCase() : 'mp4';    const filename = safeFilename(String(name || 'video') + '_' + height + 'p.' + safeExtension);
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
        // Keep yt-dlp's default plugin discovery; the XVideos plugin is installed
        // under /etc/yt-dlp-plugins and validated during image construction.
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
    const all = Array.isArray(output?.formats)
        ? output.formats.filter(f => f && typeof f === 'object' && !Array.isArray(f))
        : [];
    const hasSeparateAudioTrack = all.some(f =>
        String(f?.vcodec || '') === 'none' &&
        Boolean(f.acodec) && String(f.acodec) !== 'none'
    );
    const candidates = all.map((f, providerIndex) => {
        const formatLabel = [f.format_note, f.resolution, f.format, f.format_id].filter(Boolean).join(' ');
        const explicitHeight = Number(f.height || f.resolutionHeight || f.videoHeight || 0);
        const explicitWidth = Number(f.width || f.resolutionWidth || f.videoWidth || 0);
        const hasDimensionPair = /(\d{3,4})\s*[x×]\s*(\d{3,4})/i.test(formatLabel);
        // Si solo hay anchura explícita, no reinterpretar un número del label
        // (por ejemplo 1920p) como altura. Solo inferimos altura de una pareja W×H.
        const inferredHeight = explicitHeight > 0
            ? explicitHeight
            : (explicitWidth > 0 && !hasDimensionPair
                ? 0
                : getFormatHeight({ ...f, label: formatLabel }));
        const height = Number(explicitHeight || inferredHeight || 0);
        const vcodec = String(f.vcodec || '');
        const width = Number(explicitWidth || getFormatWidth({ ...f, label: formatLabel }) || 0);
        // Algunos formatos progresivos/directos de X omiten vcodec en los
        // metadatos aunque sí incluyen dimensiones. No descartarlos por eso:
        // la resolución explícita también identifica una pista de vídeo.
        const hasExplicitVideoCodec = Boolean(vcodec && !['none', 'unknown'].includes(vcodec.toLowerCase()));
        const hasDimensions = width > 0 && height > 0;
        const hasPublicStreamReference = [f.url, f.manifest_url].some(value =>
            typeof value === 'string' && /^https?:\/\//i.test(value)
        );
        // Instagram y X pueden omitir vcodec. En esas plataformas las
        // dimensiones por sí solas no bastan: también exigimos una URL/manifest.
        const mayInferVideoWithoutCodec = !['instagram', 'x'].includes(platform);
        const videoContainer = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ts', 'flv', '3gp'].includes(String(f.ext || '').toLowerCase());
        const lacksExplicitVideoButHasAudio = Boolean(f.acodec && String(f.acodec).toLowerCase() !== 'none' && !hasExplicitVideoCodec);
        const hasPotentialVideoUrl = hasPublicStreamReference && videoContainer && !lacksExplicitVideoButHasAudio;
        const hasQualityVideoLabel = Boolean(getQualityCategory({
            formatNote: String(f.format_note || ''), resolution: String(f.resolution || '')
        }));
        const hasLabeledVideoUrl = hasPublicStreamReference && hasQualityVideoLabel && !lacksExplicitVideoButHasAudio;
        const hasVideoEvidence = vcodec === 'none'
            ? false
            : (hasExplicitVideoCodec || hasPotentialVideoUrl || hasLabeledVideoUrl ||
                (hasDimensions && (mayInferVideoWithoutCodec || hasPublicStreamReference)));
        return {
            ...f, _providerIndex: providerIndex,
            _normalizedHeight: height, _normalizedWidth: width,
            _normalizedVcodec: vcodec, _hasVideoEvidence: hasVideoEvidence
        };
    }).filter(f =>
        f.format_id !== undefined && f.format_id !== null && String(f.format_id).length > 0 &&
        f._hasVideoEvidence
    ).map(f => ({
        formatId: String(f.format_id),
        providerIndex: Number(f._providerIndex),
        videoEvidenceVerified: Boolean(f._hasVideoEvidence),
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
        qualityUnverified: !(Number(f._normalizedHeight || 0)),
        qualityClass: getQualityCategory({ formatNote: String(f.format_note || ''), resolution: String(f.resolution || '') }),
        qualityLabel: getQualityLabel({ formatNote: String(f.format_note || ''), resolution: String(f.resolution || '') }),
        sizeVerified: false
    }));

    // Conservamos el orden y todas las variantes válidas que entrega yt-dlp.
    // No puntuamos, reordenamos ni descartamos formatos por bitrate, resolución,
    // códec, FPS, contenedor o tamaño: son atributos independientes.
    return candidates.map(f => ({
        quality: f.width && f.height ? String(f.width) + '×' + String(f.height) : '',
        resolutionVerified: Boolean(f.width && f.height),
        height: f.height || null,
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
        providerUrlExpiresAt: getProviderUrlExpiresAt(f)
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
        providerUrlExpiresAt: getProviderUrlExpiresAt(f)
    }));
}

function isAllowedGenDownloadStreamUrl(value) {
    return isAllowedGenDownloadStreamUrlPolicy(value);
}

function getFormatHeight(format) {
    const explicit = Number(format?.height || format?.resolutionHeight || format?.videoHeight || 0);
    if (Number.isInteger(explicit) && explicit > 0 && explicit <= 4320) return explicit;
    const label = String(format?.label || format?.quality || format?.resolution || format?.format_note || format?.format || '');
    const dimensions = /(\d{3,4})\s*[x×]\s*(\d{3,4})/i.exec(label);
    if (dimensions) return Number(dimensions[2]);
    const match = /(\d{3,4})\s*p\b/i.exec(label);
    if (match) return Number(match[1]);
    if (/\b4k\b/i.test(label)) return 2160;
    if (/\b2k\b/i.test(label)) return 1440;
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
    const bodyStartedAt = Date.now();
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
    const bodyReadMs = Date.now() - bodyStartedAt;
    const parseStartedAt = Date.now();
    const payload = JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8'));
    return { payload, totalBytes, bodyReadMs, jsonParseMs: Date.now() - parseStartedAt };
}

async function getGenDownloadInfo(url, platform, signal = undefined, options = {}) {
    const controller = new AbortController();
    const configuredYoutubeTimeout = Number.parseInt(process.env.GENDOWNLOAD_YOUTUBE_TIMEOUT_MS || '120000', 10);
    const youtubeTimeoutMs = Number.isFinite(configuredYoutubeTimeout)
        ? Math.max(4000, Math.min(120000, configuredYoutubeTimeout))
        : 8000;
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

    let stage = 'waiting_for_response';
    const requestStartedAt = Date.now();
    console.info('[gendownload extraction request started]', JSON.stringify({ platform, timeoutMs }));
    try {
        const response = await fetch('https://gendownload.com/api/extract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ url }),
            redirect: 'error',
            signal: controller.signal
        });
        stage = 'reading_response_body';
        console.info('[gendownload extraction response received]', JSON.stringify({
            platform, status: response.status, elapsedMs: Date.now() - requestStartedAt,
            contentType: response.headers.get('content-type'),
            contentLength: Number(response.headers.get('content-length') || 0) || null
        }));
        if (!response.ok) {
            let errorSummary = { bodyBytes: 0, bodyTruncated: false, providerCode: null, providerError: null };
            try { errorSummary = await readProviderErrorSummary(response); }
            catch (bodyError) {
                errorSummary.bodyReadError = String(bodyError?.code || bodyError?.name || 'BODY_READ_FAILED').slice(0, 80);
            }
            console.warn('[gendownload extraction provider error]', JSON.stringify({
                platform, status: response.status,
                contentType: response.headers.get('content-type'),
                contentLength: Number(response.headers.get('content-length') || 0) || null,
                ...errorSummary
            }));
            throw new Error('GenDownload respondió HTTP ' + response.status +
                (errorSummary.providerCode ? ' (' + errorSummary.providerCode + ')' : '') +
                (errorSummary.providerError ? ': ' + errorSummary.providerError : ''));
        }
        const responseRead = await readJsonResponseLimited(response, 2 * 1024 * 1024);
        const payload = responseRead.payload;
        stage = 'response_body_complete';
        console.info('[gendownload extraction body complete]', JSON.stringify({
            platform, status: response.status, bytes: responseRead.totalBytes,
            bodyReadMs: responseRead.bodyReadMs, jsonParseMs: responseRead.jsonParseMs,
            elapsedMs: Date.now() - requestStartedAt,
            formatCount: Array.isArray(payload?.formats) ? payload.formats.length : null
        }));
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.formats) || payload.formats.length > 100) {
            throw new Error('GenDownload devolvió una respuesta sin formatos válidos.');
        }

        const duration = normalizeDurationSeconds(payload.duration, payload.duration_string, payload.durationString);
        const providerFormats = [];
        const providerAudioFormats = [];
        const audioFormats = [];
        const hasSeparateAudioTrack = payload.formats.some(format =>
            String(format?.type || '').toLowerCase() === 'audio' &&
            isAllowedGenDownloadStreamUrl(String(format?.url || ''))
        );
        const formats = payload.formats.map((format, index) => {
            const type = String(format?.type || '').toLowerCase();
            const streamUrl = String(format?.url || '');
            if (type === 'audio' && isAllowedGenDownloadStreamUrl(streamUrl)) {
                const ext = String(format?.ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
                const formatId = 'gendownload-audio-' + index;
                const filesize = getFormatFilesize(format);
                const audioMeta = getAudioFormatMetadata(format);
                const audioFormat = { formatId, ext, ...audioMeta, filesize, filesizeApprox: null, providerUrlExpiresAt: getProviderUrlExpiresAt(format) };
                audioFormats.push(audioFormat);
                providerAudioFormats.push({
                    ...audioFormat, url: streamUrl, rawType: type,
                    rawFormatKeys: Object.keys(format || {}),
                    rawMetadata: Object.fromEntries(Object.entries(format || {}).filter(([key]) => key !== 'url'))
                });
                return null;
            }
            const height = getFormatHeight(format);
            const width = getFormatWidth(format);
            if (type !== 'video' || !isAllowedGenDownloadStreamUrl(streamUrl)) return null;
            const ext = String(format?.ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
            const formatId = 'gendownload-' + index;
            const label = String(format?.label || format?.quality || format?.resolution || (height > 0 ? (height + 'p') : 'Formato del proveedor')).slice(0, 80);
            const fps = Number(format?.fps || format?.frameRate || format?.framerate || 0) || 0;
            const bitrateKbps = getFormatBitrateKbps(format);
            const filesize = getFormatFilesize(format);
            providerFormats.push({
                formatId, providerIndex: index, height: height || 0, width, fps, bitrateKbps, estimatedBitrateKbps: 0,
                providerUrlExpiresAt: getProviderUrlExpiresAt(format),
                qualityUnverified: !height,
                qualityClass: getQualityCategory({ quality: label }),
                qualityLabel: getQualityLabel({ quality: label }),
                filesize, reportedFilesize: filesize, probedFilesize: null,
                reportedBitrateKbps: bitrateKbps, rawType: type,
                rawFormatKeys: Object.keys(format || {}),
                rawMetadata: Object.fromEntries(Object.entries(format || {}).filter(([key]) => key !== 'url')),
                url: streamUrl, ext, label
            });
            return {
                quality: label,
                height: height || 0,
                qualityUnverified: !height,
                qualityClass: getQualityCategory({ quality: label }),
                qualityLabel: getQualityLabel({ quality: label }),
                width,
                fps,
                ext,
                filesize: filesize || undefined,
                hasAudio: format?.acodec === 'none' || format?.audioCodec === 'none' || format?.hasAudio === false
                    ? false
                    : (format?.acodec || format?.audioCodec || format?.hasAudio === true ? true : null),
                acodec: String(format?.acodec || format?.audioCodec || (format?.hasAudio === false ? 'none' : '')).toLowerCase() || null,
                canCombineAudio: hasSeparateAudioTrack,
                bitrateKbps,
                estimatedBitrateKbps: 0,
                providerUrlExpiresAt: getProviderUrlExpiresAt(format),
                providerIndex: index,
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
                format.qualityUnverified = !(format.providerReportedHeight);
                format.metadataVerified = false;
            }
            for (const format of formats) {
                const providerFormat = providerFormats.find(item => item.formatId === format.formatId);
                format.providerReportedWidth = providerFormat?.providerReportedWidth || null;
                format.providerReportedHeight = providerFormat?.providerReportedHeight || null;
                format.width = 0;
                format.height = 0;
                format.qualityUnverified = !(format.providerReportedHeight);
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
        // Keep provider metadata only in the request-scoped WeakMap context.
        // It is not indexed by URL and is collectible when the request releases data.
        return { data, providerFormats, providerAudioFormats };
    } catch (error) {
        console.warn('[gendownload extraction request failed]', JSON.stringify({
            platform, stage, timeoutMs, elapsedMs: Date.now() - requestStartedAt,
            name: String(error?.name || 'Error'), code: String(error?.code || ''),
            message: String(error?.message || error).slice(0, 300)
        }));
        throw error;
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

async function getInfo(url, platform, forceRefresh = false, signal = undefined, diagnosticId = undefined, selectedProvider = '') {
    // Cada petición consulta al proveedor; el navegador es el único nivel de caché.
    void forceRefresh;

    const providerPolicy = getPlatformProviderPolicy(platform);
    console.info('[platform extraction policy]', JSON.stringify({
        diagnosticId, platform, primary: providerPolicy.primary,
        fallbacks: providerPolicy.fallbacks, metadataProvider: providerPolicy.metadataProvider
    }));

    if (selectedProvider === 'gendownload') {
        const startedAt = Date.now();
        let external;
        try {
            external = await getGenDownloadInfo(url, platform, signal, { timeoutMs: 120000, diagnosticId });
        } catch (error) {
            if (platform === 'youtube') setYoutubeExtractionStatus(diagnosticId, {
                status: 'failed', winner: null, tickAt: Date.now(), elapsedMs: Date.now() - startedAt
            });
            throw error;
        }
        if (!external?.data || !Array.isArray(external.providerFormats)) {
            if (platform === 'youtube') setYoutubeExtractionStatus(diagnosticId, {
                status: 'failed', winner: null, tickAt: Date.now(), elapsedMs: Date.now() - startedAt
            });
            throw new Error('Esta opción no entregó enlaces de descarga utilizables.');
        }
        const data = external.data;
        providerContextByData.set(data, { time: Date.now(), data, providerFormats: external.providerFormats,
            providerAudioFormats: external.providerAudioFormats || [], providerName: 'gendownload', diagnosticId });
        if (platform === 'youtube') setYoutubeExtractionStatus(diagnosticId, {
            status: 'completed', winner: 'gendownload', tickAt: Date.now(), elapsedMs: Date.now() - startedAt
        });
        return data;
    }
    let genDownloadAttempted = false;
    let genDownloadFailure = null;
    const createProviderUnavailableError = primaryError => {
        if (!genDownloadFailure) return primaryError;
        const unavailable = new Error('PROVIDER_UNAVAILABLE: los proveedores disponibles no pudieron extraer esta publicación.');
        unavailable.code = 'PROVIDER_UNAVAILABLE';
        unavailable.providerError = String(genDownloadFailure?.message || genDownloadFailure).slice(0, 1000);
        unavailable.cause = primaryError;
        return unavailable;
    };

    const tryGenDownloadProvider = async (reason, providerSignal = signal) => {
        if (selectedProvider === 'yt-dlp' || genDownloadAttempted ||
            (providerPolicy.primary !== 'gendownload' && !canUseFallback(platform, 'gendownload'))) return null;
        genDownloadAttempted = true;
        const startedAt = Date.now();
        try {
            const external = await getGenDownloadInfo(url, platform, providerSignal, {
                timeoutMs: 120000,
                diagnosticId
            });
            if (!external) throw new Error('GenDownload no devolvió datos.');
            const data = external.data;
            // Un fallback de vídeo debe aportar un archivo combinado o, como
            // último recurso global, vídeo sin audio más una pista de audio independiente verificable.
            const hasMuxedVideo = Array.isArray(data?.formats) && data.formats.some(isAdvertisableVideoFormat);
            const hasMergeableVideo = Array.isArray(data?.formats) &&
                data.formats.some(isMergeFallbackVideoFormat) &&
                Array.isArray(external.providerAudioFormats) && external.providerAudioFormats.length > 0;
            if (platform !== 'youtube' && !hasMuxedVideo && !hasMergeableVideo) {
                throw new Error('GenDownload no devolvió vídeo combinado ni pistas separadas verificables para combinar.');
            }
            const cacheEntry = {
                time: Date.now(), data,
                providerFormats: external.providerFormats,
                providerAudioFormats: external.providerAudioFormats || [],
                    providerName: 'gendownload'
            };
            providerContextByData.set(data, cacheEntry);
            if (platform === 'youtube') {
                setYoutubeExtractionStatus(diagnosticId, {
                    status: 'completed', winner: 'gendownload',
                    tickAt: Date.now(), elapsedMs: Date.now() - startedAt
                });
                console.info('[youtube provider selection]', JSON.stringify({
                    diagnosticId, provider: 'gendownload', mode: 'exclusive-primary',
                    elapsedMs: Date.now() - startedAt, formats: data.formats.length
                }));
            }
            console.info('[provider attempt success]', JSON.stringify({
                diagnosticId, provider: 'gendownload',
                role: providerPolicy.primary === 'gendownload' ? 'primary' : 'fallback',
                platform, elapsedMs: Date.now() - startedAt,
                formats: data.formats.length, reason: String(reason || 'primary provider unavailable').slice(0, 180)
            }));
            return data;
        } catch (error) {
            if (providerSignal?.aborted) throw error;
            genDownloadFailure = error;
            console.warn('[provider attempt failed]', JSON.stringify({
                diagnosticId, provider: 'gendownload',
                role: providerPolicy.primary === 'gendownload' ? 'primary' : 'fallback',
                platform, elapsedMs: Date.now() - startedAt,
                name: error?.name, code: error?.code,
                message: String(error?.message || error).slice(0, 400)
            }));
            return null;
        }
    };

    // YouTube tiene un único proveedor de extracción. No se consulta yt-dlp,
    // ni se intenta otro proveedor si GenDownload no puede resolver el enlace.
    if (platform === 'youtube') {
        const result = await tryGenDownloadProvider('GenDownload es el proveedor exclusivo de YouTube');
        if (result) return result;
        setYoutubeExtractionStatus(diagnosticId, {
            status: 'failed', winner: null, tickAt: Date.now(), elapsedMs: null
        });
        const error = new Error('GenDownload no pudo extraer formatos de YouTube. No hay otro proveedor habilitado para esta plataforma.');
        error.code = 'PRIMARY_PROVIDER_FAILED';
        throw error;
    }

    const extractArgs = [
        '--no-warnings', '--no-playlist', '--no-write-comments', '--dump-single-json', '--skip-download',
        '--js-runtimes', 'deno', '--extractor-retries', '2', '--socket-timeout', '15',
        ...cookieFileArgs(platform),
        ...(platform === 'tiktok' ? ['--user-agent', TIKTOK_USER_AGENT] : []),
        '--', url
    ];

    let output;
    const extractorStartedAt = Date.now();
    try {
        if (signal?.aborted) throw signal.reason || new Error('La extracción fue cancelada.');
        console.info('[extractor attempt]', JSON.stringify({
            diagnosticId, platform, extractor: 'yt-dlp', timeoutMs: 120000
        }));
        const result = await runYtDlp(extractArgs, { timeoutMs: 120000, signal });
        output = JSON.parse(result.stdout);
        console.info('[provider response]', JSON.stringify({
            diagnosticId, provider: 'yt-dlp', platform,
            elapsedMs: Date.now() - extractorStartedAt,
            formats: Array.isArray(output?.formats) ? output.formats.length : 0
        }));
    } catch (primaryError) {
        if (signal?.aborted) throw primaryError;
        const detail = String(primaryError?.stderr || primaryError?.message || '');
        console.warn('[extractor failed]', JSON.stringify({
            diagnosticId, platform, name: primaryError?.name, code: primaryError?.code,
            message: String(primaryError?.message || primaryError).slice(0, 500),
            detail: detail.slice(0, 1200)
        }));

        // X puede publicar una imagen sin vídeo; este endpoint de vista previa
        // no participa en la extracción ni en la selección de proveedores de vídeo.
        if (platform === 'x' && /no video could be found in this tweet|tweet.*does not contain.*video|no video.*tweet/i.test(detail)) {
            try {
                const imageInfo = await getXPostImageInfo(url, signal);
                if (imageInfo) {
                    providerContextByData.set(imageInfo, { providerName: 'x-image' });
                    console.info('[x image fallback success]', JSON.stringify({ diagnosticId, hasThumbnail: Boolean(imageInfo.thumbnail) }));
                    return imageInfo;
                }
            } catch (imageError) {
                console.info('[x image fallback unavailable]', JSON.stringify({
                    diagnosticId, message: String(imageError?.message || imageError).slice(0, 250)
                }));
            }
        }

        // Los fallos de yt-dlp pertenecen a ese proveedor, no prueban que GenDownload
        // también esté bloqueado. Incluso 403/429, login, verificación o restricciones
        // detectadas por yt-dlp deben permitir el intento independiente de GenDownload.
        // YouTube queda fuera de esta ruta por su política exclusiva anterior.
        const fallback = await tryIndependentProviderFallback({
            platform, primaryError, signal,
            fallback: reason => tryGenDownloadProvider(reason)
        });
        if (fallback) return fallback;
        throw createProviderUnavailableError(primaryError);
    }

    if (isAdultVideoPlatform(platform)) {
        const availability = String(output?.availability || '').trim().toLowerCase();
        if (availability && availability !== 'public') {
            const error = new Error('Solo se permiten vídeos públicos; la plataforma marca este contenido como no público o restringido.');
            error.code = 'NON_PUBLIC_CONTENT';
            const fallback = await tryIndependentProviderFallback({
                platform, primaryError: error, signal,
                fallback: reason => tryGenDownloadProvider(reason)
            });
            if (fallback) return fallback;
            throw createProviderUnavailableError(error);
        }
        console.info('[adult public video check]', JSON.stringify({
            diagnosticId, platform, availability: availability || 'not-reported',
            cookiesUsed: false, formats: Array.isArray(output?.formats) ? output.formats.length : 0
        }));
    }

    const formats = normalizeFormats(output, platform);
    const audioFormats = normalizeAudioFormats(output);
    console.info('[provider normalized]', JSON.stringify({
        diagnosticId, provider: 'yt-dlp', platform, formats: formats.length,
        muxedFormats: formats.filter(isAdvertisableVideoFormat).length
    }));

    if ((formats.length || audioFormats.length) &&
        !formats.some(format => isAdvertisableVideoFormat(format) &&
            ['standard', 'hd', 'twoK'].some(category => isFormatInQualityCategory(format, category, formats))) &&
        !formats.some(mayContainMuxedVideo) &&
        shouldFallbackWhenNoMuxedFormats(platform) && !genDownloadAttempted && !selectedProvider) {
        console.info('[provider fallback on no available quality category]', JSON.stringify({
            diagnosticId, platform, primary: 'yt-dlp', fallback: 'gendownload',
            rawVideoFormats: formats.length, audioOnlyFormats: audioFormats.length
        }));
        const fallback = await tryGenDownloadProvider('yt-dlp returned no verified quality in any label');
        const primaryCategories = selectQualityCategories(formats, formats, platform);
        const fallbackCategories = fallback?.formats
            ? selectQualityCategories(fallback.formats, fallback.formats, platform) : {};
        const fallbackHasMuxedQuality = Object.values(fallbackCategories)
            .some(isAdvertisableVideoFormat);
        if (fallbackHasMuxedQuality ||
            (Object.keys(primaryCategories).length === 0 && Object.keys(fallbackCategories).length > 0)) {
            return fallback;
        }
        console.info('[provider fallback produced no better quality category]', JSON.stringify({
            diagnosticId, platform, fallback: 'gendownload',
            primaryCategories: Object.keys(primaryCategories),
            fallbackCategories: Object.keys(fallbackCategories),
            muxedFormats: (fallback?.formats || []).filter(isAdvertisableVideoFormat).length,
            splitFormats: (fallback?.formats || []).filter(isMergeFallbackVideoFormat).length
        }));
        // Keep the primary provider when it already offers a split-track option
        // and the fallback can only offer another split-track option.
    }

    if (!formats.length && !audioFormats.length) {
        // X puede devolver una publicación de imagen sin vídeo. Si la
        // extracción terminó correctamente pero no hay medios, comprobamos
        // la imagen pública y no enviamos ese enlace a un proveedor de vídeo.
        if (platform === 'x') {
            try {
                const imageInfo = await getXPostImageInfo(url, signal);
                if (imageInfo) {
                    providerContextByData.set(imageInfo, { providerName: 'x-image' });
                    return imageInfo;
                }
            } catch (imageError) {
                console.info('[x image fallback unavailable]', JSON.stringify({
                    diagnosticId, message: String(imageError?.message || imageError).slice(0, 250)
                }));
            }
        }
        if (shouldFallbackOnEmptyResult(platform)) {
            const fallback = await tryIndependentProviderFallback({
                platform,
                primaryError: new Error('yt-dlp returned no usable formats'),
                signal,
                fallback: reason => tryGenDownloadProvider(reason)
            });
            if (fallback) return fallback;
        } else {
            console.info('[provider fallback skipped for non-video post]', JSON.stringify({
                diagnosticId, platform, reason: 'primary_extraction_returned_no_video_or_audio'
            }));
        }
        throw createProviderUnavailableError(new Error('No se encontraron calidades de vídeo ni pistas de audio disponibles.'));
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
        platform, audioFormats,
        formats: formats.map(f => ({
            quality: f.quality, height: f.height, width: f.width, fps: f.fps,
            providerIndex: f.providerIndex,
            videoEvidenceVerified: f.videoEvidenceVerified,
            ext: f.ext, filesize: f.filesize, hasAudio: f.hasAudio,
            canCombineAudio: f.canCombineAudio, bitrateKbps: f.bitrateKbps,
            ...(platform === 'instagram' ? {
                videoBitrateKbps: f.videoBitrateKbps,
                totalBitrateKbps: f.totalBitrateKbps,
                audioBitrateKbps: f.audioBitrateKbps,
                dynamicRange: f.dynamicRange,
                formatQuality: f.formatQuality
            } : {}),
            vcodec: f.vcodec, acodec: f.acodec, formatId: f.formatId
        }))
    };

    const rawFormatsById = new Map((Array.isArray(output.formats) ? output.formats : [])
        .filter(format => format?.format_id != null && String(format.format_id).length > 0)
        .map(format => [String(format.format_id), format]));
    providerContextByData.set(data, { providerName: 'yt-dlp', rawFormatsById });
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
    const providerOption = Number(req.body?.providerOption || 1);
    const selectedProvider = getProviderForOption(platform, providerOption);
    if (!selectedProvider) return res.status(400).json({ error: 'Esta opción no está disponible para este enlace. Prueba otra opción.' });
    const diagnosticId = crypto.randomBytes(6).toString('hex');
    let host = 'invalid';
    try { host = new URL(url).hostname.toLowerCase(); } catch {}
    console.info('[analysis start]', JSON.stringify({ diagnosticId, platform, host }));

    // YouTube: devolver por separado los metadatos oficiales para la ficha inicial.
    // La petición posterior de formatos usa exclusivamente GenDownload; nunca
    // fusionamos la ficha de la API con la respuesta del proveedor de extracción.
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
                    diagnosticId, providerOption,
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
        const data = await getInfo(url, platform, false, undefined, diagnosticId, selectedProvider);
        const providerContext = providerContextByData.get(data) || null;
        if (providerContext) providerContext.diagnosticId = diagnosticId;
        const analysisJob = platform === 'youtube'
            ? startGenDownloadAnalysis(url, diagnosticId, providerContext)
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
        const extractionProvider = providerContextByData.get(data)?.providerName || data.extractionProvider || null;
        if (typeof extractionProvider === 'string' && /^[a-z0-9-]{2,40}$/i.test(extractionProvider)) {
            res.setHeader('X-Extraction-Provider', extractionProvider);
        }
        const internalFormats = Array.isArray(data.formats) && data.mediaType !== 'image'
            ? getSelectableVideoFormats(data.formats) : [];
        const selectablePublicFormats = internalFormats
            .map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, diagnosticId, extractionProvider));
        const publicFormats = Array.isArray(data.formats)
            ? (data.mediaType === 'image' ? data.formats : internalFormats.filter(isAdvertisableVideoFormat))
                .map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, diagnosticId, extractionProvider))
            : [];
        const publicData = Array.isArray(data.formats)
            ? {
                ...data, extractionProvider: undefined,
                formats: publicFormats,
                downloadOptions: buildPublicDownloadOptions(internalFormats, selectablePublicFormats, data.formats, platform),
                audioFormats: deduplicateAudioFormats(data.audioFormats).map(format => {
                const providerAudioFormat = providerContext?.providerAudioFormats?.find(item =>
                    String(item.formatId) === String(format.formatId)
                ) || null;
                return toPublicAudioFormat(format, url, providerAudioFormat, data.title, selectedProvider, diagnosticId);
            }),
                ...(data.mediaType !== 'image' && (data.formats.length || (data.audioFormats || []).length)
                    ? { transcriptionSource: toPublicTranscriptionSource(url) } : {})
            }
            : data;
        res.json({
            ...publicData, diagnosticId, providerOption,
            ...(analysisJob ? { analysisId: diagnosticId, metadataVerificationPending: true } : {})
        });
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        console.error('[analysis failed]', JSON.stringify({
            diagnosticId, platform, host, name: error?.name, code: error?.code,
            message: String(error?.message || error).slice(0, 500),
            detail: detail.slice(0, 1600)
        }));
        const publicError = selectedProvider
            ? { error: 'Esta opción no entregó enlaces de descarga. Por favor, prueba otra opción.' }
            : buildPublicError(platform, detail);
        res.status(502).json({ ...publicError, platform, diagnosticId });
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
        if (platform === 'tiktok' && /Failed to parse JSON|JSONDecodeError|<!doctype\s+html|<html[\s>]/i.test(extractorDetail)) {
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
            id: String(raw.channel_id || raw.uploader_id || raw.id || ''),
            url: sourceUrl || url,
            title: String(raw.channel || raw.uploader || raw.playlist_title || raw.title || 'Perfil del creador').slice(0, 200),
            description: String(raw.channel_description || raw.playlist_description || raw.description || '').slice(0, 5000),
            thumbnail: String(raw.channel_thumbnail || raw.uploader_thumbnail || raw.thumbnail || raw.thumbnails?.find?.(item => item && item.url)?.url || ''),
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
    if (!url) return res.status(400).json({ error: 'La URL del creador o vídeo es requerida.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a una fuente pública.' }); }

    const platform = detectPlatform(url);
    if (platform === 'image') {
        return res.status(422).json({ error: 'No se reconoció una plataforma compatible para explorar un canal desde este enlace.' });
    }
    res.setHeader('Cache-Control', 'no-store');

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
        res.json(response);
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        // TikTok may challenge a public profile page while video metadata remains
        // available. Return an explicit partial profile instead of a hard API error.
        if (platform === 'tiktok' && !cursor &&
            /Failed to parse JSON|JSONDecodeError|página de verificación o bloqueo|<!doctype\\s+html|<html[\\s>]/i.test(detail)) {
            let handle = '';
            try {
                const parsed = new URL(url);
                handle = parsed.pathname.match(/^\/@([A-Za-z0-9._-]{1,64})\/?$/)?.[1] || '';
            } catch {}
            if (handle) {
                const partial = {
                    creator: {
                        id: handle,
                        url: 'https://www.tiktok.com/@' + encodeURIComponent(handle),
                        title: handle,
                        description: '',
                        thumbnail: '',
                        subscribers: null,
                        platform: 'tiktok'
                    },
                    entries: [],
                    nextCursor: null,
                    hasMore: false,
                    sort: 'recent',
                    source: 'tiktok-public-profile-fallback',
                    supportedSorts: ['recent'],
                    notice: 'TikTok identificó el perfil, pero está bloqueando temporalmente la lista de publicaciones. Las estadísticas y publicaciones no están disponibles en este momento.',
                    diagnosticId: crypto.randomBytes(6).toString('hex'),
                    diagnosticStatus: 'partial',
                    diagnosticCode: 'ACCESS_RESTRICTED'
                };
                console.info('[creator feed partial]', JSON.stringify({
                    diagnosticId: partial.diagnosticId, diagnosticCode: partial.diagnosticCode,
                    platform, handle, reason: 'public-profile-challenge'
                }));
                return res.json(partial);
            }
        }
        const statusCode = Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 600 ? Number(error.statusCode) : 502;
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

function toPublicAudioFormat(format, sourceUrl, providerFormat = null, title = '', providerName = 'yt-dlp', diagnosticId = null) {
    const result = { ...format };
    const internalId = String(result.formatId || '');
    delete result.formatId;
    const now = Date.now();
    const providerUrl = String(providerFormat?.url || '');
    const canUseProviderUrl = internalId.startsWith('gendownload-audio-') &&
        isAllowedGenDownloadStreamUrl(providerUrl);
    const audioMetadata = {
        ext: result.ext || '',
        audioCodec: result.audioCodec || null,
        bitrateKbps: result.bitrateKbps || null,
        sampleRateHz: result.sampleRateHz || null,
        bitDepth: result.bitDepth || null,
        channels: result.channels || null,
        filesize: result.filesize || null,
        providerUrlExpiresAt: result.providerUrlExpiresAt || null
    };
    const permissionExpiresAt = internalId && sourceUrl
        ? getTemporaryPermissionExpiresAt(now, AUDIO_SELECTION_TOKEN_TTL_MS) : null;
    const token = permissionExpiresAt ? createSelectionToken({
        type: 'audio', sourceUrl, formatId: internalId,
        fingerprint: audioFormatFingerprint(result), expiresAt: permissionExpiresAt,
        providerName: canUseProviderUrl ? 'gendownload' : String(providerName || 'yt-dlp'),
        ...(diagnosticId ? { diagnosticId: String(diagnosticId).slice(0, 32) } : {}),
        ...(canUseProviderUrl ? {
            providerUrl,
            audioMetadata,
            title: String(title || 'audio').slice(0, 300)
        } : {})
    }, getSelectionTokenSecret()) : '';
    return {
        ...result,
        ...(token ? { formatId: token, permissionExpiresAt } : {}),
        providerUrlExpiresAt: result.providerUrlExpiresAt || null
    };
}

function toPublicTranscriptionSource(sourceUrl) {
    const now = Date.now();
    for (const [token, entry] of publicTranscriptionSourceTokens) {
        if (entry.expiresAt <= now) publicTranscriptionSourceTokens.delete(token);
    }
    if (!sourceUrl) return null;
    const token = crypto.randomBytes(18).toString('hex');
    const permissionExpiresAt = getTemporaryPermissionExpiresAt(now, AUDIO_SELECTION_TOKEN_TTL_MS);
    publicTranscriptionSourceTokens.set(token, { sourceUrl, expiresAt: permissionExpiresAt });
    return { formatId: token, permissionExpiresAt, provider: 'yt-dlp' };
}

function toPublicFormat(format, _duration, sourceUrl, tokenMap = null, diagnosticId = null, providerName = null) {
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
        'sizeVerified', 'provider', 'providerName', 'providerId', 'providerIndex', 'videoEvidenceVerified', 'extractionProvider'
    ]) delete publicFormat[key];
    const now = Date.now();
    const internalId = String(internalFormatId || '');
    let cachedToken = internalId && sourceUrl ? tokenMap?.get(internalId) : null;
    if (cachedToken && cachedToken.expiresAt <= now) {
        tokenMap?.delete(internalId);
        cachedToken = null;
    }
    let permissionExpiresAt = cachedToken?.expiresAt || null;
    let publicToken = cachedToken?.token || '';
    if (internalId && sourceUrl && !publicToken) {
        permissionExpiresAt = getTemporaryPermissionExpiresAt(now, PUBLIC_FORMAT_PERMISSION_TTL_MS);
        publicToken = createSelectionToken({
            type: 'video', sourceUrl, formatId: internalId, diagnosticId, providerName, expiresAt: permissionExpiresAt
        }, getSelectionTokenSecret());
        tokenMap?.set(internalId, { token: publicToken, expiresAt: permissionExpiresAt });
    }
    const isProviderDirect = /^(?:gendownload-|cobalt-direct|tiktok-direct-)/.test(internalId);
    return {
        ...publicFormat,
        ...(publicToken ? { formatId: publicToken, permissionExpiresAt } : {}),
        providerUrlExpiresAt: format.providerUrlExpiresAt || null,
        ...(isProviderDirect ? { directDownload: true } : {}),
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

app.post('/api/transcription/source-token', async (req, res) => {
    if (!allowTranscriptionSourceTokenRequest(req)) {
        return res.status(429).json({ error: 'Has alcanzado el límite temporal de preparación de enlaces para transcripción.' });
    }
    const url = normalizeUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'La URL es requerida.' });
    try {
        await assertPublicHttpUrl(url);
        const source = toPublicTranscriptionSource(url);
        if (!source) return res.status(400).json({ error: 'No se pudo preparar la fuente de transcripción.' });
        res.setHeader('Cache-Control', 'no-store');
        return res.json(source);
    } catch (error) {
        return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' });
    }
});

app.post('/api/formats', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'La URL es requerida.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const platform = detectPlatform(url);
    const providerOption = Number(req.body?.providerOption || 1);
    const selectedProvider = getProviderForOption(platform, providerOption);
    if (!selectedProvider) return res.status(400).json({ error: 'Esta opción no está disponible para este enlace. Prueba otra opción.' });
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
        if (platform === 'youtube') {
            setYoutubeExtractionStatus(diagnosticId, { status: 'starting', providers: {}, tickAt: Date.now() });
        }
        const extractionStartedAt = Date.now();
        const data = await getInfo(url, platform, true, analysisController.signal, diagnosticId, selectedProvider);
        const providerContext = providerContextByData.get(data) || null;
        if (providerContext) providerContext.diagnosticId = diagnosticId;
        const extractionProvider = providerContext?.providerName || data.extractionProvider || null;
        if (typeof extractionProvider === 'string' && /^[a-z0-9-]{2,40}$/i.test(extractionProvider)) {
            res.setHeader('X-Extraction-Provider', extractionProvider);
        }
        const analysisJob = platform === 'youtube'
            ? startGenDownloadAnalysis(url, diagnosticId, providerContext)
            : null;
        if (platform === 'youtube' && !analysisJob) {
            setYoutubeExtractionStatus(diagnosticId, {
                status: 'completed', winner: providerContext?.providerName || 'yt-dlp',
                tickAt: Date.now(), elapsedMs: Date.now() - extractionStartedAt
            });
        }

        // Los tokens de vídeo solo autorizan la selección y no exponen datos del extractor.
        // Para audio GenDownload, el token AES-GCM puede transportar la URL firmada
        // cifrada junto con la identidad exacta de la pista: el navegador nunca recibe
        // esa URL en claro y la descarga no necesita repetir la extracción normal.
        // Las URLs secuenciales de vídeo siguen reservadas para la descarga seleccionada.
        if ((!Array.isArray(data.formats) || data.formats.length === 0) && (!Array.isArray(data.audioFormats) || data.audioFormats.length === 0)) {
            const error = new Error(data.notice || 'El extractor terminó sin devolver calidades descargables.');
            error.code = platform === 'youtube'
                ? 'PRIMARY_PROVIDER_FAILED'
                : (data.extractionStatus === 'bot_challenge'
                    ? 'AUTH_OR_BOT_CHALLENGE'
                    : (data.extractionStatus === 'timeout' ? 'EXTRACTOR_TIMEOUT' : 'NO_FORMATS'));
            throw error;
        }
        console.info('[formats success]', JSON.stringify({ diagnosticId, platform, count: data.formats.length }));
        const internalFormats = data.mediaType === 'image'
            ? []
            : getSelectableVideoFormats(data.formats);
        // El catálogo general solo enumera archivos muxed verificados. Si no
        // existe ninguno, las opciones de categoría pueden apuntar al último
        // recurso split-track, pero nunca se presenta como archivo muxed.
        const selectablePublicFormats = internalFormats
            .map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, diagnosticId, extractionProvider));
        const publicFormats = data.mediaType === 'image'
            ? data.formats.map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, diagnosticId, extractionProvider))
            : internalFormats.filter(isAdvertisableVideoFormat)
                .map(format => toPublicFormat(format, data.duration, url, analysisJob?.publicTokens, diagnosticId, extractionProvider));
        const publicData = {
            ...data,
            extractionProvider: undefined,
            // El catálogo general nunca presenta pistas separadas como muxed.
            formats: publicFormats,
            downloadOptions: buildPublicDownloadOptions(
                internalFormats, selectablePublicFormats, data.formats, platform
            ),
            audioFormats: deduplicateAudioFormats(data.audioFormats).map(format => {
                const providerAudioFormat = providerContext?.providerAudioFormats?.find(item =>
                    String(item.formatId) === String(format.formatId)
                ) || null;
                return toPublicAudioFormat(format, url, providerAudioFormat, data.title, selectedProvider, diagnosticId);
            }),
            ...(data.mediaType !== 'image' && (data.formats.length || (data.audioFormats || []).length)
                ? { transcriptionSource: toPublicTranscriptionSource(url) } : {})

        };
        const providerOptions = providerOption === 2 && selectedProvider === 'gendownload'
            ? (providerContext?.providerFormats || []).map(providerFormat => {
                const internalFormat = data.formats.find(format =>
                    String(format.formatId) === String(providerFormat.formatId)
                );
                if (!internalFormat || providerFormat.rawType !== 'video' ||
                    !isAllowedGenDownloadStreamUrl(providerFormat.url)) return null;
                // A GenDownload video-only stream is a valid original option. It
                // must remain selectable and be clearly marked as silent, not
                // discarded just because a muxed variant also exists.
                const label = String(providerFormat.label || internalFormat.quality || '').trim().slice(0, 80);
                if (!label) return null;
                const raw = providerFormat.rawMetadata && typeof providerFormat.rawMetadata === 'object'
                    ? providerFormat.rawMetadata : {};
                const ext = String(providerFormat.ext || internalFormat.ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
                const width = Number(providerFormat.width || internalFormat.width || 0) || 0;
                const height = Number(providerFormat.height || internalFormat.height || 0) || 0;
                const fps = Number(providerFormat.fps || internalFormat.fps || 0) || 0;
                const bitrateKbps = Number(providerFormat.bitrateKbps || internalFormat.bitrateKbps || 0) || 0;
                const videoCodec = String(raw.vcodec || raw.videoCodec || raw.video_codec ||
                    internalFormat.vcodec || internalFormat.videoCodec || '').trim().slice(0, 40);
                const audioCodec = String(raw.acodec || raw.audioCodec || raw.audio_codec ||
                    internalFormat.acodec || internalFormat.audioCodec || '').trim().slice(0, 40);
                const hasAudio = typeof internalFormat.hasAudio === 'boolean'
                    ? internalFormat.hasAudio
                    : (audioCodec ? audioCodec.toLowerCase() !== 'none' : null);
                const audioBitrateKbps = Number(raw.abr || raw.audioBitrateKbps || raw.audio_bitrate_kbps || 0) || 0;
                const totalBitrateKbps = Number(raw.tbr || raw.totalBitrateKbps || raw.total_bitrate_kbps || 0) || 0;
                const sampleRateHz = Number(raw.asr || raw.sampleRateHz || raw.sample_rate_hz || 0) || 0;
                const audioChannels = Number(raw.audioChannels || raw.audio_channels || raw.channels || 0) || 0;
                const dynamicRange = String(raw.dynamicRange || raw.dynamic_range || raw.dynamic_range_name || '').trim().slice(0, 32);
                const formatNote = String(raw.formatNote || raw.format_note || raw.note || '').trim().slice(0, 60);
                const filesize = Number(providerFormat.filesize || internalFormat.filesize || 0) || 0;
                const technicalExtraLabels = [
                    ['profile', 'Perfil'], ['level', 'Nivel'], ['pix_fmt', 'Pixel'],
                    ['pixel_format', 'Pixel'], ['pixelFormat', 'Pixel'],
                    ['color_space', 'Color'], ['colorspace', 'Color'],
                    ['dynamic_range', 'Rango'], ['dynamicRange', 'Rango'],
                    ['container', 'Contenedor'], ['protocol', 'Protocolo'],
                    ['format_note', 'Nota'], ['formatNote', 'Nota'], ['note', 'Nota']
                ];
                const technicalExtras = [...new Map(technicalExtraLabels
                    .map(([key, title]) => {
                        const value = raw[key];
                        if (!['string', 'number'].includes(typeof value) || !String(value).trim()) return null;
                        return [key, title + ': ' + String(value).trim().slice(0, 48)];
                    })
                    .filter(Boolean)).values()];
                // Hash only the provider's immutable original metadata. Remote
                // FFprobe enrichment can update normalized width/height later;
                // it must not invalidate an otherwise exact selection token.
                const rawFingerprint = audioFormatFingerprint({ label, ext, rawMetadata: raw });
                const permissionExpiresAt = getTemporaryPermissionExpiresAt(Date.now(), PUBLIC_FORMAT_PERMISSION_TTL_MS);
                const formatToken = createSelectionToken({
                    type: 'video', sourceUrl: url, formatId: String(providerFormat.formatId),
                    diagnosticId, providerName: 'gendownload',
                    selectionMode: 'provider-format', category: 'provider', height: 0,
                    qualityHeight: 0, qualityClass: 'provider',
                    rawLabel: label, rawExt: ext, rawType: 'video', rawFingerprint,
                    expiresAt: permissionExpiresAt
                }, getSelectionTokenSecret());
                return {
                    formatId: formatToken, label, quality: label,
                    ...(ext ? { ext } : {}),
                    ...(width > 0 ? { width } : {}),
                    ...(height > 0 ? { height } : {}),
                    ...(fps > 0 ? { fps } : {}),
                    ...(bitrateKbps > 0 ? { bitrateKbps } : {}),
                    ...(videoCodec ? { videoCodec } : {}),
                    ...(audioCodec ? { audioCodec } : {}),
                    ...(hasAudio !== null ? { hasAudio } : {}),
                    ...(audioBitrateKbps > 0 ? { audioBitrateKbps } : {}),
                    ...(totalBitrateKbps > 0 ? { totalBitrateKbps } : {}),
                    ...(sampleRateHz > 0 ? { sampleRateHz } : {}),
                    ...(audioChannels > 0 ? { audioChannels } : {}),
                    ...(dynamicRange ? { dynamicRange } : {}),
                    ...(formatNote ? { formatNote } : {}),
                    ...(technicalExtras.length ? { technicalExtras } : {}),
                    ...(filesize > 0 ? { filesize } : {}),
                    rawFingerprint,
                    permissionExpiresAt,
                    providerUrlExpiresAt: providerFormat.providerUrlExpiresAt || null
                };
            }).filter(Boolean)
            : [];
        res.json({
            ...publicData,
            ...(providerOption === 2 && selectedProvider === 'gendownload'
                ? {
                    providerOptions,
                    ...(!providerOptions.length
                        ? { notice: 'Esta opción no entregó enlaces de descarga. Por favor, prueba otra opción.' }
                        : {})
                }
                : {}),
            diagnosticId, providerOption,
            ...(analysisJob ? { analysisId: diagnosticId, metadataVerificationPending: true } : {})
        });
    } catch (error) {
        const detail = String(error?.stderr || error?.message || error || '');
        console.error('[formats failed]', JSON.stringify({
            diagnosticId, platform, host, name: error?.name, code: error?.code,
            message: String(error?.message || error).slice(0, 500),
            detail: detail.slice(0, 1600)
        }));
        const publicError = selectedProvider
            ? { error: 'Esta opción no entregó enlaces de descarga. Por favor, prueba otra opción.' }
            : buildPublicError(platform, detail + ' ' + String(error?.code || ''));
        res.status(502).json({ ...publicError, platform, diagnosticId });
    }
});

function validHeight(value) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= 4320;
}

async function downloadWithHeight(url, platform, selected, outputTemplate, signal = undefined) {
    const height = Number(selected.height);
    const formatId = String(selected.formatId || '');
    if (!Number.isInteger(height) || height < 0 || (height === 0 && !formatId)) throw new Error('La opción seleccionada no es válida. Vuelve a analizar el enlace.');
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
        selectors.push(formatId + '+bestaudio');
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
// La entrega directa solo se habilita para archivos progresivos completos con
// URL HTTPS y sin cabeceras, cookies ni manifiestos que el navegador no pueda reproducir.
async function getBrowserDirectDecision(_url, _platform, selected, _signal, info) {
    const context = providerContextByData.get(info);
    if (!context || !selected) return { url: null, reason: 'provider_context_missing' };

    if (context.providerName === 'gendownload') {
        const providerFormat = context.providerFormats?.find(item =>
            String(item.formatId) === String(selected.formatId)
        );
        if (!providerFormat) return { url: null, reason: 'gendownload_format_not_found' };
        // The selected provider entry is explicitly a video stream. Audio is
        // optional here: a silent file is still a valid video download.
        if (!isAllowedGenDownloadStreamUrl(providerFormat.url)) return { url: null, reason: 'gendownload_host_not_allowed' };
        try { await assertPublicHttpsUrl(providerFormat.url); }
        catch { return { url: null, reason: 'gendownload_destination_not_public' }; }
        // GenDownload's /api/stream endpoint is sequential and has not proven
        // reliable as a browser navigation (the provider returned HTTP 502).
        // Keep it on the validated server-transfer path instead of redirecting
        // users to a stream URL that may stall or fail after the redirect.
        try {
            const streamPath = new URL(providerFormat.url).pathname;
            if (streamPath === '/api/stream' || streamPath === '/api/stream/') {
                return { url: null, reason: 'sequential_stream_endpoint_requires_server_delivery' };
            }
        } catch { return { url: null, reason: 'invalid_gendownload_stream_url' }; }
        if (!/^(mp4|m4v|webm|mov)$/i.test(String(providerFormat.ext || ''))) return { url: null, reason: 'unsupported_container' };
        return { url: providerFormat.url, reason: 'eligible_gendownload_stream' };
    }

    if (context.providerName === 'yt-dlp') {
        const rawFormats = Array.from(context.rawFormatsById?.values() || []);
        if (!rawFormats.length) return { url: null, reason: 'yt_dlp_raw_formats_missing' };
        // Direct delivery is permitted only for the exact analyzed winner.
        // If that identity is segmented or needs private headers, use the
        // server-side exact-format path; never substitute another same-height ID.
        const decision = getBestProgressiveDirectFormat(rawFormats, selected);
        if (!decision.url) return decision;
        let parsed;
        try { parsed = await assertPublicHttpsUrl(decision.url); }
        catch { return { url: null, reason: 'yt_dlp_destination_not_public' }; }
        if (!isAllowedGenDownloadMediaHost(parsed.hostname)) {
            return { url: null, reason: 'yt_dlp_media_host_not_allowlisted' };
        }
        return decision;
    }
    return { url: null, reason: 'unsupported_provider:' + String(context.providerName || 'unknown') };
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
            const connectTimeout = createTimeoutSignal(signal, 120000);
            let response;
            try {
                response = await fetch(current, {
                    redirect: 'manual', signal: connectTimeout.signal,
                    headers: {
                        'User-Agent': GENDOWNLOAD_STREAM_USER_AGENT,
                        Accept: '*/*',
                        'Accept-Encoding': 'identity',
                        Range: 'bytes=' + offset + '-'
                    }
                });
            } finally {
                connectTimeout.cleanup();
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

async function downloadGenDownloadAudio(url, destination, signal, options = {}) {
    if (!isAllowedGenDownloadStreamUrl(url)) {
        throw new Error('El enlace de audio del proveedor no superó la validación.');
    }
    const startedAt = Date.now();
    const timeout = createTimeoutSignal(signal, 4 * 60 * 1000);
    try {
        await assertPublicHttpsUrl(url);
        const opened = openGenDownloadAudioStream(url, timeout.signal, event => {
            console.warn('[provider audio stream retry]', JSON.stringify({
                provider: 'gendownload', platform: options.platform || null,
                formatId: options.formatId || null, attempt: event.attempt,
                bytesReceived: event.bytesReceived, errorType: event.errorType
            }));
        });
        await pipelineAsync(opened.stream, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }), {
            signal: timeout.signal
        });
        const stat = await fs.promises.lstat(destination);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > 250 * 1024 * 1024) {
            throw new Error('El archivo de audio recibido está vacío o supera el límite permitido.');
        }
        console.info('[provider audio received]', JSON.stringify({
            provider: 'gendownload', platform: options.platform || null,
            formatId: options.formatId || null, sourceHost: opened.sourceHost,
            bytes: stat.size, elapsedMs: Date.now() - startedAt
        }));
        return { bytes: stat.size, sourceHost: opened.sourceHost, elapsedMs: Date.now() - startedAt };
    } catch (error) {
        await fs.promises.rm(destination, { force: true }).catch(() => {});
        console.warn('[provider audio transfer failed]', JSON.stringify({
            provider: 'gendownload', platform: options.platform || null,
            formatId: options.formatId || null,
            sourceHost: (() => { try { return new URL(url).hostname; } catch { return null; } })(),
            status: Number.isInteger(error?.status) ? error.status : null,
            code: error?.code || error?.name || 'GENDOWNLOAD_AUDIO_TRANSFER_FAILED',
            elapsedMs: Date.now() - startedAt,
            message: String(error?.message || error).slice(0, 240)
        }));
        throw error;
    } finally {
        timeout.cleanup();
    }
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
        'User-Agent': GENDOWNLOAD_STREAM_USER_AGENT,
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
            error.status = status;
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
    const token = String(formatToken || '');
    const independentSource = publicTranscriptionSourceTokens.get(token);
    const audioSelection = readSelectionToken(token, getSelectionTokenSecret(), 'audio');
    const tokenEntry = independentSource || audioSelection;
    if (!tokenEntry || tokenEntry.expiresAt <= Date.now()) throw new Error('La selección de audio caducó.');
    const url = tokenEntry.sourceUrl;
    await assertPublicHttpUrl(url);
    const platform = detectPlatform(url);
    const timeout = createTimeoutSignal(undefined, 12 * 60 * 1000);
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediagrab-transcription-source-'));
    const startedAt = Date.now();
    try {
        // Transcription must obtain media independently of GenDownload/Cobalt direct
        // URLs. Provider-generated IDs are translated to yt-dlp's best audio selector;
        // native yt-dlp IDs keep the exact audio format chosen by the user.
        const formatSelector = independentSource
            ? 'bestaudio/best'
            : getTranscriptionFormatSelector(tokenEntry.formatId);
        const outputTemplate = path.join(tempDir, 'source.%(ext)s');
        const base = buildBaseArgs(platform);
        const args = [...cookieFileArgs(platform), '--no-warnings', '--no-playlist', '--no-part', '--no-overwrites',
            ...(platform === 'youtube' ? ['--verbose'] : []),
            '--retries', '2', '--fragment-retries', '2', '--socket-timeout', '15',
            '--format', formatSelector, '--output', outputTemplate,
            ...(base.jsRuntimes ? ['--js-runtimes', base.jsRuntimes] : []),
            ...(base.extractorArgs ? ['--extractor-args', base.extractorArgs] : []),
            ...(base.userAgent ? ['--user-agent', base.userAgent] : []), '--', url];

        const sourceSlot = await ytDlpExtractionSemaphore.acquire(timeout.signal, stats => {
            console.info('[transcription source queued]', JSON.stringify({ provider: 'yt-dlp', platform, ...stats }));
        });
        try {
            const extractorStats = ytDlpExtractionSemaphore.getStats();
            console.info('[transcription source started]', JSON.stringify({
                provider: 'yt-dlp', platform, formatSelector,
                waitMs: sourceSlot.waitMs, active: extractorStats.active,
                queued: extractorStats.queued, limit: extractorStats.limit
            }));
            await runBinary(args, {
                timeoutMs: 12 * 60 * 1000, signal: timeout.signal, redactStderr: true
            });
        } finally {
            sourceSlot.release();
        }

        const candidates = await Promise.all((await fs.promises.readdir(tempDir)).map(async name => {
            if (name.endsWith('.part') || name.endsWith('.ytdl')) return null;
            const filePath = path.join(tempDir, name);
            const stat = await fs.promises.stat(filePath).catch(() => null);
            return stat?.isFile() ? { path: filePath, stat } : null;
        }));
        const downloaded = candidates.find(Boolean);
        if (!downloaded || !downloaded.stat.size || downloaded.stat.size > 250 * 1024 * 1024) {
            throw new Error('La pista supera el tamaño máximo permitido o está vacía.');
        }
        const probe = await probeMedia(downloaded.path);
        if (!probe.audio) throw new Error('La opción seleccionada no contiene una pista de audio.');
        const ext = path.extname(downloaded.path).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
        console.info('[transcription source ready]', JSON.stringify({
            provider: 'yt-dlp', platform, ext, bytes: downloaded.stat.size,
            elapsedMs: Date.now() - startedAt
        }));
        return { path: downloaded.path, filename: 'audio.' + ext, subtitleSourceUrl: url };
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
    const tokenEntry = readSelectionToken(token, getSelectionTokenSecret(), 'audio');
    if (!url || !tokenEntry || tokenEntry.sourceUrl !== url) {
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
        // GenDownload: la selección cifrada ya conserva el enlace firmado obtenido
        // durante /api/formats. No volver a extraer metadatos para una descarga normal.
        // Solo se consulta de nuevo al proveedor si ese enlace fue rechazado/caducó.
        const hasStoredGenDownloadSource = tokenEntry.providerName === 'gendownload' &&
            typeof tokenEntry.providerUrl === 'string' &&
            isAllowedGenDownloadStreamUrl(tokenEntry.providerUrl) &&
            tokenEntry.audioMetadata && typeof tokenEntry.audioMetadata === 'object';
        let info, selected;
        if (hasStoredGenDownloadSource) {
            selected = {
                formatId: tokenEntry.formatId,
                ...tokenEntry.audioMetadata
            };
            info = { title: tokenEntry.title || 'audio' };
        } else {
            info = await getInfo(url, platform, true, controller.signal, tokenEntry.diagnosticId, tokenEntry.providerName || getPlatformProviderPolicy(platform).primary);
            const availableAudioFormats = deduplicateAudioFormats(info.audioFormats);
            selected = availableAudioFormats.find(f => String(f.formatId) === tokenEntry.formatId) ||
                availableAudioFormats.find(f => audioFormatFingerprint(f) === tokenEntry.fingerprint);
        }
        if (!selected || !/^[A-Za-z0-9_.-]{1,200}$/.test(String(selected.formatId || ''))) throw new Error('La pista seleccionada ya no está disponible. Analiza el enlace otra vez.');
        const audioProvider = hasStoredGenDownloadSource || String(selected.formatId).startsWith('gendownload-audio-') ? 'gendownload' : 'yt-dlp';
        res.setHeader('X-Audio-Provider', audioProvider);
        const ext = String(selected.ext || '').match(/^[a-z0-9]{1,8}$/i)?.[0] || 'bin';
        const sourcePath = path.join(tempDir, 'source.' + ext), outputPath = path.join(tempDir, 'audio.mp3');
        if (String(selected.formatId).startsWith('gendownload-audio-')) {
            let providerFormat = hasStoredGenDownloadSource
                ? { ...selected, url: tokenEntry.providerUrl }
                : providerContextByData.get(info)?.providerAudioFormats?.find(f => f.formatId === selected.formatId);
            if (!providerFormat || !isAllowedGenDownloadStreamUrl(providerFormat.url)) throw new Error('El enlace de audio del proveedor caducó. Analiza el vídeo de nuevo.');
            const downloadSelectedTrack = () => downloadGenDownloadAudio(providerFormat.url, sourcePath, controller.signal, {
                platform, formatId: selected.formatId
            });
            let result;
            try {
                const outcome = await downloadGenDownloadAudioWithRefresh({
                    platform, selected, initialFormat: providerFormat,
                    download: format => downloadGenDownloadAudio(format.url, sourcePath, controller.signal, {
                        platform, formatId: selected.formatId
                    }),
                    refresh: async () => {
                        const refreshed = await getGenDownloadInfo(url, platform, controller.signal, {
                            timeoutMs: 60000, diagnosticId: info?.diagnosticId
                        });
                        if (!refreshed?.data || !Array.isArray(refreshed.providerAudioFormats)) {
                            throw new Error('GenDownload no devolvió pistas de audio válidas al renovar el enlace firmado.');
                        }
                        return refreshed;
                    },
                    isAllowed: isAllowedGenDownloadStreamUrl,
                    canRetry: () => !controller.signal.aborted && !clientDisconnected,
                    onRefreshStart: primaryError => console.warn('[youtube GenDownload audio signed URL refresh]', JSON.stringify({
                        formatId: selected.formatId,
                        status: Number.isInteger(primaryError?.status) ? primaryError.status : null,
                        reason: primaryError?.code || primaryError?.name || 'signed_url_rejected'
                    })),
                    onRefreshed: async (_refreshedExternal, refreshedCandidate) => {
                        providerFormat = refreshedCandidate;
                        await fs.promises.rm(sourcePath, { force: true }).catch(() => {});
                    }
                });
                result = outcome.result;
                providerFormat = outcome.format;
                if (outcome.refreshed) console.info('[youtube GenDownload audio signed URL refresh success]', JSON.stringify({
                    formatId: selected.formatId, sourceHost: result.sourceHost,
                    bytes: result.bytes, elapsedMs: result.elapsedMs
                }));
            } catch (refreshError) {
                console.warn('[GenDownload audio download failed]', JSON.stringify({
                    platform, formatId: selected.formatId,
                    code: refreshError?.code || refreshError?.name || 'audio_download_failed',
                    status: Number.isInteger(refreshError?.status) ? refreshError.status : null,
                    message: String(refreshError?.message || refreshError).slice(0, 220)
                }));
                throw refreshError;
            }
            console.info('[audio provider download]', JSON.stringify({
                provider: 'gendownload', platform, ext: selected.ext || null,
                bytes: result.bytes, sourceHost: result.sourceHost
            }));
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
                    const refreshed = await getInfo(url, platform, true, controller.signal, tokenEntry.diagnosticId, tokenEntry.providerName || getPlatformProviderPolicy(platform).primary);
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
    const requestedCategory = String(req.body?.category || '');
    let requestedFormatId = '';
    let requestedTokenEntry = null;
    if (!requestedPublicFormatId) {
        return res.status(400).json({ error: 'Selecciona una de las calidades ganadoras disponibles en el análisis.' });
    }
    const tokenEntry = readSelectionToken(requestedPublicFormatId, getSelectionTokenSecret(), 'video');
    if (!tokenEntry || tokenEntry.sourceUrl !== url ||
        tokenEntry.category !== requestedCategory || Number(tokenEntry.height) !== height) {
        return res.status(400).json({ error: 'La selección de calidad caducó o no coincide con la opción elegida. Analiza el enlace otra vez.' });
    }
    const isProviderFormatSelection = tokenEntry.selectionMode === 'provider-format' &&
        tokenEntry.providerName === 'gendownload' && tokenEntry.category === 'provider' &&
        requestedCategory === 'provider' && height === 0;
    requestedFormatId = tokenEntry.formatId;
    requestedTokenEntry = tokenEntry;

    if (!url) return res.status(400).json({ error: 'URL no válida.' });
    try { await assertPublicHttpUrl(url); }
    catch (error) { return res.status(400).json({ error: error.message || 'El enlace debe apuntar a un servidor público.' }); }
    const tokenHasPartialDimension = height === 0 && Number(requestedTokenEntry?.qualityHeight || 0) >= 144;
    const tokenHasTextQuality = height === 0 && (
        ['standard', 'hd', 'twoK', 'unverified'].includes(String(requestedTokenEntry?.qualityClass || '')) ||
        isProviderFormatSelection
    );
    const tokenIsNullQuality = requestedCategory === 'null' && Number(requestedTokenEntry?.qualityHeight || 0) === 0;
    if (!validHeight(height) && !tokenHasPartialDimension && !tokenHasTextQuality && !tokenIsNullQuality) return res.status(400).json({ error: 'Calidad no válida. Vuelve a analizar el vídeo.' });
    if (requestedFormatId && !/^[\w.-]{1,200}$/.test(requestedFormatId)) {
        return res.status(400).json({ error: 'La pista seleccionada no es válida. Vuelve a analizar el vídeo.' });
    }

    const platform = detectPlatform(url);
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
        const info = await getInfo(url, platform, true, downloadAbortController.signal, requestedTokenEntry?.diagnosticId, requestedTokenEntry?.providerName || getPlatformProviderPolicy(platform).primary);
        // GenDownload YouTube requiere FFprobe sobre una extracción desechable porque
        // sus enlaces /api/stream son secuenciales. Reaplicamos únicamente la evidencia
        // ya verificada al nuevo extracto de descarga, sin reutilizar ni consumir URLs.
        const analysisJob = requestedTokenEntry?.diagnosticId
            ? genDownloadAnalysisJobs.get(String(requestedTokenEntry.diagnosticId))
            : null;
        const currentProvider = providerContextByData.get(info)?.providerName || info.extractionProvider || '';
        if (platform === 'youtube' && currentProvider === 'gendownload' &&
            analysisJob?.url === url && analysisJob.cacheEntry?.providerName === 'gendownload') {
            const verifiedById = new Map((analysisJob.cacheEntry.data.formats || [])
                .filter(format => format.metadataVerified === true)
                .map(format => [String(format.formatId), format]));
            let attached = 0;
            info.formats = (info.formats || []).map(format => {
                const verified = verifiedById.get(String(format.formatId));
                if (!verified) return format;
                const sameQuality = !verified.quality || !format.quality ||
                    String(verified.quality).trim().toLowerCase() === String(format.quality).trim().toLowerCase();
                const sameExt = !verified.ext || !format.ext ||
                    String(verified.ext).trim().toLowerCase() === String(format.ext).trim().toLowerCase();
                if (!sameQuality || !sameExt) return format;
                attached++;
                return {
                    ...format,
                    width: Number(verified.width), height: Number(verified.height),
                    detectedWidth: Number(verified.detectedWidth || verified.width),
                    detectedHeight: Number(verified.detectedHeight || verified.height),
                    hasAudio: verified.hasAudio === true,
                    acodec: verified.hasAudio === true ? format.acodec : 'none',
                    probeAudioAvailable: verified.hasAudio === true,
                    qualityUnverified: false, metadataVerified: true,
                    metadataVerificationPending: false
                };
            });
            console.info('[download verified format metadata attached]', JSON.stringify({
                diagnosticId: requestedTokenEntry.diagnosticId, attached,
                provider: 'gendownload', verifiedFormats: verifiedById.size
            }));
        }
        // La calidad elegida es una identidad de formato, no solo una etiqueta
        // "720p". Si el formato ya no existe, no sustituirlo por otra pista ni
        // combinar audio/vídeo de resoluciones distintas de forma silenciosa.
        // Una calidad anunciada es un compromiso: resolver únicamente la pista
        // exacta seleccionada; nunca sustituirla por una resolución inferior.
        // Si el usuario eligió una pista mientras FFprobe aún no había terminado,
        // el análisis puede finalizar justo antes de que llegue esta petición. El ID
        // opaco sigue identificando la misma pista: no rechazarla por ese cambio de estado.
        let selected;
        if (isProviderFormatSelection) {
            const currentProviderContext = providerContextByData.get(info);
            const currentProviderFormat = currentProviderContext?.providerFormats?.find(item =>
                String(item.formatId) === requestedFormatId
            );
            selected = (info.formats || []).find(format =>
                String(format.formatId) === requestedFormatId
            ) || null;
            const currentLabel = String(currentProviderFormat?.label || selected?.quality || '').trim().slice(0, 80);
            const currentExt = String(currentProviderFormat?.ext || selected?.ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
            const currentRaw = currentProviderFormat?.rawMetadata && typeof currentProviderFormat.rawMetadata === 'object'
                ? currentProviderFormat.rawMetadata : {};
            const currentFingerprint = audioFormatFingerprint({
                label: currentLabel, ext: currentExt,
                width: Number(currentProviderFormat?.width || selected?.width || 0) || 0,
                height: Number(currentProviderFormat?.height || selected?.height || 0) || 0,
                fps: Number(currentProviderFormat?.fps || selected?.fps || 0) || 0,
                bitrateKbps: Number(currentProviderFormat?.bitrateKbps || selected?.bitrateKbps || 0) || 0,
                videoCodec: String(currentRaw.vcodec || currentRaw.videoCodec || currentRaw.video_codec || selected?.vcodec || selected?.videoCodec || '').trim().slice(0, 40),
                audioCodec: String(currentRaw.acodec || currentRaw.audioCodec || currentRaw.audio_codec || selected?.acodec || selected?.audioCodec || '').trim().slice(0, 40),
                hasAudio: typeof selected?.hasAudio === 'boolean' ? selected.hasAudio : null,
                audioBitrateKbps: Number(currentRaw.abr || currentRaw.audioBitrateKbps || currentRaw.audio_bitrate_kbps || 0) || 0,
                totalBitrateKbps: Number(currentRaw.tbr || currentRaw.totalBitrateKbps || currentRaw.total_bitrate_kbps || 0) || 0,
                sampleRateHz: Number(currentRaw.asr || currentRaw.sampleRateHz || currentRaw.sample_rate_hz || 0) || 0,
                audioChannels: Number(currentRaw.audioChannels || currentRaw.audio_channels || currentRaw.channels || 0) || 0,
                dynamicRange: String(currentRaw.dynamicRange || currentRaw.dynamic_range || currentRaw.dynamic_range_name || '').trim().slice(0, 32),
                formatNote: String(currentRaw.formatNote || currentRaw.format_note || currentRaw.note || '').trim().slice(0, 60),
                rawMetadata: currentRaw
            });
            if (currentProviderContext?.providerName !== 'gendownload' ||
                !currentProviderFormat || currentProviderFormat.rawType !== 'video' ||
                !isAllowedGenDownloadStreamUrl(currentProviderFormat.url) ||
                currentLabel !== String(requestedTokenEntry.rawLabel || '') ||
                currentExt !== String(requestedTokenEntry.rawExt || '') ||
                currentFingerprint !== String(requestedTokenEntry.rawFingerprint || '')) {
                return res.status(409).json({ error: 'El formato original de GenDownload cambió o ya no está disponible. Analiza el enlace otra vez.' });
            }
            if (!selected) {
                return res.status(409).json({ error: 'El formato elegido ya no está disponible. No se sustituirá por otro.' });
            }
            selected.providerRawSelection = true;
            // Opción 2 preserves the exact original video stream, including
            // intentionally muted/video-only formats. Never auto-merge a
            // different audio track into the provider's selected raw option.
            selected.providerRawCanMerge = false;
            selected.qualityClass = 'provider';
            selected.qualityLabel = String(requestedTokenEntry.rawLabel || '');
        } else {
            selected = selectExactVideoFormat(info.formats, height, requestedFormatId, platform);
            if (Number(requestedTokenEntry.qualityHeight) !== getQualityHeight(selected) ||
                (requestedTokenEntry.qualityClass && requestedTokenEntry.qualityClass !==
                    (getQualityCategory(selected) || (isNullQualityVideoFormat(selected) ? 'null' : 'unverified')))) {
                return res.status(409).json({ error: 'La resolución de la opción seleccionada cambió. No se sustituirá por otra calidad; vuelve a analizar el enlace.' });
            }
            if (!selected || !isSelectableVideoFormat(selected, info.formats)) {
                throw new Error('La pista seleccionada ya no está disponible o no tiene audio integrado ni una pista separada verificada. Vuelve a analizar el enlace.');
            }
            const matchingCategory = ['null', 'unverified', 'twoK', 'hd', 'standard'].find(category =>
                isFormatInQualityCategory(selected, category, info.formats)
            );
            const categoryToValidate = requestedCategory || matchingCategory || '';
            if (!categoryToValidate || !isFormatInQualityCategory(selected, categoryToValidate, info.formats)) {
                throw new Error('La pista seleccionada ya no pertenece a la categoría elegida o no tiene audio integrado ni una pista separada verificada. Vuelve a analizar el enlace.');
            }
            selected.qualityClass = requestedCategory || getQualityCategory(selected) || 'unverified';
            selected.qualityLabel = getQualityLabel(selected, selected.qualityClass);
        }
        let selectedHeight = getQualityHeight(selected);
        const selectedProvider = String(selected.formatId || '').startsWith('gendownload-') ? 'gendownload' : (String(selected.formatId || '').startsWith('cobalt-direct') ? 'cobalt' : (String(selected.formatId || '').startsWith('tiktok-direct-') ? 'tiktok-web' : 'yt-dlp'));
        res.setHeader('X-Download-Provider', selectedProvider);
        console.log('[download selection]', JSON.stringify({
            platform, requestedHeight: height, selectedHeight,
            requestedFormatId: requestedFormatId || null,
            selectedFormatId: selected.formatId,
            selectedWidth: Number(selected.width || 0),
            selectedBitrateKbps: Number(selected.bitrateKbps || 0),
            selectedVideoBitrateKbps: Number(selected.videoBitrateKbps || 0),
            selectedTotalBitrateKbps: Number(selected.totalBitrateKbps || 0),
            selectedFilesize: Number(selected.filesize || 0),
            exactFormat: Boolean(requestedFormatId),
            extractionProvider: String(selected.formatId || '').startsWith('gendownload-') ? 'gendownload' : (String(selected.formatId || '').startsWith('cobalt-direct') ? 'cobalt' : (String(selected.formatId || '').startsWith('tiktok-direct-') ? 'tiktok-web' : 'yt-dlp'))
        }));

        // Si el proveedor ya ofrece un archivo completo y el enlace es seguro,
        // el navegador lo recibe directamente. Render solo resuelve metadatos y
        // emite una redirección; no consume ancho de banda retransmitiendo el archivo.
        const directDecision = selected.hasAudio === false && selected.canCombineAudio === true && selected.providerRawSelection !== true
            ? { url: null, reason: 'merge_fallback_requires_server_delivery' }
            : await getBrowserDirectDecision(url, platform, selected, downloadAbortController.signal, info);
        const browserDirectUrl = directDecision.url;
        if (browserDirectUrl) {
            const sourceHost = new URL(browserDirectUrl).hostname;
            updateDownloadJob(jobId, {
                status: 'completed', phase: 'descarga directa en el navegador', percent: 100,
                message: 'El proveedor entrega el archivo directamente al navegador. Revisa la carpeta Descargas.'
            });
            res.setHeader('Cache-Control', 'no-store');
            console.info('[provider direct delivery]', JSON.stringify({
                provider: String(selected.formatId || '').startsWith('gendownload-') ? 'gendownload' : 'yt-dlp',
                platform, selectedHeight, sourceHost,
                directFormatId: directDecision.formatId || selected.formatId || null,
                usedAlternateFormat: directDecision.usedAlternateFormat === true,
                elapsedMs: Date.now() - requestStartedAt
            }));
            res.redirect(302, browserDirectUrl);
            return;
        }
        console.info('[provider direct delivery skipped]', JSON.stringify({
            provider: String(selected.formatId || '').startsWith('gendownload-') ? 'gendownload' : 'yt-dlp',
            platform, selectedHeight, reason: directDecision.reason || 'not_eligible',
            candidateReasons: Array.isArray(directDecision.candidateReasons)
                ? directDecision.candidateReasons.slice(0, 12) : undefined
        }));

        // Los archivos muxed pueden ir directamente al navegador. Las pistas
        // separadas solo llegan aquí si no existe ninguna calidad muxed en ningún
        // proveedor; entonces el servidor las combina y valida antes de entregarlas.
        let providerDownloadResult = null;
        if (String(selected.formatId || '').startsWith('cobalt-direct')) {
            throw new Error('La descarga directa de Cobalt está deshabilitada hasta disponer de un host de medios verificable. Se evita entregar un archivo sin inspección.');
        }

        if (String(selected.formatId || '').startsWith('gendownload-')) {
            const providerContext = providerContextByData.get(info);
            // Provider IDs are scoped to this exact fresh extraction. Match by
            // identity rather than reported height: YouTube's background probe
            // verifies dimensions on a disposable extraction and the live signed
            // stream metadata intentionally keeps its unverified height at zero.
            let providerFormat = providerContext?.providerFormats?.find(item =>
                item.formatId === selected.formatId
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
                    /^GENDOWNLOAD_HTTP_(?:404|410|5\d\d)$/.test(String(providerError.code || '')));
            if (!received && refreshableStreamFailure &&
                !downloadAbortController.signal.aborted && !clientDisconnected) {
                try {
                    console.warn('[GenDownload signed URL refresh]', JSON.stringify({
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
                    const refreshedProviderFormats = refreshedExternal.providerFormats;
                    const refreshedCandidate = refreshedProviderFormats.find(item =>
                        String(item.formatId) === String(selected.formatId)
                    );
                    const expectedReportedHeight = Number(providerFormat.providerReportedHeight || providerFormat.height || 0);
                    const refreshedReportedHeight = Number(refreshedCandidate?.providerReportedHeight || refreshedCandidate?.height || 0);
                    const expectedReportedWidth = Number(providerFormat.providerReportedWidth || providerFormat.width || 0);
                    const refreshedReportedWidth = Number(refreshedCandidate?.providerReportedWidth || refreshedCandidate?.width || 0);
                    const sameReportedDimensions =
                        (!expectedReportedHeight || !refreshedReportedHeight || expectedReportedHeight === refreshedReportedHeight) &&
                        (!expectedReportedWidth || !refreshedReportedWidth || expectedReportedWidth === refreshedReportedWidth);
                    const refreshedFormat = refreshedCandidate &&
                        String(refreshedCandidate.label || '').trim().toLowerCase() === String(providerFormat.label || '').trim().toLowerCase() &&
                        String(refreshedCandidate.ext || '').trim().toLowerCase() === String(providerFormat.ext || '').trim().toLowerCase() &&
                        sameReportedDimensions &&
                        isAllowedGenDownloadStreamUrl(refreshedCandidate.url)
                        ? refreshedCandidate : null;
                    console.info('[GenDownload refreshed format match]', JSON.stringify({
                        freshProviderResponseAvailable: Boolean(refreshedExternal),
                        providerFormatCount: refreshedProviderFormats.length,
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
                    received = await downloadGenDownloadVideo(providerFormat.url, providerPath, downloadAbortController.signal,
                        { platform, formatId: selected.formatId, firstByteTimeoutMs: 60000 });
                    const refreshedStat = await fs.promises.lstat(providerPath);
                    if (!refreshedStat.isFile() || refreshedStat.isSymbolicLink() ||
                        refreshedStat.size !== received.bytes || refreshedStat.size <= 0) {
                        throw new Error('El archivo renovado de GenDownload no superó la verificación de almacenamiento.');
                    }
                    console.info('[GenDownload signed URL refresh success]', JSON.stringify({
                        formatId: selected.formatId, sourceHost: received.sourceHost,
                        bytes: received.bytes, transferTimings: received.transferTimings
                    }));
                } catch (refreshError) {
                    providerError = refreshError;
                    console.warn('[GenDownload signed URL refresh failed]', JSON.stringify({
                        formatId: selected.formatId, code: refreshError?.code || refreshError?.name || 'refresh_failed',
                        phase: refreshError?.phase || null, message: String(refreshError?.message || refreshError).slice(0, 220)
                    }));
                }
            }

            if (received) {
                let splitAudioPath = null;
                if (selected.hasAudio === false && selected.canCombineAudio === true && selected.providerRawSelection !== true) {
                    const audioCandidates = (providerContext?.providerAudioFormats || [])
                        .filter(item => item?.url && isAllowedGenDownloadStreamUrl(item.url))
                        .sort((a, b) => Number(b.bitrateKbps || 0) - Number(a.bitrateKbps || 0));
                    const initialAudioFormat = audioCandidates[0];
                    if (!initialAudioFormat) {
                        throw new Error('El proveedor indicó que había audio separado, pero no entregó una pista de audio verificable.');
                    }
                    const audioExt = String(initialAudioFormat.ext || 'm4a').toLowerCase().match(/^[a-z0-9]{1,8}$/)?.[0] || 'm4a';
                    splitAudioPath = path.join(providerDir, id + '-audio.' + audioExt);
                    updateDownloadJob(jobId, {
                        status: 'active', phase: 'descargando pista de audio', percent: 75,
                        message: 'Preparando el audio para combinarlo con el vídeo.'
                    });
                    const audioDownload = await downloadGenDownloadAudioWithRefresh({
                        platform, selected: initialAudioFormat, initialFormat: initialAudioFormat,
                        download: current => downloadGenDownloadAudio(current.url, splitAudioPath, downloadAbortController.signal, {
                            platform, formatId: current.formatId
                        }),
                        refresh: () => getGenDownloadInfo(url, platform, downloadAbortController.signal, {
                            timeoutMs: 60000, diagnosticId: requestedTokenEntry?.diagnosticId || info.diagnosticId
                        }),
                        isAllowed: isAllowedGenDownloadStreamUrl,
                        canRetry: () => !downloadAbortController.signal.aborted && !clientDisconnected,
                        onRefreshStart: error => console.warn('[video split audio URL refresh]', JSON.stringify({
                            platform, formatId: initialAudioFormat.formatId,
                            code: error?.code || error?.status || error?.name || 'refreshable_error'
                        }))
                    });
                    console.info('[video split audio received]', JSON.stringify({
                        platform, formatId: audioDownload.format.formatId,
                        bytes: audioDownload.result.bytes, refreshed: audioDownload.refreshed
                    }));
                }
                providerDownloadResult = { outputDir:providerDir, route:'gendownload-secure-server-download',
                    selector:String(selected.formatId), splitAudioPath, elapsedMs:Date.now()-requestStartedAt };
                console.info('[provider video received]', JSON.stringify({
                    provider:'gendownload', platform, ext:extension, bytes:received.bytes, sourceHost:received.sourceHost,
                    contentType:received.contentType, declaredSize:received.declaredSize, contentRange:received.contentRange,
                    providerFilename:received.providerFilename, etag:received.etag, lastModified:received.lastModified,
                    transferTimings: received.transferTimings
                }));
            } else {
                // YouTube no tiene proveedor secundario: si falla el stream de GenDownload,
                // se devuelve el error sin intentar una extracción alternativa con yt-dlp.
                throw providerError;
            }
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
        let audioFile = inspected.find(file => file.audio && !file.video);

        // Para formatos originales cuyo proveedor no informó si el audio venía
        // integrado, FFprobe decide primero. Solo si confirma que falta audio y
        // no hay otra opción muxed se descarga la pista separada del mismo resultado.
        if (!videoFile.audio && !audioFile &&
            selected.providerRawCanMerge === true && selected.canCombineAudio === true) {
            const providerContext = providerContextByData.get(info);
            const audioCandidates = (providerContext?.providerAudioFormats || [])
                .filter(item => item?.url && isAllowedGenDownloadStreamUrl(item.url))
                .sort((a, b) => Number(b.bitrateKbps || 0) - Number(a.bitrateKbps || 0));
            const initialAudioFormat = audioCandidates[0];
            if (!initialAudioFormat) {
                throw new Error('GenDownload no entregó una pista de audio separada verificable para completar este formato.');
            }
            const audioExt = String(initialAudioFormat.ext || 'm4a').toLowerCase().match(/^[a-z0-9]{1,8}$/)?.[0] || 'm4a';
            const audioPath = path.join(downloadResult.outputDir, id + '-audio.' + audioExt);
            const audioDownload = await downloadGenDownloadAudioWithRefresh({
                platform, selected: initialAudioFormat, initialFormat: initialAudioFormat,
                download: current => downloadGenDownloadAudio(current.url, audioPath, downloadAbortController.signal, {
                    platform, formatId: current.formatId
                }),
                refresh: () => getGenDownloadInfo(url, platform, downloadAbortController.signal, {
                    timeoutMs: 60000, diagnosticId: requestedTokenEntry?.diagnosticId || info.diagnosticId
                }),
                isAllowed: isAllowedGenDownloadStreamUrl,
                canRetry: () => !downloadAbortController.signal.aborted && !clientDisconnected,
                onRefreshStart: error => console.warn('[video split audio URL refresh]', JSON.stringify({
                    platform, formatId: initialAudioFormat.formatId,
                    code: error?.code || error?.status || error?.name || 'refreshable_error'
                }))
            });
            const audioFacts = await probeMedia(audioPath, {
                timeoutMs: 20000, signal: downloadAbortController.signal,
                operation: 'provider-raw-audio-validation'
            });
            if (!audioFacts.audio || audioFacts.video) {
                throw new Error('La pista separada de GenDownload no superó la validación de audio.');
            }
            audioFile = { ...audioFacts, path: audioPath, bytes: audioDownload.result.bytes };
            inspected.push(audioFile);
            console.info('[provider raw split audio received]', JSON.stringify({
                platform, formatId: audioDownload.format.formatId,
                bytes: audioDownload.result.bytes, refreshed: audioDownload.refreshed
            }));
        }

        let finalPath;
        let finalProbe;
        let agentDecision = 'archivo_original_passthrough_sin_conversion';
        if (videoFile.audio || selected.providerRawSelection === true) {
            // Opción 2 conserva el archivo original aunque sea silencioso. El
            // usuario eligió el formato exacto de GenDownload, no un mux automático.
            // El probe inicial confirma vídeo y determina si trae audio realmente.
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
            if ((selected.hasAudio !== false && selected.providerRawCanMerge !== true) ||
                selected.canCombineAudio !== true || !audioFile) {
                throw new Error('No existe una pista de audio separada verificable para la calidad seleccionada.');
            }
            updateDownloadJob(jobId, {
                status: 'active', phase: 'combinando audio y vídeo', percent: 90,
                message: 'Uniendo las pistas sin reducir la calidad.'
            });
            const videoCodec = String(videoFile.videoCodec || '').toLowerCase();
            const audioCodec = String(audioFile.audioCodec || '').toLowerCase();
            const mp4Compatible = ['h264', 'hevc', 'av1', 'mpeg4'].includes(videoCodec) &&
                ['aac', 'mp3', 'alac'].includes(audioCodec);
            const outputExtension = mp4Compatible ? 'mp4' : 'mkv';
            const mergedPath = path.join(tempDir, id + '-merged.' + outputExtension);
            const muxArgs = [
                '-hide_banner', '-loglevel', 'error', '-y',
                '-i', videoFile.path, '-i', audioFile.path,
                '-map', '0:v:0', '-map', '1:a:0',
                '-map_metadata', '0', '-sn', '-dn',
                '-c', 'copy', '-shortest'
            ];
            if (outputExtension === 'mp4') muxArgs.push('-movflags', '+faststart');
            muxArgs.push(mergedPath);
            await runFfmpeg(muxArgs, {
                timeoutMs: 4 * 60 * 1000,
                signal: downloadAbortController.signal,
                operation: 'video-audio-last-resort-mux'
            });
            finalProbe = await probeMedia(mergedPath, {
                timeoutMs: 20000, signal: downloadAbortController.signal,
                operation: 'video-audio-last-resort-mux-validation'
            });
            const sourceDuration = Number(videoFile.duration || 0);
            const mergedDuration = Number(finalProbe.duration || 0);
            const durationTolerance = Math.max(0.5, sourceDuration * 0.01);
            if (!finalProbe.video || !finalProbe.audio ||
                finalProbe.width !== videoFile.width || finalProbe.height !== videoFile.height ||
                (sourceDuration > 0 && mergedDuration > 0 && mergedDuration < sourceDuration - durationTolerance)) {
                await fs.promises.rm(mergedPath, { force: true }).catch(() => {});
                throw new Error('La combinación no conservó las pistas, la duración ni la resolución original del vídeo.');
            }
            finalPath = mergedPath;
            agentDecision = 'combinacion_ultima_instancia_stream_copy_sin_recodificar';
            console.info('[video audio mux completed]', JSON.stringify({
                platform, width: finalProbe.width, height: finalProbe.height,
                videoCodec: finalProbe.videoCodec, audioCodec: finalProbe.audioCodec,
                videoBytes: Number((await fs.promises.stat(videoFile.path)).size),
                audioBytes: Number((await fs.promises.stat(audioFile.path)).size),
                outputBytes: Number((await fs.promises.stat(mergedPath)).size),
                container: outputExtension
            }));
        }

        const phaseAfterFinalizeMs = Date.now() - requestStartedAt;
        if (!finalProbe?.video) throw new Error('El archivo final no contiene vídeo.');
        // La altura anunciada por el proveedor no basta: FFprobe debe confirmar
        // que el archivo recibido conserva exactamente la calidad seleccionada.
        // Si GenDownload u otro proveedor etiqueta mal una pista, nunca la
        // entregamos como si fuera la resolución pedida.
        const reportedHeight = Number(selected.providerReportedHeight || getReportedQualityHeight(selected.quality || selected.label) || 0);
        const reportedWidth = Number(selected.providerReportedWidth || 0);
        const qualityVerification = selected.qualityUnverified === true || selectedHeight <= 0
            ? (reportedHeight > 0
                ? assertDeliveredVideoHeight(reportedHeight, finalProbe.height, reportedWidth, finalProbe.width)
                : assertDetectedVideoDimensions(finalProbe.height, finalProbe.width))
            : assertDeliveredVideoHeight(Number(selected.height || selectedHeight), finalProbe.height, Number(selected.width || 0), Number(selected.width || 0) > 0 ? Number(finalProbe.width || 0) : 0);
        if (selected.qualityUnverified === true && reportedHeight <= 0) {
            assertQualityLabelCompatible(selected.qualityLabel || selected.quality || selected.formatNote, finalProbe.width, finalProbe.height);
        }
        console.info('[download quality verified]', JSON.stringify({
            platform, requestedHeight: height, selectedHeight,
            actualHeight: qualityVerification.actualHeight, verified: qualityVerification.verified,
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
            contentDisposition(info.title, finalProbe.height, finalExtension)
        );
        res.setHeader('X-Requested-Height', selected.qualityUnverified === true || Number(selected.height) <= 0 ? 'unreported' : String(selectedHeight));
        res.setHeader('X-Actual-Height', String(finalProbe.height));
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Cache-Control', 'no-store');
        updateDownloadJob(jobId, { status: 'completed', phase: 'descarga iniciada', percent: 100, message: 'La descarga ya se inició en el navegador.' });

        const deliveredAverageRateBps = Number(finalProbe.duration) > 0 ? Math.round((stat.size * 8) / Number(finalProbe.duration)) : 0;
        console.log('[mini-agent decision]', JSON.stringify({ platform, requestedHeight: height, selectedHeight, selectedWidth: Number(selected.width || 0), selectedBitrateKbps: Number(selected.bitrateKbps || 0), decision: agentDecision, videoCodec: finalProbe.videoCodec, audioCodec: finalProbe.audioCodec, sourceWidth: videoFile.width, sourceHeight: videoFile.height, sourceBitrateKbps: Number(videoFile.bitrateKbps || 0), finalWidth: Number(finalProbe.width || 0), finalHeight: Number(finalProbe.height || 0), finalBitrateKbps: Number(finalProbe.bitrateKbps || 0), deliveredAverageRateBps, durationSeconds: Number(finalProbe.duration || 0), downloadMs: downloadResult.elapsedMs, preparationAndFinalizationMs: Math.max(0, phaseAfterFinalizeMs - downloadResult.elapsedMs), bytes: stat.size }));
        await pipelineAsync(fs.createReadStream(finalPath), res);
        console.log('[download delivered]', JSON.stringify({ platform, requestedHeight: height, actualWidth: finalProbe.width, actualHeight: finalProbe.height, bytes: stat.size, elapsedMs: Date.now() - requestStartedAt, clientDisconnected }));
    } catch (error) {
        // Detalle completo solo en el servidor. El usuario recibe un mensaje
        // limpio y sin URLs internas, comandos, cookies o trazas.
        console.error('[download failed]', JSON.stringify({ platform, height, elapsedMs: Date.now() - requestStartedAt, headersSent: res.headersSent, clientDisconnected, message: String(error?.stderr || error?.message || error).slice(0, 1200), providerError: String(error?.providerError || '').slice(0, 1000) }));
        updateDownloadJob(jobId, { status: clientDisconnected ? 'cancelled' : 'error', phase: clientDisconnected ? 'cancelado' : 'error', percent: 0, message: clientDisconnected ? 'La descarga se canceló al cerrar la conexión.' : 'No se pudo completar la descarga.' });

        if (!res.headersSent) {
            const detail = String(error?.stderr || error?.message || error || '');
            const publicError = buildPublicError(platform, detail + ' ' + String(error?.code || ''));
            const publicMessage = publicError.error;
            const upstreamFailure = ['PROVIDER_UNAVAILABLE', 'PROVIDER_ERROR', 'INVALID_PROVIDER_RESPONSE'].includes(publicError.failureCode);
            const responseStatus = upstreamFailure ? 502 : (publicError.failureCode === 'NO_DOWNLOADABLE_MEDIA' ? 422 : 500);
            updateDownloadJob(jobId, { status: 'error', phase: 'error', message: publicMessage });
            if (req.accepts('html')) {
                res.status(responseStatus).type('html').send(
                    '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                    '<title>Descarga no completada</title><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;padding:2rem;max-width:40rem;margin:auto">' +
                    '<h2>La descarga no se pudo completar</h2><p>' + escapeHtml(publicMessage) + '</p>' +
                    '<p><a style="color:#a5b4fc" href="/">Volver a MediaGrab</a></p></body></html>'
                );
            } else {
                res.status(responseStatus).json({ ...publicError });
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
    if (process.env.GROQ_SMOKE_TEST_ONCE === '1') {
        setTimeout(() => {
            require('./test/groq-smoke-test').runGroqSmokeTest().catch(error => {
                console.error('[groq-smoke-test] harness_error', error?.message || 'unknown_error');
            });
        }, 5000).unref?.();
    }
});