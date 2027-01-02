'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isAdvertisableVideoFormat, selectExactVideoFormat } = require('../download-quality-policy');

test('a GenDownload format with unknown dimensions or audio stays hidden until verified', () => {
    const unknown = {
        formatId: 'gendownload-4', height: 0, width: null,
        quality: 'Video', qualityUnverified: true, hasAudio: null
    };
    assert.equal(isAdvertisableVideoFormat(unknown), false);
    assert.equal(selectExactVideoFormat([unknown], 0, 'gendownload-4'), unknown, 'un enlace válido con calidad desconocida sigue siendo seleccionable');
    assert.throws(
        () => selectExactVideoFormat([unknown], 1080, 'gendownload-4'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE'
    );
    const verified = {
        ...unknown, height: 720, width: 1280,
        qualityUnverified: false, metadataVerified: true, hasAudio: true
    };
    assert.equal(isAdvertisableVideoFormat(verified), true);
    assert.equal(selectExactVideoFormat([verified], 720, 'gendownload-4'), verified);
});

test('unknown-resolution selection is never permitted without a verified exact format', () => {
    assert.throws(
        () => selectExactVideoFormat([{ formatId: 'gendownload-4', height: 0, qualityUnverified: true }], 0),
        error => error.code === 'INVALID_REQUESTED_QUALITY'
    );
});


test('Opción 2 publica las etiquetas originales de GenDownload como opciones independientes', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /providerOption === 2 && selectedProvider === 'gendownload'/);
    assert.match(server, /selectionMode: 'provider-format', category: 'provider', height: 0/);
    assert.match(server, /rawLabel: label, rawExt: ext, rawType: 'video'/);
    assert.match(server, /currentLabel !== String\(requestedTokenEntry\.rawLabel/);
    assert.match(server, /currentExt !== String\(requestedTokenEntry\.rawExt/);
    assert.match(ui, /const providerOptions = Array\.isArray\(data\.providerOptions\)/);
    assert.match(ui, /ejecutarDescargaDirecta\(0, format\.formatId, 'provider'\)/);
    assert.match(ui, /label\.textContent = String\(format\.label \|\| format\.quality/);
});

test('Opción 2 no inventa resolución ni audio para formatos originales incompletos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /Formato del proveedor · calidad no verificada/);
    assert.doesNotMatch(server, /height > 0 \? \(height \+ 'p'\)/);
    assert.match(server, /normalizedAudioCodec && !\['unknown', 'null'\]/);
    assert.match(server, /const hasAudio = rawField\(\['hasAudio', 'has_audio'\], typeof internalFormat\.hasAudio === 'boolean'/);
    assert.match(server, /rawPositiveField\(\['width', 'videoWidth'/);
    assert.match(server, /rawPositiveField\(\['height', 'videoHeight'/);
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8'), /if \(format\.hasAudio === false\) details\.push\('Sin audio'\)/);
    assert.match(server, /selected\.providerRawSelection = true/);
    assert.match(server, /if \(selected\.hasAudio === false && selected\.canCombineAudio === true\) \{/);
    assert.match(server, /if \(videoFile\.audio\) \{/);
});

test('GenDownload puede entregar directamente un vídeo mudo si el enlace es seguro y progresivo', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const downloadStart = server.indexOf('async function downloadGenDownloadVideo(');
    const downloadEnd = server.indexOf('\nasync function ', downloadStart + 10);
    const downloadBlock = server.slice(downloadStart, downloadEnd > downloadStart ? downloadEnd : undefined);
    assert.ok(downloadStart >= 0 && downloadEnd > downloadStart);
    assert.match(downloadBlock, /isAllowedGenDownloadStreamUrl/);
    assert.match(downloadBlock, /openPinnedStream/);
    assert.match(server, /route:'gendownload-secure-server-download'/);
    assert.doesNotMatch(server, /res\.redirect\(302, browserDirectUrl\)/);
});

test('Opción 2 no vuelve a categorías si GenDownload no entrega formatos originales', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /providerOptions,[\s\S]*?Esta opción no entregó enlaces de descarga\. Por favor, prueba otra opción\./);
    assert.match(ui, /if \(Array\.isArray\(data\.providerOptions\)\)/);
});


test('Opción 2 conserva variantes con la misma etiqueta si difieren sus metadatos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /rawFingerprint/);
    assert.match(server, /currentFingerprint !== String\(requestedTokenEntry\.rawFingerprint/);
    assert.match(ui, /providerOptions\.forEach\(format =>/);
    assert.doesNotMatch(ui, /seenProviderVariants|canonicalizeProviderOption/);
    assert.match(server, /providerIndex: Number\(providerFormat\.providerIndex\)/);
    assert.match(ui, /details\.push\(width \+ '×' \+ height \+ ' px'\)/);
    assert.match(ui, /details\.push\(Number\(format\.fps\) \+ ' fps'\)/);
    assert.match(ui, /format\.videoCodec/);
    assert.match(ui, /format\.audioBitrateKbps/);
});


test('GenDownload keeps separate original formats with identical visible metadata', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /providerOptions\.forEach\(format =>/);
    assert.doesNotMatch(ui, /distinctProviderOptions|seenProviderVariants/);
});

test('GenDownload inventories rejected URL hosts and reasons without recording signed URLs', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /\[gendownload format inventory\]/);
    assert.match(server, /urlHost: urlInfo\.host/);
    assert.match(server, /urlRejectionReason: urlInfo\.reason/);
});

test('GenDownload uses bounded extraction concurrency and configurable timeouts', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /MAX_CONCURRENT_GENDOWNLOAD_EXTRACTORS/);
    assert.match(server, /genDownloadExtractionSemaphore\.acquire/);
    assert.match(server, /GENDOWNLOAD_TIMEOUT_MS/);
    assert.match(server, /GENDOWNLOAD_HEADER_TIMEOUT_MS/);
    assert.match(server, /response_headers_timeout/);
    assert.doesNotMatch(server, /getGenDownloadInfo\(url, platform, signal, \{ timeoutMs: 120000/);
});


test('GenDownload does not discard an otherwise valid original video because its label is empty', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /Formato del proveedor · calidad no verificada/);
    assert.doesNotMatch(server, /if \(!label\.trim\(\)\) return null/);
});


test('GenDownload accepts supported original MKV and transport-stream video containers', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /mp4\|m4v\|webm\|mov\|mkv\|ts\|mts\|m2ts\|avi\|flv\|3gp\|mpeg\|mpg\|ogv/);
    assert.ok(server.includes("'video/x-matroska'"));
    assert.ok(server.includes("'video/mp2t'"));
    assert.ok(server.includes("'video/x-msvideo'"));
    assert.ok(server.includes("'application/x-matroska'"));
});


