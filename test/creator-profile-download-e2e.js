'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { resolveTikTokVideoUrl } = require('../transcription/tiktok_creator');

const BASE_URL = process.env.DOWNLOADER_BASE_URL || 'http://127.0.0.1:3000';
const PROVIDER_OPTION = Number(process.env.TIKTOK_PROVIDER_OPTION) === 2 ? 2 : 1;
const INPUT_URLS = String(process.env.TIKTOK_PROFILE_TEST_URLS || '')
    .split(/\r?\n/).map(value => value.trim()).filter(Boolean);
const OUTPUT_DIR = path.join(process.cwd(), 'artifacts', 'creator-profile-downloads');
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const REPORT_PATH = path.join(OUTPUT_DIR, 'report.json');
const MARKDOWN_PATH = path.join(OUTPUT_DIR, 'report.md');
const CLEAN_PATH = path.join(OUTPUT_DIR, 'clean-observations.log');
const EVENTS_PATH = path.join(OUTPUT_DIR, 'events.jsonl');
const RUN_STARTED_AT = Date.now();
const SERVER_LOG_PATH = process.env.DOWNLOADER_SERVER_LOG_PATH || '/tmp/creator-profile-server.log';
let serverLogOffset = 0;

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function loadQualitySorter() {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = html.indexOf('function sortVideoFormatsByQuality(formats) {');
    const end = html.indexOf('function setTranscriptionMode(mode) {', start);
    if (start < 0 || end <= start) throw new Error('No se encontró el orden de calidades de la interfaz.');
    const context = { input: [], result: null };
    vm.runInNewContext(html.slice(start, end) + '\nresult = sortVideoFormatsByQuality(input);', context);
    return formats => {
        context.input = formats;
        context.result = null;
        vm.runInNewContext('result = sortVideoFormatsByQuality(input);', context);
        return Array.from(context.result || []);
    };
}
const sortQuality = loadQualitySorter();

function safeDiagnosticValue(value,key='') {
    if (/^(?:format_?id|token|access_?token|refresh_?token|authorization|cookie|secret|api_?key|password|credential)$/i.test(key)) return value == null ? value : '[redacted]';
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^https?:\/\//i.test(trimmed)) {
            try { const u = new URL(trimmed); return u.protocol + '//' + u.hostname + '/[path-redacted]'; }
            catch { return '[redacted-url]'; }
        }
        return value.replace(/https?:\/\/[^\s\"'<>]+/gi, raw => { try { const u = new URL(raw); return u.protocol + '//' + u.hostname + '/[path-redacted]'; } catch { return '[redacted-url]'; } })
            .replace(/((?:token|key|secret|cookie|authorization|password)[=: ]+)[^\s,;]+/gi, '$1[redacted]')
            .replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 30000);
    }
    if (Array.isArray(value)) return value.map(item => safeDiagnosticValue(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, safeDiagnosticValue(item, childKey)]));
    return value;
}
function safeUrl(value) {
    try { const u = new URL(value); return { protocol: u.protocol, host: u.hostname, path: '[redacted]' }; }
    catch { return { invalid: true }; }
}
function recordObservation(type, data = {}) {
    if (!report.observationLog) report.observationLog = { events: [] };
    const event = safeDiagnosticValue({ sequence: report.observationLog.events.length + 1, timestamp: new Date().toISOString(), elapsedMs: Date.now() - RUN_STARTED_AT, type, ...data });
    report.observationLog.events.push(event);
    fs.appendFileSync(EVENTS_PATH, JSON.stringify(event) + '\n');
}

function safePart(value) {
    return String(value || 'video').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'video';
}
function fieldValue(object, key) {
    return object && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}
