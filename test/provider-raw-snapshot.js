'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { buildYtDlpProviderSnapshot } = require('../yt-dlp-provider-diagnostics');
const { buildGenDownloadProviderSnapshot } = require('../gendownload-provider-diagnostics');
const { probeGenDownloadFormats } = require('../gendownload-format-probe');
const { isAllowedGenDownloadStreamUrl } = require('../gendownload-policy');

const execFileAsync = promisify(execFile);
const OUT = path.resolve(process.env.PROVIDER_RAW_SNAPSHOT_DIR || '/tmp/provider-raw-snapshots');
const DOWNLOADER_BASE_URL = String(process.env.DOWNLOADER_BASE_URL || '').replace(/\/$/, '');
const YTDLP = process.env.YTDLP_BINARY || 'yt-dlp';
const CASES = [
    ['instagram', 'instagram-1', process.env.RAW_DIAG_INSTAGRAM_1],
    ['instagram', 'instagram-2', process.env.RAW_DIAG_INSTAGRAM_2],
    ['facebook', 'facebook-1', process.env.RAW_DIAG_FACEBOOK_1],
    ['facebook', 'facebook-2', process.env.RAW_DIAG_FACEBOOK_2]
].filter(([, , url]) => String(url || '').trim());

function safeUrl(value, platform) {
    const u = new URL(String(value));
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const allowed = platform === 'instagram' ? ['instagram.com'] : ['facebook.com', 'fb.watch'];
    if (u.protocol !== 'https:' || u.username || u.password ||
        !allowed.some(domain => host === domain || host.endsWith('.' + domain))) {
        throw new Error('URL pública HTTPS no válida para ' + platform);
    }
    return u.origin + u.pathname;
}

function sanitizeError(error) {
    return String(error?.message || error || 'unknown error')
        .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL REDACTED]')
        .slice(0, 700);
}

async function readResponseLimited(response, maxBytes = 2 * 1024 * 1024) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Provider response exceeded diagnostic size limit');
    return text;
}

async function inspectGenDownload(url, platform) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
        const response = await fetch('https://gendownload.com/api/extract', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ url }),
            redirect: 'error',
            signal: controller.signal
        });
        const body = await readResponseLimited(response);
        if (!response.ok) throw new Error('GenDownload HTTP ' + response.status + ': ' + body.slice(0, 350));
        let payload;
        try { payload = JSON.parse(body); } catch { throw new Error('GenDownload returned invalid JSON'); }

        // Exercise the same bounded remote FFprobe analyzer used by MediaGrab.
        // Probe only GenDownload video streams; audio-only entries are not video failures.
        const videoFormats = (Array.isArray(payload?.formats) ? payload.formats : [])
            .map((format, providerIndex) => ({
                formatId: 'gendownload-' + providerIndex,
                providerIndex,
                label: String(format?.label || format?.quality || ''),
                url: String(format?.url || '')
            }))
            .filter(format => {
                const raw = payload.formats[format.providerIndex];
                return String(raw?.type || '').toLowerCase() === 'video' &&
                    isAllowedGenDownloadStreamUrl(format.url);
            });
        let analysis = { status: 'skipped', total: videoFormats.length, verified: 0, failed: 0, formats: [], elapsedMs: 0 };
        if (videoFormats.length) {
            const analysisStartedAt = Date.now();
            const progressByUrl = new Map();
            const probedFormats = await probeGenDownloadFormats(videoFormats, {
                concurrency: 4,
                budgetMs: 90000,
                onProgress: update => {
                    const result = update.result || {};
                    const item = {
                        providerIndex: videoFormats.find(format => format.url === update.url)?.providerIndex ?? null,
                        label: videoFormats.find(format => format.url === update.url)?.label || '',
                        ok: result.ok === true,
                        elapsedMs: Number(result.elapsedMs || 0),
                        queueWaitMs: Number(result.queueWaitMs || 0),
                        probeBytes: Number(result.probeBytes || result.upstreamBytes || 0),
                        requestCount: Number(result.requestCount || 0),
                        stageTimings: Array.isArray(result.stageTimings) ? result.stageTimings : []
                    };
                    if (result.ok) {
                        item.video = {
                            width: Number(result.video?.width || 0),
                            height: Number(result.video?.height || 0),
                            codec: result.video?.codec || null,
                            frameRate: result.video?.frameRate || null,
                            bitrate: result.video?.bitrate || null
                        };
                        item.audio = result.audio ? {
                            codec: result.audio.codec || null,
                            sampleRate: result.audio.sampleRate || null,
                            channels: result.audio.channels || null,
                            bitrate: result.audio.bitrate || null
                        } : null;
                    } else {
                        Object.assign(item, {
                            reason: result.reason || 'probe_failed',
                            errorCode: result.errorCode || null,
                            phase: result.phase || null,
                            error: result.errorMessage || null,
                            stages: Array.isArray(result.stages) ? result.stages : [],
                            upstreamStatus: result.upstreamStatus || null,
                            proxyErrorCode: result.proxyErrorCode || null,
                            probeErrorCode: result.probeErrorCode || null
                        });
                    }
                    progressByUrl.set(update.url, item);
                }
            });
            const updates = probedFormats.map(format => {
                const progress = progressByUrl.get(format.url) || {};
                return {
                    ...progress,
                    providerIndex: format.providerIndex,
                    label: format.label,
                    ok: format.metadataVerified === true,
                    video: progress.video || null,
                    audio: progress.audio || null,
                    error: progress.error || format.probeError || null,
                    reason: progress.reason || format.probeFailure || null
                };
            });
            const verified = updates.filter(item => item.ok).length;
            analysis = {
                status: verified === videoFormats.length ? 'completed' : (verified ? 'partial' : 'failed'),
                total: videoFormats.length,
                verified,
                failed: videoFormats.length - verified,
                formats: updates.sort((a, b) => a.providerIndex - b.providerIndex),
                elapsedMs: Date.now() - analysisStartedAt
            };
        }
        return { status: 'success', snapshot: buildGenDownloadProviderSnapshot(payload), analysis };
    } finally {
        clearTimeout(timer);
    }
}

