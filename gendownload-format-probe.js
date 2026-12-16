'use strict';

const { probeGenDownloadStream } = require('./gendownload-remote-probe');
const { createSemaphore } = require('./yt-dlp-semaphore');

const DEFAULT_CONCURRENCY = 4;
// Preselection must tolerate slow signed-CDN headers across sequential batches.
const DEFAULT_BUDGET_MS = 120000;
// Shared by every request in this Node process, not one semaphore per URL analysis.
const remoteProbeSemaphore = createSemaphore(4);

function validDimensions(video) {
    const width = Number(video?.width);
    const height = Number(video?.height);
    return Number.isInteger(width) && width > 0 && width <= 7680 &&
        Number.isInteger(height) && height > 0 && height <= 7680 && width * height <= 7680 * 4320;
}

function safeProbeError(error) {
    return String(error?.message || error || 'probe_failed')
        .replace(/https?:\/\/\S+/gi, '[stream-url]')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 320);
}

async function acquireRemoteProbeSlot(signal, timeoutMs) {
    const controller = new AbortController();
    let budgetExpired = false;
    const abortFromCaller = () => controller.abort(signal?.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener('abort', abortFromCaller, { once: true });
    const timer = setTimeout(() => {
        budgetExpired = true;
        controller.abort(new Error('FFprobe admission budget expired.'));
    }, Math.max(1, timeoutMs));
    try {
        return await remoteProbeSemaphore.acquire(controller.signal);
    } catch (error) {
        if (signal?.aborted) throw error;
        if (budgetExpired) return null;
        throw error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abortFromCaller);
    }
}