function videoId(url) {
    try { return new URL(url).pathname.match(/\/(?:video|photo)\/(\d+)/)?.[1] || null; } catch { return null; }
}
function formatSummary(format) {
    const field = key => fieldValue(format, key);
    return {
        quality: field('quality'),
        width: field('width'),
        height: field('height'),
        fps: field('fps'),
        rateBps: field('rateBps'),
        rateScope: field('rateScope'),
        rateApproximate: field('rateApproximate'),
        filesize: field('filesize'),
        ext: field('ext'),
        videoCodec: field('vcodec'),
        hasAudio: field('hasAudio')
    };
}
async function postJson(route, body, timeoutMs) {
    recordObservation('http_request', { method: 'POST', route, timeoutMs, body: safeDiagnosticValue(body) });
    const started = Date.now();
    const response = await fetch(BASE_URL + route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await response.json().catch(() => ({}));
    recordObservation('http_response', { route, status: response.status, elapsedMs: Date.now() - started, contentType: response.headers.get('content-type'), responseData: safeDiagnosticValue(data) });
    return { response, data };
}
async function downloadVideo(url, format, filename) {
    const started = Date.now();
    recordObservation('http_request', { method: 'POST', route: '/api/download-best', timeoutMs: 240000, body: safeDiagnosticValue({ url, height: Number(format.height), formatId: format.formatId, category: format.category }) });
    const response = await fetch(BASE_URL + '/api/download-best', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            url,
            height: Number(format.height),
            formatId: String(format.formatId),
            category: String(format.category)
        }),
        signal: AbortSignal.timeout(240000),
        redirect: 'follow'
    });
    recordObservation('http_response_headers', { route: '/api/download-best', status: response.status, elapsedMs: Date.now() - started, contentType: response.headers.get('content-type'), contentLength: response.headers.get('content-length'), redirected: response.redirected, finalHost: (() => { try { return new URL(response.url).hostname; } catch { return null; } })() });
    if (!response.ok) throw new Error('/api/download-best HTTP ' + response.status + ': ' + (await response.text()).slice(0, 700));
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    let deliveryHost = '';
    try { deliveryHost = new URL(response.url).hostname; } catch {}
    const baseHost = new URL(BASE_URL).hostname;
    const delivery = response.redirected && deliveryHost && deliveryHost !== baseHost
        ? 'provider-direct' : 'server-transfer';
    const extension = contentType.includes('webm') ? 'webm' : contentType.includes('quicktime') ? 'mov' : 'mp4';
    const outputPath = path.join(OUTPUT_DIR, filename + '.' + extension);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('La descarga no devolvió contenido.');
    let total = 0;
    const chunks = [];
    try {
        while (true) {
            const part = await reader.read();
            if (part.done) break;
            const chunk = Buffer.from(part.value || []);
            total += chunk.length;
            if (total > MAX_VIDEO_BYTES) {
                await reader.cancel();
                throw new Error('El archivo supera el límite de 50 MB de esta prueba.');
            }
            chunks.push(chunk);
        }
    } finally {
        try { reader.releaseLock(); } catch {}
    }
    if (total < 1024) throw new Error('El archivo descargado está vacío o incompleto.');
    fs.writeFileSync(outputPath, Buffer.concat(chunks));
    const fileBuffer = fs.readFileSync(outputPath);
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const probe = JSON.parse(execFileSync('ffprobe', [
        '-v', 'error',
        '-show_entries', 'format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,bit_rate,pix_fmt,sample_rate,channels',
        '-of', 'json', outputPath
    ], { encoding: 'utf8', timeout: 20000 }));
    const video = (probe.streams || []).find(stream => stream.codec_type === 'video');
    const audio = (probe.streams || []).find(stream => stream.codec_type === 'audio');
    if (!video || !Number(video.width) || !Number(video.height)) {
        throw new Error('FFprobe no encontró dimensiones reales de vídeo.');
    }
    recordObservation('download_media_verified', { file: path.basename(outputPath), bytes: total, sha256, contentType, delivery, deliveryHost: delivery === 'provider-direct' ? deliveryHost : null, ffprobe: { format: probe.format || null, video: video || null, audio: audio || null } });
    return {
        file: path.basename(outputPath),
        bytes: total,
        sha256,
        signature: fileBuffer.subarray(0, 16).toString('hex'),
        contentType,
        delivery,
        deliveryHost: delivery === 'provider-direct' ? deliveryHost : null,
        ffprobe: {
            format: probe.format || null,
            video: video || null,
            audio: audio || null
        }
    };
}

const report = {
    generatedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    providerOption: PROVIDER_OPTION,
    summary: { total: INPUT_URLS.length, authorResolved: 0, feedLoaded: 0, feedEmpty: 0, feedFailed: 0, downloadsOk: 0, downloadsRestricted: 0, downloadsInconclusive: 0, downloadsFailed: 0 },
    videos: [],
    observationLog: { events: [], serverLines: [], limitations: [] }
};
fs.writeFileSync(EVENTS_PATH, '');