test('missing labels do not become fabricated resolution labels and unknown audio remains unknown', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /Formato del proveedor · calidad no verificada/);
    assert.match(server, /normalizedAudioCodec && !\['unknown', 'null'\]/);
    assert.match(server, /typeof format\?\.hasAudio === 'boolean'/);
});


test('GenDownload can classify a media link by its explicit container extension when type metadata is absent', () => {
    const { getGenDownloadFormatType } = require('../gendownload-policy');
    assert.equal(getGenDownloadFormatType({ ext: 'mkv' }), 'video');
    assert.equal(getGenDownloadFormatType({ ext: 'm4a' }), 'audio');
    assert.equal(getGenDownloadFormatType({}), '');
});


test('GenDownload audio tracks are not deduplicated when their metadata matches', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(server.includes("selectedProvider === 'gendownload' ? data.audioFormats : deduplicateAudioFormats"));
    assert.ok(server.includes("providerIndex: index, ext, ...audioMeta"));
    assert.ok(ui.includes("Number(data.providerOption) === 2"));
    assert.ok(ui.includes("renderTranscriptionAudioOptions(availableAudioFormats, data.transcriptionSource, Number(data.providerOption) === 2)"));
});


test('both info and formats endpoints preserve the original GenDownload audio list', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.equal((server.match(/selectedProvider === 'gendownload' \? data\.audioFormats : deduplicateAudioFormats/g) || []).length, 2);
});


test('audio-only GenDownload results do not report that every download link is unavailable', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.equal((server.match(/providerOptions\.length && !\(publicData\.audioFormats \|\| \[\]\)\.length/g) || []).length, 2);
});


test('missing GenDownload extensions are resolved from the downloaded response MIME, not guessed from quality', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("if (!currentProviderFormat.ext && received.contentType)"));
    assert.ok(server.includes("'video/x-matroska': 'mkv'"));
    assert.ok(server.includes("'video/quicktime': 'mov'"));
    assert.match(server, /gendownload missing extension resolved/);
});