async function probeGenDownloadFormats(formats, options = {}) {
    const input = Array.isArray(formats) ? formats : [];
    const concurrency = Math.max(1, Math.min(4, Number(options.concurrency) || DEFAULT_CONCURRENCY));
    const budgetMs = Math.max(1000, Math.min(180000, Number(options.budgetMs) || DEFAULT_BUDGET_MS));
    const probe = options.probe || probeGenDownloadStream;
    const unique = [...new Map(input.filter(item => item && item.url).map(item => [item.url, item.url])).values()];
    const results = new Map();
    const batchController = new AbortController();
    const batchSignal = options.signal
        ? AbortSignal.any([options.signal, batchController.signal])
        : batchController.signal;
    // One slow format must not cancel other in-flight probes: signed URLs can
    // have different CDN response times. Only repeated header timeouts indicate
    // a host-wide outage; then skip queued URLs for that host.
    const unresponsiveHosts = new Set();
    const hostHeaderTimeouts = new Map();
    let cursor = 0;
    const startedAt = Date.now();

    async function worker() {
        while (true) {
            const index = cursor++;
            if (index >= unique.length) return;
            const url = unique[index];
            if (options.signal?.aborted) throw options.signal.reason || new Error('La inspección fue cancelada.');
            if (batchController.signal.aborted) return;
            let hostname = '';
            try { hostname = new URL(url).hostname.toLowerCase(); } catch {}
            if (hostname && unresponsiveHosts.has(hostname)) {
                const skipped = { ok: false, reason: 'host_unresponsive' };
                results.set(url, skipped);
                if (typeof options.onProgress === 'function') options.onProgress({ completed: results.size, total: unique.length, url, result: skipped });
                continue;
            }

            let slot;
            const queueStartedAt = Date.now();
            try {
                const admissionBudgetMs = budgetMs - (Date.now() - startedAt);
                if (admissionBudgetMs < 1000) {
                    const skipped = { ok: false, reason: 'budget_exhausted' };
                    results.set(url, skipped);
                    if (typeof options.onProgress === 'function') options.onProgress({ completed: results.size, total: unique.length, url, result: skipped });
                    continue;
                }
                slot = await acquireRemoteProbeSlot(batchSignal, admissionBudgetMs);
                const queueWaitMs = Date.now() - queueStartedAt;
                if (!slot) {
                    const skipped = { ok: false, reason: 'budget_exhausted', queueWaitMs };
                    results.set(url, skipped);
                    if (typeof options.onProgress === 'function') options.onProgress({ completed: results.size, total: unique.length, url, result: skipped });
                    continue;
                }
                const remainingMs = budgetMs - (Date.now() - startedAt);
                if (remainingMs < 1000) {
                    results.set(url, { ok: false, reason: 'budget_exhausted', queueWaitMs });
                    continue;
                }

                const probeStartedAt = Date.now();
                const metadata = await probe(url, {
                    timeoutMs: Math.min(60000, remainingMs),
                    upstreamTimeoutMs: Math.min(57000, Math.max(1000, remainingMs - 1000)),
                    signal: batchSignal
                });
                if (!validDimensions(metadata?.video)) throw new Error('FFprobe no devolvió dimensiones válidas.');
                results.set(url, {
                    ok: true,
                    video: metadata.video,
                    audio: metadata.audio || null,
                    elapsedMs: Date.now() - probeStartedAt,
                    queueWaitMs,
                    probeBytes: Number(metadata.probeBytes || 0),
                    requestCount: Number(metadata.requestCount || 0),
                    stageTimings: Array.isArray(metadata.stageTimings) ? metadata.stageTimings : []
                });
                if (typeof options.onProgress === 'function') options.onProgress({ completed: results.size, total: unique.length, url, result: results.get(url) });
            } catch (error) {
                if (options.signal?.aborted) throw error;
                if (batchController.signal.aborted) {
                    results.set(url, { ok: false, reason: 'batch_aborted' });
                    return;
                }
                if (error?.code === 'UPSTREAM_HEADERS_TIMEOUT' && hostname) {
                    const failures = (hostHeaderTimeouts.get(hostname) || 0) + 1;
                    hostHeaderTimeouts.set(hostname, failures);
                    if (failures >= 2) unresponsiveHosts.add(hostname);
                }
                results.set(url, {
                    ok: false,
                    reason: 'probe_failed',
                    elapsedMs: Date.now() - queueStartedAt,
                    queueWaitMs: Date.now() - queueStartedAt,
                    errorCode: String(error?.code || error?.name || 'PROBE_FAILED').slice(0, 80),
                    errorMessage: safeProbeError(error),
                    phase: String(error?.phase || 'unknown').slice(0, 40),
                    stageTimings: Array.isArray(error?.stageTimings) ? error.stageTimings : [],
                    stages: Array.isArray(error?.stages) ? error.stages : [],
                    upstreamBytes: Number(error?.upstreamBytes || 0),
                    upstreamStatus: Number(error?.upstreamStatus || 0) || null,
                    finalHost: String(error?.finalHost || '').slice(0, 255) || null,
                    requestCount: Number(error?.requestCount || 0),
                    proxyErrorCode: String(error?.proxyErrorCode || '').slice(0, 80) || null,
                    probeErrorCode: String(error?.probeErrorCode || '').slice(0, 80) || null,
                    proxyError: safeProbeError(error?.proxyError || '')
                });
                if (typeof options.onProgress === 'function') options.onProgress({ completed: results.size, total: unique.length, url, result: results.get(url) });
            } finally {
                slot?.release();
            }
        }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => worker()));

    return input.map(format => {
        const result = results.get(format?.url);
        if (result?.ok) {
            return {
                ...format,
                width: Number(result.video.width),
                height: Number(result.video.height),
                detectedWidth: Number(result.video.width),
                detectedHeight: Number(result.video.height),
                qualityUnverified: false,
                metadataVerified: true,
                probeAudioAvailable: Boolean(result.audio),
                probeElapsedMs: result.elapsedMs,
                probeQueueWaitMs: result.queueWaitMs,
                probeBytes: result.probeBytes,
                probeRequestCount: result.requestCount,
                probeStageTimings: result.stageTimings
            };
        }
        return {
            ...format,
            providerReportedWidth: Number(format?.providerReportedWidth || format?.width || 0) || null,
            providerReportedHeight: Number(format?.providerReportedHeight || format?.height || 0) || null,
            width: 0,
            height: 0,
            detectedWidth: null,
            detectedHeight: null,
            qualityUnverified: true,
            metadataVerified: false,
            probeFailure: result?.reason || 'probe_not_run',
            probeError: result?.errorMessage || null,
            probeElapsedMs: Number(result?.elapsedMs || 0),
            probeQueueWaitMs: Number(result?.queueWaitMs || 0)
        };
    });
}

function setRemoteProbeAdmissionPaused(paused) {
    remoteProbeSemaphore.setPaused(Boolean(paused));
}

module.exports = { probeGenDownloadFormats, validDimensions, setRemoteProbeAdmissionPaused };