function captureServerLog() {
    try {
        if (!fs.existsSync(SERVER_LOG_PATH)) return;
        const stat = fs.statSync(SERVER_LOG_PATH);
        if (stat.size < serverLogOffset) { report.observationLog.limitations.push('El log del servidor se truncó o rotó durante la prueba.'); serverLogOffset = 0; }
        const fd = fs.openSync(SERVER_LOG_PATH, 'r');
        try {
            const length = stat.size - serverLogOffset;
            const buffer = Buffer.alloc(length);
            fs.readSync(fd, buffer, 0, length, serverLogOffset);
            for (const line of buffer.toString('utf8').split(/\r?\n/)) if (line) report.observationLog.serverLines.push(safeDiagnosticValue(line));
            serverLogOffset = stat.size;
        } finally { fs.closeSync(fd); }
    } catch (error) { report.observationLog.limitations.push('No se pudo capturar el log del servidor: ' + safeDiagnosticValue(error.message)); }
}

function writeReports() {
    captureServerLog();
    report.generatedAt = new Date().toISOString();
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
    const lines = [
        '# TikTok creator-profile download quality report',
        '',
        'Generated: ' + report.generatedAt,
        '',
        '| Link | Creator resolution | Creator | Feed | Posts | Download | Delivery | Selected | Actual dimensions | Bytes | Reason |',
        '|---|---|---|---:|---:|---|---|---|---|---:|---|'
    ];
    for (const item of report.videos) {
        const actual = item.download?.ffprobe?.video;
        const reason = item.creatorResolution?.reason || item.feed?.error || item.feed?.canonicalResolveError ||
            item.download?.error || item.download?.causeClass || '—';
        const cleanReason = String(safeDiagnosticValue(reason)).replace(/[|\\r\\n]+/g, ' ').slice(0, 500);
        lines.push('| ' + item.label + ' | ' + (item.creatorResolution?.status || 'not_confirmed') + ' | ' +
            (item.creator?.title ?? 'N/D') + ' | ' + (item.feed?.status || 'N/D') + ' | ' + (item.feed?.entryCount ?? 0) + ' | ' +
            (item.download?.status || 'N/D') + ' | ' + (item.download?.delivery || 'N/D') + ' | ' +
            (item.selectedCategory === 'provider'
                ? (item.selectedFormat?.quality ?? 'formato original')
                : (item.selectedFormat ? (item.selectedFormat.width ?? '?') + '×' + (item.selectedFormat.height ?? '?') : 'N/D')) + ' | ' +
            (actual ? actual.width + '×' + actual.height : 'N/D') + ' | ' +
            (item.download?.bytes ?? 0) + ' | ' + cleanReason + ' |');
        if (item.feed?.notice) lines.push('', '**Feed notice:** ' + item.feed.notice);
        if (item.feed?.error) lines.push('', '**Feed error:** ' + item.feed.error);
        if (item.feed?.selectedEntryMatched === false) lines.push('', '**Feed match:** the supplied post was not present in the first returned page; quality test used the supplied public post URL.');
        if (item.formats?.items?.length) {
            lines.push('', '### Available quality variants', '', '| Quality | Dimensions | FPS | Bitrate (bps) | Scope | Approx. | Size (bytes) | Codec |', '|---|---:|---:|---:|---|---|---:|---|');
            for (const f of item.formats.items) {
                lines.push('| ' + (f.quality ?? 'N/D') + ' | ' + (f.width ?? '?') + '×' + (f.height ?? '?') + ' | ' +
                    (f.fps ?? 'N/D') + ' | ' + (f.rateBps ?? 'N/D') + ' | ' + (f.rateScope || 'N/D') + ' | ' +
                    (f.rateApproximate === null ? 'N/D' : f.rateApproximate ? 'yes' : 'no') + ' | ' +
                    (f.filesize ?? 'N/D') + ' | ' + (f.videoCodec ?? 'N/D') + ' |');
            }
        }
        if (item.download?.error) lines.push('', '**Download error:** ' + item.download.error);
        if (item.download?.ffprobe) {
            lines.push('', '### FFprobe result', '', JSON.stringify(item.download.ffprobe, null, 2));
        }
        lines.push('');
    }
    fs.writeFileSync(MARKDOWN_PATH, lines.join('\n'));
    const clean = [
        'REGISTRO EN LIMPIO — observaciones cronológicas', '',
        'EVENTOS E2E (JSON completo; valores sensibles redactados)',
        ...report.observationLog.events.map(event => JSON.stringify(event)), '',
        'RESULTADOS POR MUESTRA (JSON completo; valores sensibles redactados)',
        ...report.videos.map(item => JSON.stringify(safeDiagnosticValue(item))), '',
        'LOG ORIGINAL DEL SERVIDOR (líneas completas capturadas y redactadas)',
        ...report.observationLog.serverLines, '',
        'LIMITACIONES DE CAPTURA', ...(report.observationLog.limitations.length ? report.observationLog.limitations : ['Ninguna declarada']),
        'Los cuerpos binarios no se serializan; se conservan bytes, SHA-256, firma inicial y resultado FFprobe.'
    ];
    fs.writeFileSync(CLEAN_PATH, clean.join('\n') + '\n');
}