async function inspectYtDlp(url) {
    const args = [
        '--ignore-config', '--dump-single-json', '--skip-download', '--no-warnings',
        '--no-playlist', '--no-call-home', '--no-progress',
        '--extractor-retries', '1', '--socket-timeout', '20', url
    ];
    const { stdout } = await execFileAsync(YTDLP, args, {
        encoding: 'utf8', timeout: 90000, maxBuffer: 32 * 1024 * 1024,
        windowsHide: true
    });
    let output;
    try { output = JSON.parse(stdout.trim()); }
    catch { throw new Error('yt-dlp returned output that was not valid single-item JSON'); }
    return { status: 'success', snapshot: buildYtDlpProviderSnapshot(output) };
}

async function inspectMediaGrabFormats(url, platform) {
    if (!DOWNLOADER_BASE_URL) return { status: 'skipped', reason: 'DOWNLOADER_BASE_URL not configured' };
    const startedAt = Date.now();
    try {
        const response = await fetch(DOWNLOADER_BASE_URL + '/api/formats', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ url }),
            signal: AbortSignal.timeout(150000)
        });
        const body = await response.text();
        let data;
        try { data = JSON.parse(body); } catch { data = {}; }
        if (!response.ok) {
            return {
                status: 'error',
                httpStatus: response.status,
                error: sanitizeError(data.error || body || 'MediaGrab /api/formats failed'),
                elapsedMs: Date.now() - startedAt
            };
        }
        const formats = Array.isArray(data.formats) ? data.formats : [];
        return {
            status: 'success',
            httpStatus: response.status,
            platform: data.platform || null,
            diagnosticId: data.diagnosticId || null,
            analysisId: data.analysisId || null,
            metadataVerificationPending: data.metadataVerificationPending === true,
            duration: Number(data.duration || 0) || null,
            formatCount: formats.length,
            formats: formats.map((format, index) => ({
                index,
                quality: String(format.quality || ''),
                width: Number(format.width || 0) || null,
                height: Number(format.height || 0) || null,
                resolutionVerified: format.resolutionVerified === true,
                fps: Number(format.fps || 0) || null,
                ext: format.ext || null,
                hasAudio: typeof format.hasAudio === 'boolean' ? format.hasAudio : null,
                canCombineAudio: typeof format.canCombineAudio === 'boolean' ? format.canCombineAudio : null,
                bitrateKbps: Number(format.bitrateKbps || 0) || null,
                rateBps: Number(format.rateBps || 0) || null,
                rateScope: format.rateScope || null,
                rateApproximate: typeof format.rateApproximate === 'boolean' ? format.rateApproximate : null,
                filesize: Number(format.filesize || 0) || null,
                filesizeApprox: Number(format.filesizeApprox || 0) || null,
                filesizeExact: Number(format.filesizeExact || 0) || null,
                dynamicRange: format.dynamicRange || null,
                formatNote: format.formatNote || null,
                formatQuality: Number(format.formatQuality || 0) || null,
                vcodec: format.vcodec || null,
                acodec: format.acodec || null,
                directDownload: format.directDownload === true
            })),
            audioFormatCount: Array.isArray(data.audioFormats) ? data.audioFormats.length : 0,
            audioFormats: (Array.isArray(data.audioFormats) ? data.audioFormats : []).map((format, index) => ({
                index,
                ext: format.ext || null,
                audioCodec: format.audioCodec || null,
                bitrateKbps: Number(format.bitrateKbps || 0) || null,
                sampleRateHz: Number(format.sampleRateHz || 0) || null,
                bitDepth: Number(format.bitDepth || 0) || null,
                channels: Number(format.channels || 0) || null,
                filesize: Number(format.filesize || 0) || null,
                hasFormatId: Boolean(format.formatId)
            })),
            elapsedMs: Date.now() - startedAt
        };
    } catch (error) {
        return {
            status: 'error',
            error: sanitizeError(error),
            elapsedMs: Date.now() - startedAt
        };
    }
}