test('upstream diagnostics repeat representative platforms and inventory CDN rejection causes safely', () => {
    const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'gendownload-diagnostic.js'), 'utf8');
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'gendownload-diagnostic.yml'), 'utf8');
    assert.match(script, /youtube-short-attempt-1/);
    assert.match(script, /youtube-short-attempt-2/);
    assert.match(script, /tiktok-post-attempt-1/);
    assert.match(script, /tiktok-post-attempt-2/);
    assert.match(script, /redgifs-control/);
    assert.match(script, /dQw4w9WgXcQ/);
    assert.match(script, /usableFormatResponses/);
    assert.match(script, /proxyPoolTelemetryAvailable/);
    assert.match(script, /rawBodyTruncated/);
    assert.match(script, /rawBodyBytes/);
    assert.match(script, /parsedJson: Object\.prototype\.hasOwnProperty\.call\(result, 'json'\)/);
    assert.match(script, /payloadType: !Object\.prototype\.hasOwnProperty/);
    assert.match(script, /sanitizedProviderPayload: safeDiagnosticValue\(payload\)/);
    assert.match(script, /sanitizedHealthPayload: safeDiagnosticValue\(payload\)/);
    assert.match(script, /urlHost: urlInfo\.host/);
    assert.match(script, /urlAllowedByApp: urlInfo\.allowed/);
    assert.match(script, /hostRejections/);
    assert.match(script, /proxyPool: proxy \? safeScalarObject\(proxy\) : null/);
    assert.match(workflow, /timeout-minutes: 25/);
    assert.match(workflow, /default: \"120000\"/);
    assert.match(workflow, /- \"90000\"/);
    assert.match(workflow, /retention-days: 30/);
});


test('GenDownload dimension parsing skips zero-valued aliases and preserves later valid dimensions', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("for (const key of ['height', 'resolutionHeight', 'videoHeight', 'resolution_height', 'video_height'])"));
    assert.ok(server.includes("for (const key of ['width', 'resolutionWidth', 'videoWidth', 'resolution_width', 'video_width'])"));
});


test('unknown GenDownload codecs are omitted rather than shown as real codec metadata', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("['unknown', 'none', 'null', 'n/a', 'not available']"));
    assert.match(server, /normalizeCodecMetadata\(rawField\(\['vcodec', 'videoCodec', 'video_codec'\]/);
    assert.match(server, /normalizeCodecMetadata\(rawField\(\['acodec', 'audioCodec', 'audio_codec'\]/);
});


test('GenDownload revalidates every audio and video redirect and logs the rejected CDN host', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("inspectGenDownloadStreamUrlPolicy(current)"));
    assert.ok(server.includes("[provider audio stream host rejected]"));
    assert.ok(server.includes("inspectGenDownloadStreamUrlPolicy(parsed.toString())"));
    assert.ok(server.includes("[provider video stream host rejected]"));
    assert.ok(server.includes("GENDOWNLOAD_REDIRECT_HOST_NOT_ALLOWED"));
});

test('GenDownload audio MIME is retained and used when the provider omitted its extension', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("output.contentType = response.headers.get('content-type') || null"));
    assert.ok(server.includes("audioExtensionByMime"));
    assert.ok(server.includes("'audio/mpeg': 'mp3'"));
    assert.ok(server.includes("sourceExt = detectedAudioExtension"));
});


test('GenDownload local admission queue has a configurable finite limit', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("MAX_QUEUED_GENDOWNLOAD_EXTRACTORS || '2'"));
    assert.ok(server.includes("admissionStats.active >= admissionStats.limit"));
    assert.ok(server.includes("admissionStats.queued >= MAX_QUEUED_GENDOWNLOAD_EXTRACTORS"));
    assert.ok(server.includes("GENDOWNLOAD_LOCAL_QUEUE_FULL"));
    assert.ok(server.includes("queueLimit: MAX_QUEUED_GENDOWNLOAD_EXTRACTORS"));
});


test('local GenDownload queue saturation is reported as a distinct 503, not provider incompatibility', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok((server.match(/buildGenDownloadPublicError\(error\)/g) || []).length >= 2);
    assert.equal((server.match(/GENDOWNLOAD_LOCAL_QUEUE_FULL/g) || []).length >= 2, true);
    assert.equal((server.match(/GENDOWNLOAD_QUEUE_TIMEOUT/g) || []).length >= 2, true);
    assert.ok(server.includes("status: 503, body:"));

});


test('upstream health diagnostics redact proxy endpoints, credentials and signed URLs', () => {
    const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'gendownload-diagnostic.js'), 'utf8');
    assert.match(script, /\(url\|endpoint\|server\|address\|ip\|token\|secret\|cookie\|auth\|password\|credential\|api\.\?key\)/i);
    assert.match(script, /redacted-credential/);
    assert.match(script, /redacted-url/);
});