async function runOne(rawUrl, index) {
    const id = safePart(new URL(rawUrl).pathname.split('/').filter(Boolean).pop());
    const item = {
        index: index + 1,
        label: id,
        inputUrl: safeUrl(rawUrl),
        creator: null,
        feed: { status: 'not_checked', entryCount: 0 },
        formats: { items: [] },
        download: { status: 'not_started' }
    };
    report.videos.push(item);
    recordObservation('sample_started', { index: index + 1, videoId: id, inputUrl: safeUrl(rawUrl), providerOption: PROVIDER_OPTION });
    console.log('\n=== TikTok ' + (index + 1) + ' ' + id + ' ===');

    try {
        const feedResult = await postJson('/api/creator/feed', {
            url: rawUrl, sort: 'recent', limit: 24, force: true
        }, 180000);
        if (!feedResult.response.ok) {
            item.feed.status = 'failed';
            item.feed.httpStatus = feedResult.response.status;
            item.feed.error = feedResult.data.error ?? 'No se pudo cargar el perfil.';
            item.creatorResolution = { status: 'failed', reason: item.feed.error, httpStatus: feedResult.response.status };
            report.summary.creatorResolutionFailed = (report.summary.creatorResolutionFailed || 0) + 1;
            report.summary.feedFailed++;
        } else {
            const data = feedResult.data;
            item.creator = {
                title: fieldValue(data.creator, 'title'),
                url: fieldValue(data.creator, 'url'),
                id: fieldValue(data.creator, 'id'),
                verified: typeof data.creator?.verified === 'boolean' ? data.creator.verified : null
            };
            item.creatorResolution = item.creator.id && item.creator.url
                ? { status: 'resolved', reason: null }
                : {
                    status: 'unresolved',
                    reason: 'La respuesta HTTP fue correcta, pero faltó ' +
                        [!item.creator.id ? 'creator.id' : null, !item.creator.url ? 'creator.url' : null].filter(Boolean).join(' y ')
                };
            if (item.creatorResolution.status === 'resolved') report.summary.authorResolved++;
            else report.summary.creatorResolutionFailed = (report.summary.creatorResolutionFailed || 0) + 1;
            item.feed.status = Array.isArray(data.entries) && data.entries.length ? 'loaded' : 'empty';
            item.feed.entryCount = Array.isArray(data.entries) ? data.entries.length : 0;
            item.feed.source = fieldValue(data, 'source');
            item.feed.notice = fieldValue(data, 'notice');
            if (item.feed.status === 'loaded') report.summary.feedLoaded++;
            else report.summary.feedEmpty++;
            let canonicalUrl = null;
            try { canonicalUrl = await resolveTikTokVideoUrl(rawUrl, { resolveTimeoutMs: 20000 }); }
            catch (error) { item.feed.canonicalResolveError = String(error?.message || error); }
            const targetId = videoId(canonicalUrl || rawUrl);
            const match = (data.entries || []).find(entry => videoId(entry.url || entry.webpage_url || '') === targetId);
            item.feed.selectedEntryMatched = Boolean(match);
            item.feed.matchCount = item.feed.entryCount;
            item.qualityTestUrl = match ? (match.url || match.webpage_url) : rawUrl;
        }
    } catch (error) {
        item.feed.status = 'failed';
        item.feed.error = String(error?.message || error);
        item.creatorResolution = { status: 'failed', reason: item.feed.error };
        report.summary.creatorResolutionFailed = (report.summary.creatorResolutionFailed || 0) + 1;
        report.summary.feedFailed++;
    }

    const targetUrl = item.qualityTestUrl || rawUrl;
    try {
        const formatResult = await postJson('/api/formats', { url: targetUrl, providerOption: PROVIDER_OPTION }, 180000);
        if (!formatResult.response.ok) {
            throw new Error('/api/formats HTTP ' + formatResult.response.status + ': ' + (formatResult.data.error || 'sin detalle'));
        }
        const formats = Array.isArray(formatResult.data.formats) ? formatResult.data.formats : [];
        const providerOptions = Array.isArray(formatResult.data.providerOptions) ? formatResult.data.providerOptions : [];
        const useProviderOptions = PROVIDER_OPTION === 2 && Array.isArray(formatResult.data.providerOptions);
        if (useProviderOptions && !providerOptions.length) throw new Error('/api/formats no devolvió formatos originales descargables de GenDownload.');
        if (!formats.length && !providerOptions.length) throw new Error('/api/formats no devolvió opciones descargables.');
        const ordered = sortQuality(formats);
        item.formats = {
            count: useProviderOptions ? providerOptions.length : formats.length,
            items: (useProviderOptions ? providerOptions : ordered).map(format => ({
                ...formatSummary(format),
                quality: fieldValue(format, 'label') ?? fieldValue(format, 'quality'),
                ext: fieldValue(format, 'ext')
            }))
        };

        // Option 2 uses the provider's original ordered list; Option 1 keeps the category winners.
        const options = formatResult.data.downloadOptions && typeof formatResult.data.downloadOptions === 'object'
            ? formatResult.data.downloadOptions : {};
        // Preserve the exact public option metadata in the artifact (never the opaque token).
        item.downloadOptions = Object.fromEntries(Object.entries(options).map(([category, option]) => [
            category, {
                formatIdPresent: Boolean(option?.formatId),
                width: fieldValue(option, 'width'),
                height: fieldValue(option, 'height'),
                qualityHeight: fieldValue(option, 'qualityHeight'),
                qualityClass: fieldValue(option, 'qualityClass'),
                qualityLabel: fieldValue(option, 'qualityLabel'),
                category: fieldValue(option, 'category'),
                hasAudio: typeof option?.hasAudio === 'boolean' ? option.hasAudio : null,
                qualityUnverified: option?.qualityUnverified === true
            }
        ]));
        let selected = null;
        let selectedCategory = null;
        if (useProviderOptions) {
            // Test the first original provider choice without relabeling or ranking it.
            selected = { ...providerOptions[0], height: 0, width: 0, category: 'provider' };
            selectedCategory = 'provider';
            item.providerOptions = providerOptions.map(option => ({
                label: fieldValue(option, 'label') ?? fieldValue(option, 'quality'),
                ext: fieldValue(option, 'ext'),
                filesize: fieldValue(option, 'filesize'),
                formatIdPresent: Boolean(option.formatId)
            }));
        } else {
            const categoryOrder = ['twoK', 'hd', 'standard', 'unverified', 'null'];
            selectedCategory = categoryOrder.find(category => {
                const option = options[category];
                const height = Number(option?.height);
                const width = Number(option?.width);
                const qualityHeight = Number(option?.qualityHeight) ||
                    (width > 0 && height > 0 ? Math.min(width, height) : height);
                const inCategory = category === 'null'
                    ? option?.qualityClass === 'null' && qualityHeight === 0
                    : category === 'unverified'
                        ? option?.qualityClass === 'unverified'
                        : (option?.qualityClass === category) || (category === 'standard'
                            ? qualityHeight >= 144 && qualityHeight <= 699
                            : category === 'hd'
                                ? qualityHeight >= 700 && qualityHeight <= 1439
                                : qualityHeight >= 1440 && qualityHeight <= 4320);
                return Boolean(option?.formatId) && Number.isInteger(height) && height >= 0 &&
                    height <= 4320 && Number.isInteger(qualityHeight) && inCategory;
            });
            selected = selectedCategory ? { ...options[selectedCategory], category: selectedCategory } : null;
        }
        if (!selected) throw new Error('No hay una opción de descarga vigente para la opción seleccionada.');
        item.selectedCategory = selectedCategory;
        item.selectedFormat = formatSummary(selected);
        const downloaded = await downloadVideo(targetUrl, selected, String(index + 1).padStart(2, '0') + '-' + id);
        item.download = { status: 'ok', ...downloaded };
        const actual = downloaded.ffprobe.video;
        item.download.qualityMatch = selectedCategory === 'provider'
            ? {
                selectedLabel: fieldValue(selected, 'label') ?? fieldValue(selected, 'quality'),
                resolutionDeclaredByProvider: false,
                actualWidth: Number(actual.width),
                actualHeight: Number(actual.height),
                matches: null
            }
            : {
                selectedWidth: fieldValue(selected, 'width'),
                selectedHeight: Number(selected.height || 0),
                actualWidth: Number(actual.width),
                actualHeight: Number(actual.height),
                matches: Number(selected.width) > 0
                    ? Number(selected.width) === Number(actual.width) && Number(selected.height) === Number(actual.height)
                    : Number(selected.height) === Number(actual.height)
            };
        report.summary.downloadsOk++;
        console.log('VIDEO_OK ' + id + ' selected=' +
            (selectedCategory === 'provider' ? (selected.label || selected.quality || 'provider-format') : (selected.width || '?') + 'x' + selected.height) +
            ' delivery=' + downloaded.delivery + ' actual=' + actual.width + 'x' + actual.height + ' bytes=' + downloaded.bytes);
    } catch (error) {
        const message = String(error?.message || error);
        if (/AUDIENCE_RESTRICTED|limitada a determinadas audiencias|This post may not be comfortable for some audiences|content isn't available to everyone/i.test(message)) {
            item.download = { status: 'restricted', error: message };
            report.summary.downloadsRestricted++;
            recordObservation('download_restricted', { videoId: id, error: message });
            console.log('VIDEO_RESTRICTED ' + id + ': la plataforma limitó el acceso a esta publicación.');
        } else if (/HTTP (?:429|502|503|504|522)|ETIMEDOUT|ECONNRESET|EAI_AGAIN|timeout|timed out/i.test(message)) {
            item.download = { status: 'inconclusive', error: message, causeClass: 'transient_provider_or_network_failure' };
            report.summary.downloadsInconclusive++;
            recordObservation('download_inconclusive', { videoId: id, causeClass: item.download.causeClass, error: message });
            console.warn('VIDEO_INCONCLUSIVE ' + id + ': fallo transitorio de proveedor/red; no se declara descarga válida.');
        } else {
            item.download = { status: 'failed', error: message };
            report.summary.downloadsFailed++;
            recordObservation('download_failed', { videoId: id, error: message });
            console.error('VIDEO_FAILED ' + id + ': ' + item.download.error);
        }
    } finally {
        const sampleResult = {
            index: item.index,
            videoId: id,
            creatorResolution: item.creatorResolution || { status: 'not_confirmed', reason: 'No se recibió información suficiente del creador.' },
            feed: { status: item.feed?.status, httpStatus: item.feed?.httpStatus ?? null, entryCount: item.feed?.entryCount ?? null, error: item.feed?.error ?? null, canonicalResolveError: item.feed?.canonicalResolveError ?? null, selectedEntryMatched: item.feed?.selectedEntryMatched ?? null },
            formats: { count: item.formats?.count ?? 0 },
            download: { status: item.download?.status, error: item.download?.error ?? null, causeClass: item.download?.causeClass ?? null }
        };
        recordObservation('sample_completed', sampleResult);
        console.log('SAMPLE_RESULT ' + JSON.stringify(safeDiagnosticValue(sampleResult)));
        writeReports();
    }
}