async function main() {
    fs.mkdirSync(OUT, { recursive: true });
    const report = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        scope: 'raw provider metadata, MediaGrab format normalization, and bounded FFprobe stream inspection; no media downloads',
        cases: []
    };

    for (const [platform, label, suppliedUrl] of CASES) {
        let url;
        const item = { platform, sample: label, providers: {} };
        try {
            url = safeUrl(suppliedUrl, platform);
            for (const [provider, inspect] of [
                ['yt-dlp', inspectYtDlp],
                ['GenDownload', value => inspectGenDownload(value, platform)]
            ]) {
                try {
                    item.providers[provider] = await inspect(url);
                } catch (error) {
                    item.providers[provider] = { status: 'error', error: sanitizeError(error) };
                }
            }
            item.mediaGrab = await inspectMediaGrabFormats(url, platform);
        } catch (error) {
            item.status = 'invalid_input';
            item.error = sanitizeError(error);
        }
        // GenDownload se inspecciona de forma informativa: si el proveedor externo
        // aborta o no responde, el artefacto conserva el fallo, pero no debe impedir
        // ejecutar las pruebas reales de MediaGrab /api/formats y /api/download-best.
        // yt-dlp y MediaGrab sí siguen siendo comprobaciones bloqueantes.
        for (const [providerName, providerResult] of Object.entries(item.providers || {})) {
            if (providerName !== 'GenDownload' && providerResult.status !== 'success') {
                process.exitCode = 1;
            }
            if (providerName === 'GenDownload' && providerResult.status !== 'success') {
                console.warn(platform + ' ' + label + ': GenDownload diagnóstico no disponible (no bloqueante): ' +
                    (providerResult.error || providerResult.status));
            }
        }
        if (item.mediaGrab && (item.mediaGrab.status !== 'success' || item.mediaGrab.formatCount < 1)) process.exitCode = 1;
        report.cases.push(item);
        const filename = label + '.json';
        fs.writeFileSync(path.join(OUT, filename), JSON.stringify(item, null, 2));
        const providerSummary = Object.entries(item.providers || {}).map(([name, value]) =>
            name + '=' + value.status +
            (value.analysis ? ' FFprobe=' + value.analysis.verified + '/' + value.analysis.total + '/' + value.analysis.status : '')
        ).join(', ');
        const mediaGrabSummary = item.mediaGrab
            ? ', MediaGrab=' + item.mediaGrab.status + (item.mediaGrab.status === 'success' ? '/' + item.mediaGrab.formatCount : '')
            : '';
        console.log(platform + ' ' + label + ': ' + providerSummary + mediaGrabSummary);
    }

    fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(report, null, 2));
    const markdown = [
        '# Raw provider metadata snapshots',
        '',
        'No media downloads were performed. Signed stream URLs and credential-like fields are redacted.',
        '',
        ...report.cases.map(item => [
            '## ' + item.platform + ' / ' + item.sample,
            ...Object.entries(item.providers || {}).map(([name, value]) =>
                '- ' + name + ': ' + value.status + (value.error ? ' — ' + value.error : '') +
                (value.snapshot ? '; formats=' + value.snapshot.formatCount +
                    '; top-level keys=' + value.snapshot.topLevelKeys.join(', ') : '') +
                (value.analysis ? '; FFprobe=' + value.analysis.verified + '/' + value.analysis.total +
                    ' verified (' + value.analysis.status + ')' : '')
            ),
            ...(item.mediaGrab ? ['- MediaGrab /api/formats: ' + item.mediaGrab.status +
                (item.mediaGrab.status === 'success' ? '; normalized formats=' + item.mediaGrab.formatCount +
                    '; audio formats=' + item.mediaGrab.audioFormatCount +
                    '; analysisId=' + (item.mediaGrab.analysisId || 'none') : '')] : [])
        ].join('\n'))
    ].join('\n');
    fs.writeFileSync(path.join(OUT, 'summary.md'), markdown);
    console.log('Snapshot artifact directory: ' + OUT);
}

main().catch(error => {
    console.error('Raw provider snapshot runner failed:', sanitizeError(error));
    process.exitCode = 1;
});