test('upstream diagnostics include X and serialize per PR to avoid duplicate provider load', () => {
    const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'gendownload-diagnostic.js'), 'utf8');
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'gendownload-diagnostic.yml'), 'utf8');
    assert.match(script, /name: 'x-broadcast'/);
    assert.match(script, /GENDOWNLOAD_DIAGNOSTIC_URL_6/);
    assert.match(workflow, /github\.event\.pull_request\.number \|\| github\.ref/);
    assert.match(workflow, /cancel-in-progress: true/);
});


test('GenDownload queue, extraction and header deadlines are independent and correctly ordered', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const genStart = server.indexOf('async function getGenDownloadInfo(');
    const queueTimerIndex = server.indexOf('queueTimer = setTimeout', genStart);
    const admissionIndex = server.indexOf('genDownloadExtractionSemaphore.acquire', genStart);
    const totalTimerIndex = server.indexOf('timer = setTimeout', admissionIndex);
    const headerTimerIndex = server.indexOf('headerTimer = setTimeout', genStart);
    assert.ok(queueTimerIndex >= 0 && admissionIndex > queueTimerIndex &&
        totalTimerIndex > admissionIndex && headerTimerIndex > totalTimerIndex);
    assert.ok(server.includes("GENDOWNLOAD_QUEUE_TIMEOUT_MS || '90000'"));
});


test('GenDownload public options fall back from zero/null raw numeric aliases to validated normalized metadata', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("const rawPositiveField = (keys, fallback) =>"));
    assert.ok(server.includes("rawPositiveField(['width', 'videoWidth', 'resolutionWidth', 'video_width', 'resolution_width']"));
    assert.ok(server.includes("rawPositiveField(['height', 'videoHeight', 'resolutionHeight', 'video_height', 'resolution_height']"));
    assert.ok(server.includes("rawPositiveField(['filesize', 'fileSize', 'file_size'"));
    assert.ok(server.includes("rawPositiveField(['filesize_approx', 'filesizeApprox'"));
});


test('GenDownload video options preserve verified audio codec, bitrate, sample rate, bit depth and channels', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(server.includes("audioCodec: audioMeta.audioCodec, audioBitrateKbps: audioMeta.bitrateKbps"));
    assert.ok(server.includes("sampleRateHz: audioMeta.sampleRateHz, bitDepth: audioMeta.bitDepth"));
    assert.ok(server.includes("rawPositiveField(['bitsPerSample', 'bits_per_sample', 'bitDepth', 'bit_depth', 'sampleBitDepth']"));
    assert.ok(ui.includes("Math.round(Number(format.bitDepth)) + '-bit'"));
});


test('GenDownload uses the provider format note as a label only when the primary label fields are missing', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("[format?.label, format?.quality, format?.resolution, format?.format_note, format?.formatNote, format?.format]"));
});


test('GenDownload timeouts, upstream HTTP errors, network failures and empty formats have distinct public failure codes', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("GENDOWNLOAD_HEADER_TIMEOUT"));
    assert.ok(server.includes("GENDOWNLOAD_EXTRACTION_TIMEOUT"));
    assert.ok(server.includes("GENDOWNLOAD_NETWORK_ERROR"));
    assert.ok(server.includes("GENDOWNLOAD_NO_USABLE_FORMATS"));
    assert.ok(server.includes("GENDOWNLOAD_RATE_LIMITED"));
    assert.ok(server.includes("GENDOWNLOAD_UPSTREAM_TIMEOUT"));
    assert.ok(server.includes("GENDOWNLOAD_REQUEST_REJECTED"));
});


test('GenDownload audio transfer records response headers, redirects, retry phases and total timeout distinctly', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("GENDOWNLOAD_AUDIO_HEADERS_TIMEOUT"));
    assert.ok(server.includes("GENDOWNLOAD_AUDIO_TOTAL_TIMEOUT"));
    assert.ok(server.includes("[provider audio response headers]"));
    assert.ok(server.includes("[provider audio redirect]"));
    assert.ok(server.includes("errorCode: event.errorCode"));
    assert.ok(server.includes("phase: error?.phase || null"));
});

test('GenDownload video transfer has a distinct total deadline classification', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("GENDOWNLOAD_VIDEO_TOTAL_TIMEOUT"));
    assert.ok(server.includes("GENDOWNLOAD_BODY_IDLE_TIMEOUT"));
    assert.ok(server.includes("GENDOWNLOAD_FIRST_BYTE_TIMEOUT"));
});