async function main() {
    if (!INPUT_URLS.length) throw new Error('No se configuraron enlaces de prueba.');
    for (let i = 0; i < INPUT_URLS.length; i++) await runOne(INPUT_URLS[i], i);
    writeReports();
    console.log('\nSUMMARY ' + JSON.stringify({
        ...report.summary,
        creatorResolutionFailed: report.summary.creatorResolutionFailed || 0,
        perSample: report.videos.map(item => ({
            index: item.index, videoId: item.label,
            creatorResolution: item.creatorResolution || null,
            feed: { status: item.feed?.status, httpStatus: item.feed?.httpStatus ?? null, error: item.feed?.error ?? null },
            download: { status: item.download?.status, error: item.download?.error ?? null, causeClass: item.download?.causeClass ?? null }
        }))
    }));
    console.log('Artifacts: ' + OUTPUT_DIR + ' (report.json, report.md, clean-observations.log, events.jsonl)');
    const minimumAuthors = Math.min(4, INPUT_URLS.length);
    if (!report.summary.downloadsOk || report.summary.authorResolved < minimumAuthors) {
        console.error('PROFILE_VALIDATION_FAILED downloadsOk=' + report.summary.downloadsOk + ' authors=' + report.summary.authorResolved + '/' + INPUT_URLS.length + ' minimum=' + minimumAuthors);
        process.exitCode = 1;
    }
}
main().catch(error => {
    report.fatalError = String(error?.message || error);
    writeReports();
    console.error(error);
    process.exitCode = 1;
});
