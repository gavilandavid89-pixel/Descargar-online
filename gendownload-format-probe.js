'use strict';

const { probeGenDownloadStream } = require('./gendownload-remote-probe');

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_BUDGET_MS = 60000;

function validDimensions(video) {
    const width = Number(video?.width);
    const height = Number(video?.height);
    return Number.isInteger(width) && width > 0 && width <= 7680 &&
        Number.isInteger(height) && height > 0 && height <= 4320;
}

async function probeGenDownloadFormats(formats, options = {}) {
    const input = Array.isArray(formats) ? formats : [];
    const concurrency = Math.max(1, Math.min(4, Number(options.concurrency) || DEFAULT_CONCURRENCY));
    const budgetMs = Math.max(1000, Math.min(90000, Number(options.budgetMs) || DEFAULT_BUDGET_MS));
    const probe = options.probe || probeGenDownloadStream;
    const unique = [...new Map(input.filter(item => item && item.url).map(item => [item.url, item.url])).values()];
    const results = new Map();
    let cursor = 0;
    const startedAt = Date.now();

    async function worker() {
        while (true) {
            const index = cursor++;
            if (index >= unique.length) return;
            const url = unique[index];
            const remainingMs = budgetMs - (Date.now() - startedAt);
            if (remainingMs < 1000 || options.signal?.aborted) {
                results.set(url, { ok: false, reason: options.signal?.aborted ? 'cancelled' : 'budget_exhausted' });
                continue;
            }
            const probeStartedAt = Date.now();
            try {
                const metadata = await probe(url, {
                    timeoutMs: Math.min(30000, remainingMs),
                    upstreamTimeoutMs: Math.min(27000, remainingMs - 1000),
                    signal: options.signal
                });
                if (!validDimensions(metadata?.video)) throw new Error('FFprobe no devolvió dimensiones válidas.');
                results.set(url, {
                    ok: true,
                    video: metadata.video,
                    audio: metadata.audio || null,
                    elapsedMs: Date.now() - probeStartedAt
                });
            } catch (error) {
                if (options.signal?.aborted) throw error;
                results.set(url, {
                    ok: false,
                    reason: 'probe_failed',
                    elapsedMs: Date.now() - probeStartedAt,
                    errorCode: String(error?.code || error?.name || 'PROBE_FAILED').slice(0, 80)
                });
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
                probeElapsedMs: result.elapsedMs
            };
        }
        return {
            ...format,
            providerReportedWidth: Number(format?.width || 0) || null,
            providerReportedHeight: Number(format?.height || 0) || null,
            width: 0,
            height: 0,
            detectedWidth: null,
            detectedHeight: null,
            qualityUnverified: true,
            metadataVerified: false,
            probeFailure: result?.reason || 'probe_not_run'
        };
    });
}

module.exports = { probeGenDownloadFormats, validDimensions };
