'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
    PLATFORM_PROVIDER_POLICIES,
    getPlatformProviderPolicy,
    canUseFallback,
    shouldFallbackWhenNoMuxedFormats,
    shouldFallbackOnEmptyResult
} = require('../platform-provider-policy');
const { getProviderUrlExpiresAt } = require('../download-expiration');

test('cada plataforma pública tiene un extractor principal explícito', () => {
    for (const [platform, policy] of Object.entries(PLATFORM_PROVIDER_POLICIES)) {
        assert.ok(['yt-dlp', 'gendownload'].includes(policy.primary), platform);
        assert.ok(Array.isArray(policy.fallbacks), platform);
    }
});

test('cada plataforma configurada prueba GenDownload si yt-dlp no ofrece calidad en ninguna etiqueta', () => {
    for (const platform of ['facebook', 'tiktok', 'instagram', 'x', 'douyin', 'reddit', 'generic']) {
        assert.equal(shouldFallbackWhenNoMuxedFormats(platform), true, platform);
    }
    assert.equal(shouldFallbackWhenNoMuxedFormats('youtube'), false);
});

test('X y Reddit no consultan GenDownload cuando yt-dlp termina correctamente sin vídeo ni audio', () => {
    assert.equal(shouldFallbackOnEmptyResult('x'), false);
    assert.equal(shouldFallbackOnEmptyResult('reddit'), false);
    for (const platform of ['tiktok', 'instagram', 'facebook', 'douyin', 'generic']) {
        assert.equal(shouldFallbackOnEmptyResult(platform), true, platform);
    }
});

test('X intenta resolver una imagen pública antes de clasificar la publicación como no descargable', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /if \(platform === 'x'\) \{[\s\S]*?getXPostImageInfo\(url, signal\)/);
    assert.match(server, /shouldFallbackOnEmptyResult\(platform\)/);
    assert.match(server, /provider fallback skipped for non-video post/);
});

test('cada plataforma conserva su propio criterio para desempatar calidades', () => {
    assert.equal(getPlatformProviderPolicy('tiktok').formatTieBreak, 'provider-order');
    assert.equal(getPlatformProviderPolicy('facebook').formatTieBreak, 'provider-order');
    assert.equal(getPlatformProviderPolicy('instagram').formatTieBreak, 'video-bitrate');
    assert.equal(getPlatformProviderPolicy('youtube').formatTieBreak, 'provider-order');
    assert.equal(getPlatformProviderPolicy('generic').formatTieBreak, 'bitrate');
});

test('el índice original del proveedor se conserva internamente y no se publica', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /all\.map\(\(f, providerIndex\) =>/);
    assert.match(server, /providerIndex: Number\(f\._providerIndex\)/);
    assert.match(server, /providerIndex: index/);
    assert.match(server, /'providerIndex', 'videoEvidenceVerified'/);
    assert.match(server, /buildPublicDownloadOptions\(internalFormats, selectablePublicFormats, data\.formats, platform\)/);
    assert.match(server, /buildPublicDownloadOptions\(\s*internalFormats, selectablePublicFormats, job\.cacheEntry\.data\.formats/);
});

test('Instagram y X exigen URL o manifest si yt-dlp omite el códec de vídeo', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /const mayInferVideoWithoutCodec = !\['instagram', 'x'\]\.includes\(platform\)/);
    assert.match(server, /hasDimensions && \(mayInferVideoWithoutCodec \|\| hasPublicStreamReference\)/);
});

test('GenDownload solo acepta pistas separadas verificables cuando no hay calidad muxed en ninguna etiqueta', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /const hasMergeableVideo = Array\.isArray\(data\?\.formats\)/);
    assert.match(server, /data\.formats\.some\(isMergeFallbackVideoFormat\)/);
    assert.match(server, /external\.providerAudioFormats/);
    assert.match(server, /!formats\.some\(mayContainMuxedVideo\)/);
    assert.match(server, /fallbackCategories = fallback\?\.formats/);
    assert.match(server, /Object\.keys\(fallbackCategories\)\.length > 0/);
});

test('el fallback solo se conserva si puede ofrecer una categoría de calidad', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /shouldFallbackWhenNoMuxedFormats\(platform\)/);
    assert.match(server, /fallbackCategories = fallback\?\.formats/);
    assert.match(server, /const primaryCategories = selectQualityCategories\(formats, formats, platform\)/);
    assert.match(server, /const fallbackHasMuxedQuality = Object\.values\(fallbackCategories\)[\s\S]*?if \(fallbackHasMuxedQuality \|\|[\s\S]*?return fallback;/);
    assert.match(server, /Keep the primary provider when it already offers a split-track option/);
});

test('TikTok usa yt-dlp y activa GenDownload directamente si falla', () => {
    const policy = getPlatformProviderPolicy('tiktok');
    assert.equal(policy.primary, 'yt-dlp');
    assert.deepEqual(policy.fallbacks, ['gendownload']);
    assert.equal(canUseFallback('tiktok', 'gendownload'), true);
    assert.equal(canUseFallback('tiktok', 'tiktok-web'), false);
});

test('YouTube usa exclusivamente GenDownload sin proveedor secundario', () => {
    const policy = getPlatformProviderPolicy('youtube');
    assert.equal(policy.metadataProvider, 'gendownload');
    assert.equal(policy.primary, 'gendownload');
    assert.deepEqual(policy.fallbacks, []);
    assert.equal(canUseFallback('youtube', 'yt-dlp'), false);
});

test('los respaldos externos solo están permitidos en plataformas declaradas', () => {
    for (const platform of ['instagram', 'facebook', 'x', 'douyin']) {
        assert.equal(canUseFallback(platform, 'gendownload'), true, platform);
    }
    assert.equal(canUseFallback('youtube', 'yt-dlp'), false, 'YouTube no tiene proveedor secundario');
    assert.equal(getPlatformProviderPolicy('youtube').primary, 'gendownload');
    for (const platform of ['reddit', 'xhamster', 'pornhub', 'xvideos', 'redgifs', 'adult_extra', 'generic']) {
        assert.equal(canUseFallback(platform, 'gendownload'), true, platform);
        assert.deepEqual(getPlatformProviderPolicy(platform).fallbacks, ['gendownload'], platform);
    }
    assert.equal(canUseFallback('unknown', 'cobalt'), false);
});

test('la API oficial de YouTube es una ficha separada y nunca se fusiona con proveedores de formatos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const apiRouteStart = source.indexOf("app.post('/api/info'");
    const apiRouteCall = source.indexOf('const apiInfo = await getYouTubeApiInfo(url)', apiRouteStart);
    const getInfoStart = source.indexOf('async function getInfo(');
    const getInfoEnd = source.indexOf("app.get('/api/download-status", getInfoStart);
    assert.ok(apiRouteStart > getInfoStart);
    assert.ok(apiRouteCall > apiRouteStart);
    assert.doesNotMatch(source.slice(getInfoStart, getInfoEnd), /youtubeApiInfo|youtubeApiInfo\.title|combined/);
    assert.match(source.slice(apiRouteStart), /source: 'youtube_data_api'/);
});
test('la prueba de capacidad de Render aísla tres descargas simultáneas de 1080p', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'render-provider-capacity.yml'), 'utf8');
    assert.ok(workflow.includes('simultaneousDownloadRequests: 3'));
    assert.ok(workflow.includes('configuredMaxActiveDownloads: 2'));
    assert.ok(workflow.includes("consumeDownload('audio'"));
    assert.match(workflow, /consumeDownload\(\s*'video-/);
    assert.ok(workflow.includes('x-actual-height'));
    assert.match(workflow, /execFileSync\('ffprobe'/);
    assert.ok(workflow.includes('FFprobe found'));
    assert.ok(workflow.includes('1080p exacto'));
    assert.ok(workflow.includes('workflow_dispatch:'));
    assert.ok(workflow.includes('descargar-online-instagram-test.onrender.com'));
    assert.doesNotMatch(workflow, /descargar-online\.onrender\.com/);
    assert.doesNotMatch(workflow, /transcribeFromSource|api\/transcription|transcriptionResults/);
    assert.ok(workflow.includes('EXPECTED_COMMIT: ' + '$' + '{{ github.sha }}'));
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes('commit: process.env.RENDER_GIT_COMMIT || null'));
});

test('el script Node de la prueba de capacidad compila antes de llegar a producción', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'render-provider-capacity.yml'), 'utf8');
    const match = workflow.match(/node <<'NODE'\n([\s\S]*?)\n\s+NODE/);
    assert.ok(match, 'debe existir un bloque Node ejecutable');
    const script = match[1].split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
    assert.doesNotThrow(() => new (require('node:vm').Script)(script));
});

test('las búsquedas de subtítulos de transcripción comparten el semáforo global de yt-dlp', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const manager = fs.readFileSync(path.join(__dirname, '..', 'transcription', 'manager.js'), 'utf8');
    assert.match(server, /createTranscriptionRouter\(\{ resolveSource: resolveAudioSourceForTranscription, ytDlpSemaphore: ytDlpExtractionSemaphore \}\)/);
    assert.match(manager, /options\.ytDlpSemaphore\.acquire/);
    assert.match(manager, /extractorSlot\?\.release\(\)/);
    assert.match(manager, /yt_dlp_extractor_slot_queued/);
    assert.match(manager, /yt_dlp_extractor_slot_acquired/);
});

test('el E2E de proveedores ejecuta la revisión de la PR en un servidor local aislado', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'provider-tests.yml'), 'utf8');
    assert.ok(workflow.includes('DOWNLOADER_BASE_URL: http://127.0.0.1:3000'));
    assert.ok(workflow.includes('node server.js'));
    assert.ok(workflow.includes('PROVIDER_OPTION:'));
    assert.ok(workflow.includes('workflow_dispatch:'));
    assert.doesNotMatch(workflow, /EXPECTED_RENDER_COMMIT|descargar-online\\.onrender\\.com/);
});

test('la selección de calidad usa una política centralizada y nunca degrada la resolución', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const policy = fs.readFileSync(path.join(__dirname, '..', 'download-quality-policy.js'), 'utf8');
    assert.match(source, /selectExactVideoFormat\(info\.formats, height, requestedFormatId, platform\)/);
    assert.match(policy, /format\.formatId\) === token && Number\(format\.height\) === height/);
    assert.match(policy, /EXACT_QUALITY_UNAVAILABLE/);
    assert.match(policy, /SELECTED_FORMAT_UNAVAILABLE/);
    assert.doesNotMatch(policy, /lowerOrEqual|height\) <= height/);
});

test('la descarga valida con FFprobe la calidad anunciada o las dimensiones descubiertas antes de enviar el archivo', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const validation = source.indexOf('const qualityVerification = selected.qualityUnverified === true');
    const headers = source.indexOf("res.setHeader('X-Actual-Height', String(finalProbe.height))");
    const send = source.indexOf('await pipelineAsync(fs.createReadStream(finalPath), res)', validation);
    assert.ok(validation >= 0, 'la calidad o las dimensiones se verifican con FFprobe');
    assert.match(source, /assertDeliveredVideoHeight\(Number\(selected\.height \|\| selectedHeight\), finalProbe\.height/);
    assert.match(source, /assertDetectedVideoDimensions\(finalProbe\.height, finalProbe\.width\)/);
    assert.ok(headers > validation, 'las cabeceras se publican después de validar');
    assert.ok(send > validation, 'el archivo no se envía antes de validar la calidad');
    assert.match(source, /require\('\.\/media-quality'\)/);
    assert.match(source, /if \(!finalProbe\?\.video\) throw new Error/);
});

test('todas las extracciones yt-dlp comparten un semáforo global y las descargas conservan su propia cola', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /const ytDlpExtractionSemaphore = createSemaphore\(MAX_CONCURRENT_YTDLP_EXTRACTORS\)/);
    assert.match(source, /async function runYtDlp\(args, options = \{\}\) \{[\s\S]*?ytDlpExtractionSemaphore\.acquire\(options\.signal/);
    assert.equal((source.match(/await runBinary\(/g) || []).length, 4,
        'el wrapper global y las tres rutas principales usan el ejecutor con semáforo');
    assert.match(source, /runAudioDownloadWithInstagramRetry/);
    const retry = fs.readFileSync(path.join(__dirname, '..', 'instagram-audio-retry.js'), 'utf8');
    assert.match(retry, /platform !== 'instagram' \|\| !isInstagramEmptyMediaError\(primaryError\)/,
        'el único reintento se limita a Instagram y a la respuesta multimedia vacía');
    assert.match(retry, /download\(refreshedSelection, 1\)/,
        'el reintento vuelve a descargar una sola vez la misma pista identificada');
    assert.match(source, /await runBinary\(args, \{ timeoutMs: 12 \* 60 \* 1000, signal \}\)/);
    assert.match(source, /await runBinary\(args, \{[\s\S]*?timeoutMs: 12 \* 60 \* 1000, signal: timeout\.signal, redactStderr: true/);
    assert.match(source, /await runBinary\(attemptArgs, \{ timeoutMs: 12 \* 60 \* 1000, signal: controller\.signal \}\)/);
});

test('la matriz ejecuta un proveedor por plataforma y no habilita fallback de YouTube', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const probeSource = fs.readFileSync(path.join(__dirname, '..', 'gendownload-format-probe.js'), 'utf8');
    const providerAttemptStart = source.indexOf('const tryGenDownloadProvider = async');
    const providerAttemptEnd = source.indexOf('// YouTube tiene un único proveedor', providerAttemptStart);
    const providerAttempt = source.slice(providerAttemptStart, providerAttemptEnd);
    assert.match(providerAttempt, /if \(selectedProvider === 'yt-dlp' \|\| genDownloadAttempted \|\|/);
    assert.match(providerAttempt, /providerPolicy\.primary !== 'gendownload'/);
    assert.match(providerAttempt, /!canUseFallback\(platform, 'gendownload'\)/);
    assert.match(providerAttempt, /return null;/);
    assert.equal((source.match(/getGenDownloadInfo\(url, platform, providerSignal, \{/g) || []).length, 1);
    assert.doesNotMatch(source, /require\(['"]\.\/provider-race['"]\)/);
    assert.doesNotMatch(source, /raceProviders\s*\(/);
    const getInfoStart = source.indexOf('async function getInfo(');
    const youtubeStart = source.indexOf("if (platform === 'youtube') {", getInfoStart);
    const youtubeEnd = source.indexOf("\n    const extractArgs", youtubeStart);
    const youtubeBlock = source.slice(youtubeStart, youtubeEnd);
    assert.match(youtubeBlock, /tryGenDownloadProvider\('GenDownload es el proveedor exclusivo de YouTube'/);
    assert.match(youtubeBlock, /if \(result\) return result/);
    assert.match(youtubeBlock, /throw error/);
    assert.doesNotMatch(youtubeBlock, /runYtDlp\(/);
    assert.doesNotMatch(source.slice(youtubeStart), /downloadYoutubeGenDownloadFallback/);
    assert.match(source, /const GENDOWNLOAD_ANALYSIS_BUDGET_MS = 15000/);
    assert.match(source, /probeGenDownloadFormats\(probeFormats/);
    assert.match(probeSource, /const DEFAULT_BUDGET_MS = 15000/);
});
test('los bloqueos de yt-dlp no impiden probar GenDownload como proveedor independiente', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function getInfo(');
    const end = source.indexOf("app.get('/api/download-status", start);
    const getInfo = source.slice(start, end);
    const catchStart = getInfo.indexOf('} catch (primaryError) {');
    const fallbackCall = getInfo.indexOf('const fallback = await tryIndependentProviderFallback({', catchStart);
    assert.ok(catchStart >= 0 && fallbackCall > catchStart,
        'GenDownload debe probarse después de un fallo de yt-dlp');
    assert.match(getInfo.slice(fallbackCall), /fallback: reason => tryGenDownloadProvider\(reason\)/,
        'el helper debe ejecutar el proveedor secundario real configurado');
    assert.doesNotMatch(getInfo.slice(catchStart, fallbackCall), /provider fallback skipped|audienceRestricted/,
        'un bloqueo o restricción reportada por yt-dlp no debe cancelar el intento independiente');
    const youtubeStart = getInfo.indexOf("if (platform === 'youtube') {");
    const youtubeEnd = getInfo.indexOf('const extractArgs', youtubeStart);
    const youtube = getInfo.slice(youtubeStart, youtubeEnd);
    assert.doesNotMatch(youtube, /runYtDlp\(/,
        'YouTube conserva GenDownload como proveedor exclusivo');
});

test('los permisos de vídeo conservan solo la identidad de selección y fuerzan una extracción fresca al descargar', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /const PUBLIC_FORMAT_PERMISSION_TTL_MS = 5 \* 60 \* 1000/);
    assert.match(server, /type: 'video', sourceUrl, formatId: internalId, diagnosticId, providerName, expiresAt: permissionExpiresAt/);
    assert.match(server, /readSelectionToken\(requestedPublicFormatId, getSelectionTokenSecret\(\), 'video'\)/);
    assert.doesNotMatch(server, /cacheEntry:\s*tokenCacheEntry|requestedCacheEntry|tokenEntry\.cacheEntry/);
    assert.match(server, /const info = await getInfo\(url, platform, true, downloadAbortController\.signal/);
    assert.match(server, /const providerContext = providerContextByData\.get\(info\)/);
    assert.match(server, /providerContext\?\.providerFormats/);
    assert.match(server, /providerContextByData\.get\(info\)\?\.providerAudioFormats/);
    assert.match(server, /const refreshedInfo = await getTikTokWebInfo\(url, parentSignal\)/);
    assert.doesNotMatch(server, /infoCache|INFO_CACHE_TTL|tiktokDirectCache/);
});

test('GenDownload mantiene /api/stream secuencial en la ruta segura del servidor', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /async function downloadGenDownloadVideo\(url, destination, signal, options = \{\}\)/);
    assert.match(source, /isAllowedGenDownloadStreamUrl\(providerFormat\.url\)/);
    assert.match(source, /reason: 'sequential_stream_endpoint_requires_server_delivery'/);
    assert.match(source, /sequential_stream_endpoint_requires_server_delivery/);
    assert.match(source, /new URL\(providerFormat\.url\)\.pathname/);
    assert.match(source, /res\.redirect\(302, browserDirectUrl\)/);
    assert.match(source, /gendownload-secure-server-download/);
    assert.match(source, /const downloadResult = providerDownloadResult \|\| await downloadWithHeight/);
    assert.match(source, /firstByteTimeoutMs: 60000/);
});

test('yt-dlp solo se entrega directamente para formatos progresivos HTTPS completos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const policy = fs.readFileSync(path.join(__dirname, '..', 'browser-direct-delivery.js'), 'utf8');
    assert.match(source, /rawFormatsById/);
    assert.match(source, /getBestProgressiveDirectFormat\(rawFormats, selected\)/);
    assert.match(policy, /isBrowserManagedHeader/);
    assert.match(policy, /selected_format_id_missing/);
    assert.match(policy, /requires_headers/);
    assert.match(source, /exact analyzed winner/);
    assert.match(source, /selected\.hasAudio === false && selected\.canCombineAudio === true/);
    assert.match(source, /merge_fallback_requires_server_delivery/);
    assert.match(source, /: await getBrowserDirectDecision\(url, platform, selected, downloadAbortController\.signal, info\)/);
    assert.match(source, /selectors\.push\(formatId \+ '\+bestaudio'\)/);
    assert.match(policy, /format\.fragments/);
    assert.match(policy, /format\.http_headers/);
    assert.match(policy, /parsed\.protocol !== 'https:'/);
    assert.match(policy, /format\.has_drm/);
});

test('el reempaquetado MP4 usa temporales, límites, protocolos locales y copia de streams', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function remuxFragmentedMp4(');
    const end = source.indexOf('function openGenDownloadAudioStream(', start);
    const block = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(block, /path\.relative\(root, inputRealPath\)/);
    assert.match(block, /512 \* 1024 \* 1024/);
    assert.match(block, /'-protocol_whitelist', 'file,pipe'/);
    assert.match(block, /'-c', 'copy'/);
    assert.match(block, /\.partial/);
    assert.match(block, /await fs\.promises\.rename\(partialPath, outputPath\)/);
    assert.match(block, /isFragmentedMp4\(partialPath\)/);
    assert.match(block, /outputProbe\.videoLevel !== sourceProbe\.videoLevel/);
});

test('FFmpeg y FFprobe tienen cancelación, terminación forzada y límites de salida', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ffmpegStart = source.indexOf('function runFfmpeg(');
    const ffmpegEnd = source.indexOf('async function resolveAudioSourceForTranscription', ffmpegStart);
    const ffmpeg = source.slice(ffmpegStart, ffmpegEnd);
    assert.match(ffmpeg, /child\.kill\('SIGTERM'\)/);
    assert.match(ffmpeg, /child\.kill\('SIGKILL'\)/);
    assert.match(ffmpeg, /options\.signal\?\.removeEventListener/);
    const probeStart = source.indexOf('async function probeMedia(');
    const probeEnd = source.indexOf('async function remuxFragmentedMp4(', probeStart);
    const probe = source.slice(probeStart, probeEnd);
    assert.match(probe, /timeoutMs/);
    assert.match(probe, /1024 \* 1024/);
    assert.match(probe, /protocol_whitelist/);
});

test('yt-dlp conserva formatos de vídeo con dimensiones aunque falte el códec', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function normalizeFormats(');
    const end = source.indexOf('\\nfunction normalizeAudioFormats', start);
    const block = source.slice(start, end);
    assert.match(block, /hasDimensions && \(mayInferVideoWithoutCodec \|\| hasPublicStreamReference\)/);
    assert.match(block, /_normalizedWidth: width/);
    assert.match(block, /vcodec: String\(f\._normalizedVcodec \|\| 'unknown'\)/);
});

test('los metadatos de audio desconocidos no se presentan como ausencia de audio', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /hasAudio: f\.acodec === 'none' \? false : \(f\.acodec \? true : null\)/);
    assert.match(source, /selected\.hasAudio === false/);
    assert.match(source, /else if \(formatId\) \{[\s\S]*?selectors\.push\(formatId\);/);
});

test('la interfaz presenta solo Estándar, HD y 2K sin exponer detalles técnicos', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(ui, /qualityScore|bestQualityFormat|canEstimateQuality|recomendada/);
    assert.match(ui, /const categories = \[/);
    assert.match(ui, /\['standard', 'Estándar', 'Descargar'\]/);
    assert.match(ui, /\['hd', 'HD', 'Descargar HD'\]/);
    assert.match(ui, /\['twoK', 'Ultra', 'Descargar Ultra'\]/);
    assert.doesNotMatch(ui, /const bitrateKbps = Number\(f\.bitrateKbps/);
});

test('TikTok creator feeds retry the public profile through the native sec_uid identifier', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /getTikTokCreatorFromVideoUrl\(url, \{ forceNative: true, resolveVideoUrl: resolveTikTokVideoUrlForMetadata \}\)/);
    assert.match(source, /addCandidate\('tiktokuser:' \+ internalChannelId\)/);
    assert.match(source, /channelId: authorData\.internal\?\.channelId/);
    assert.match(source, /nativeAuthorData\.internal\?\.channelId/);
});

test('TikTok short-link resolver uses yt-dlp only to obtain a canonical public URL', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function resolveTikTokVideoUrlForMetadata(sourceUrl) {');
    const end = source.indexOf("app.post('/api/creator/feed'", start);
    assert.ok(start >= 0 && end > start);
    const resolverSource = source.slice(start, end);
    let capturedArgs = [];
    let capturedOptions = null;
    const context = {
        URL,
        isTikTokVideoUrl: value => {
            try {
                const parsed = new URL(value);
                return parsed.protocol === 'https:' &&
                    (parsed.hostname === 'tiktok.com' || parsed.hostname.endsWith('.tiktok.com')) &&
                    (/^\/@[A-Za-z0-9._-]+\/(?:video|photo)\/\d+/.test(parsed.pathname) ||
                     ['vt.tiktok.com', 'vm.tiktok.com'].includes(parsed.hostname));
            } catch { return false; }
        },
        buildBaseArgs: () => ({ jsRuntimes: 'deno', userAgent: 'TikTok test UA' }),
        runYtDlp: async (args, options) => {
            capturedArgs = args;
            capturedOptions = options;
            return { stdout: JSON.stringify({ webpage_url: 'https://www.tiktok.com/@creator/video/123456789' }) };
        }
    };
    const resolve = vm.runInNewContext(resolverSource + '\nresolveTikTokVideoUrlForMetadata;', context);
    const result = await resolve('https://vt.tiktok.com/ZSG1kJyxA/');
    assert.equal(result, 'https://www.tiktok.com/@creator/video/123456789');
    assert.equal(capturedOptions.timeoutMs, 45000);
    assert.ok(capturedArgs.includes('--dump-single-json'));
    assert.ok(capturedArgs.includes('deno'));
    assert.ok(capturedArgs.includes('TikTok test UA'));
    assert.ok(!capturedArgs.includes('--cookies'));
    const routeStart = source.indexOf("app.post('/api/creator/feed'");
    const route = source.slice(routeStart);
    assert.match(route, /getTikTokCreatorFromVideoUrl\(url, \{ resolveVideoUrl: resolveTikTokVideoUrlForMetadata \}\)/);
    assert.match(route, /forceNative: true, resolveVideoUrl: resolveTikTokVideoUrlForMetadata/);
});

test('TikTok audience-gated posts receive a restricted classification', () => {
    const { classifyExtractionFailure } = require('../extraction-errors');
    const classified = classifyExtractionFailure('tiktok', 'This post may not be comfortable for some audiences');
    assert.equal(classified.code, 'AUDIENCE_RESTRICTED');
    assert.match(classified.message, /TikTok indica que esta publicación está limitada a determinadas audiencias/);
});

test('Opción 1 conserva categorías completas y Opción 2 permite vídeos mudos originales', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(ui, /downloadOptions/);
    assert.match(ui, /if \(format\.hasAudio === false\) details\.push\('Sin audio'\)/);
    assert.match(server, /selected\.providerRawSelection = true/);
    assert.match(server, /if \(videoFile\.audio \|\| selected\.providerRawSelection === true\)/);
    assert.match(server, /video-audio-last-resort-mux/);
    const formatPolicy = fs.readFileSync(path.join(__dirname, '..', 'download-quality-policy.js'), 'utf8');
    assert.match(formatPolicy, /hasEmbeddedAudio/);
    const youtubeInfoStart = server.indexOf('async function getInfo(');
    const youtubeInfoEnd = server.indexOf("app.get('/api/download-status", youtubeInfoStart);
    const youtubeInfo = server.slice(youtubeInfoStart, youtubeInfoEnd);
    assert.match(youtubeInfo, /GenDownload es el proveedor exclusivo de YouTube/);
    assert.doesNotMatch(youtubeInfo, /youtube:player_client=ios,web_safari|YouTube bloqueó yt-dlp/);
});

test('Opción 2 solo marca Sin audio cuando el proveedor lo declara explícitamente', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /if \(format\.hasAudio === false\) details\.push\('Sin audio'\)/);
    assert.doesNotMatch(ui, /if \(!format\.hasAudio\).*Sin audio/);
    const policy = fs.readFileSync(path.join(__dirname, '..', 'download-quality-policy.js'), 'utf8');
    assert.match(policy, /hasEmbeddedAudio/);
    assert.match(policy, /format\?\.hasAudio === false/);
});

test('los proveedores alternativos no inventan que una calidad tiene audio', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const tiktokStart = source.indexOf('async function getTikTokWebInfo(');
    const tiktokEnd = source.indexOf('async function downloadTikTokDirect(', tiktokStart);
    const tiktokBlock = source.slice(tiktokStart, tiktokEnd);
    assert.match(tiktokBlock, /hasAudio: typeof video\.hasAudio === 'boolean' \? video\.hasAudio : null/);
    const genStart = source.indexOf('async function getGenDownloadInfo(');
    const genEnd = source.indexOf('async function ', genStart + 10);
    const genBlock = source.slice(genStart, genEnd);
    assert.match(genBlock, /format\?\.hasAudio === false/);
    assert.match(genBlock, /format\?\.hasAudio === true \? true : null/);
    const cobaltStart = source.indexOf("extractionProvider: 'cobalt'");
    const cobaltBlock = source.slice(Math.max(0, cobaltStart - 700), cobaltStart);
    assert.match(cobaltBlock, /hasAudio: typeof payload\.hasAudio === 'boolean' \? payload\.hasAudio : null/);
    assert.doesNotMatch(tiktokBlock, /hasAudio: true/);
    assert.doesNotMatch(genBlock, /hasAudio: true/);
    assert.doesNotMatch(cobaltBlock, /hasAudio: true/);
});


test('Opción 1 conserva su política de pistas y Opción 2 permite vídeos mudos originales', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(server, /finalizeOriginalStreams/);
    assert.match(server, /selected\.hasAudio === false && selected\.canCombineAudio === true/);
    assert.match(server, /formatId \+ '\+bestaudio'/);
    assert.match(server, /downloadOptions: buildPublicDownloadOptions\(/);
    assert.match(server, /selected\.providerRawSelection = true/);
    assert.match(server, /if \(videoFile\.audio \|\| selected\.providerRawSelection === true\)/);
    assert.match(ui, /if \(format\.hasAudio === false\) details\.push\('Sin audio'\)/);
});

test('los formatos de yt-dlp y GenDownload conservan el orden del proveedor', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const normalizeStart = source.indexOf('function normalizeFormats(');
    const normalizeEnd = source.indexOf('\nfunction isAllowedGenDownloadStreamUrl', normalizeStart);
    assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart);
    const normalizeBlock = source.slice(normalizeStart, normalizeEnd);
    assert.match(normalizeBlock, /return candidates\.map\(f =>/);
    assert.doesNotMatch(normalizeBlock, /group\.sort|selected\.sort|visualBitrate/);
    const genStart = source.indexOf('async function getGenDownloadInfo(');
    const genEnd = source.indexOf('\nasync function ', genStart + 10);
    assert.ok(genStart >= 0 && genEnd > genStart);
    const genBlock = source.slice(genStart, genEnd);
    assert.match(genBlock, /\}\)\.filter\(Boolean\);/);
    assert.doesNotMatch(genBlock, /\}\)\.filter\(Boolean\)\.sort/);
});


test('las descargas con audio integrado conservan el archivo original sin transcodificar', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /agentDecision = 'archivo_original_passthrough_sin_conversion'/);
    assert.match(source, /if \(videoFile\.audio \|\| selected\.providerRawSelection === true\) \{[\s\S]*?finalPath = videoFile\.path;/);
    assert.doesNotMatch(source, /libx264|libx265|videoNeedsTranscode|audioNeedsTranscode|shouldDownscale/);
    assert.doesNotMatch(source, /scale=-2:/);
});

test('el servidor solo une pistas separadas como último recurso', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.doesNotMatch(source, /finalizeOriginalStreams/);
    assert.match(source, /selected\.hasAudio === false && selected\.canCombineAudio === true/);
    assert.match(source, /formatId \+ '\+bestaudio'/);
    assert.match(source, /video-audio-last-resort-mux/);
    assert.match(source, /-c', 'copy'/);
    assert.match(source, /No existe una pista de audio separada verificable/);
});
test('la respuesta conserva el MIME y la extensión del archivo final', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /mimeByExtension\[finalExtension\] \|\| 'application\/octet-stream'/);
    assert.match(source, /contentDisposition\(info\.title, finalProbe\.height, finalExtension\)/);
});


test('YouTube mantiene el estado de análisis sin ejecutar proveedores en paralelo', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /youtubeExtractionStatuses\.size > 512/);
    assert.match(server, /app\.get\('\/api\/formats\/status\/:diagnosticId'/);
    assert.match(server, /role: providerPolicy\.primary === 'gendownload' \? 'primary' : 'fallback'/);
    assert.doesNotMatch(server, /YTDLP_INSTRUMENTED_BINARY|YTDLP_NETWORK_DIAGNOSTICS|activeNetworkRequests/);
    assert.doesNotMatch(server, /raceProviders\s*\(/);
    assert.match(ui, /pollYoutubeFormatsStatus\(data\.diagnosticId, analyzedUrl, formatsController\)/);
    assert.match(ui, /fa-circle-notch fa-spin text-amber-200/);
    assert.doesNotMatch(ui, /02:00|restantes\.|130000|formatsTimeout/);
});

test('Opción 1 conserva las categorías y Opción 2 muestra metadatos originales de GenDownload', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /const categories = \[/);
    assert.match(ui, /label\.textContent = format\.qualityLabel \|\| title/);
    assert.match(ui, /expirationNotice\(format\)/);
    assert.match(ui, /downloadOptions/);
    assert.match(ui, /formatsController\.signal/);
    assert.match(ui, /pollYoutubeFormatsStatus\(data\.diagnosticId, analyzedUrl, formatsController\)/);
    assert.match(ui, /youtubeFormatsPollTimer = setInterval/);
    assert.match(ui, /fa-circle-notch fa-spin text-2xl text-amber-200/);
    assert.match(ui, /const details = \[\]/);
    assert.match(ui, /distinctProviderOptions\.forEach/);
    assert.match(ui, /format\.technicalExtras/);
});

test('normalizar formatos no inventa resolución, códec ni extensión cuando faltan', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /quality: f\.width && f\.height \? String\(f\.width\) \+ '×' \+ String\(f\.height\) : ''/);
    assert.match(source, /ext: f\.ext \|\| ''/);
    assert.match(source, /f\.vcodec && f\.vcodec !== 'unknown' \? f\.vcodec : ''/);
});

test('el renderizador presenta únicamente las tres categorías disponibles', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('const categories = [');
    const end = ui.indexOf('availableCategories.forEach', start);
    assert.ok(start >= 0 && end > start, 'debe existir el renderizador de categorías');
    const renderer = ui.slice(start, ui.indexOf('formatsList.appendChild(row)', end));
    assert.match(renderer, /standard/);
    assert.match(renderer, /hd/);
    assert.match(renderer, /twoK/);
    assert.match(ui, /ejecutarDescargaDirecta\(format\.height, format\.formatId, key\)/);
});

test('la interfaz usa nombres de categoría y conserva la utilidad de dimensiones para otros componentes', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const helper = fs.readFileSync(path.join(__dirname, '..', 'public', 'video-resolution.js'), 'utf8');
    assert.doesNotMatch(ui, /getVideoResolutionLabel\(f\)/);
    assert.match(ui, /label\.textContent = format\.qualityLabel \|\| title/);
    assert.match(helper, /Math\.min\(width, height\)/);
    assert.match(helper, /if \(quality\) return quality/);
    assert.match(helper, /W: .* px/);
    assert.match(helper, /H: .* px/);
});

test('las pruebas reales de descarga usan muestras actuales y ejecutan E2E remoto con opción 2 también en PR', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'provider-tests.yml'), 'utf8');
    assert.match(workflow, /pull_request:\s*\n\s*branches:\s*\n\s*- main/);
    const start = workflow.indexOf('  real-download:');
    assert.ok(start >= 0, 'debe existir el job de descargas reales');
    const remoteJob = workflow.slice(start);
    assert.match(remoteJob, /github\.event_name == 'pull_request'/);
    assert.ok(remoteJob.includes("PROVIDER_OPTION: ${{ inputs.provider_option || (github.ref == 'refs/heads/main' && '1') || '2' }}"));
    assert.match(remoteJob, /github\.ref == 'refs\/heads\/main'/);
    assert.match(remoteJob, /Start this PR revision locally/);
    assert.match(remoteJob, /DOWNLOADER_BASE_URL: http:\/\/127\.0\.0\.1:3000/);
    assert.ok(remoteJob.includes("PROVIDER_OPTION: ${{ inputs.provider_option || (github.ref == 'refs/heads/main' && '1') || '2' }}"));
    assert.doesNotMatch(remoteJob, /descargar-online\.onrender\.com|DOWNLOADER_REMOTE_SERVICE/);
    for (const platform of ['YOUTUBE', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'X']) {
        assert.match(remoteJob, new RegExp('TEST_' + platform + '_URL:'));
    }
});
test('el informe E2E verifica dimensiones reales con FFprobe aunque el proveedor solo dé un nivel de calidad', () => {
    const source = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(source, /verifiedByFfprobe:\s*true/);
    assert.match(source, /qualityTier:\s*String\(selected\.quality\s*\|\|\s*''\)/);
    assert.match(source, /FFprobe verificó/);
    assert.match(source, /no pudo verificar las dimensiones reales/);
});

test('la interfaz no duplica variantes porque el servidor entrega un formato por categoría', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('const options = data.downloadOptions');
    const end = ui.indexOf('availableCategories.forEach', start);
    assert.ok(start >= 0 && end > start);
    const renderer = ui.slice(start, end);
    assert.match(renderer, /const categories = \[/);
    assert.doesNotMatch(renderer, /availableFormats\.forEach|const fingerprint = value/);
});

test('GenDownload de YouTube dispone de hasta 120 segundos por defecto', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.equal((source.match(/GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \|\| '120000'/g) || []).length, 1, 'el timeout real debe usar 120 segundos');
    assert.match(source, /Math\.max\(4000, Math\.min\(120000, configuredYoutubeTimeout\)\)/);
});

test('los botones de audio y transcripción comparten la tarjeta del resultado', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const resultStart = ui.indexOf('<div id="resultContainer"');
    const actionRow = ui.indexOf('<div id="mediaActionRow"');
    const resultEnd = ui.indexOf('<!-- Guía de uso: separada del descargador', resultStart);
    const audioButton = ui.indexOf('id="downloadAudioButton"');
    const transcriptionButton = ui.indexOf('id="openTranscriptionButton"');
    const guide = ui.indexOf('<section id="howToUse"');
    assert.ok(resultStart >= 0 && actionRow > resultStart && actionRow < resultEnd);
    assert.ok(audioButton > actionRow && audioButton < resultEnd);
    assert.ok(transcriptionButton > actionRow && transcriptionButton < resultEnd);
    assert.ok(transcriptionButton < guide, 'el botón de transcripción no debe quedar en la guía');
    assert.match(ui, /audioButton\.dataset\.mode = availableAudioFormats\.length > 1 \? 'menu' : 'direct'/);
    assert.match(ui, /transcriptionActionWrap'\)\.hidden = isImage/);
    assert.ok(ui.indexOf('id="mediaActionRow"') > ui.indexOf('id="formatsList"'));
    assert.ok(ui.indexOf('id="mediaActionRow"') < ui.indexOf('id="commentsSection"'));
    assert.match(ui, /id="downloadProgressBar"/);
    assert.match(ui, /id="downloadProgressPercent"/);
    assert.doesNotMatch(ui, /Trabajando en ello/);
});

test('las opciones de audio se deduplican con una huella técnica que ignora solo formatId', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'audio-format-fingerprint.js'), 'utf8');
    const start = source.indexOf('function audioFormatFingerprint(');
    const end = source.indexOf('module.exports', start);
    const block = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(block, /filter\(key => !\['formatId', 'providerUrlExpiresAt', 'permissionExpiresAt'\]\.includes\(key\)\)/);
    assert.ok(block.includes('Object.keys(item)'));
    assert.match(block, /createHash\('sha256'\)/);
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(ui.includes('function deduplicateAudioChoices(formats)'));
    assert.ok(ui.includes("Object.keys(value).filter(key => !['formatId', 'providerUrlExpiresAt', 'permissionExpiresAt'].includes(key))"));
});
test('los menús de audio y transcripción solo muestran atributos técnicos existentes', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(ui, /audioTechnicalLabel\(format/);
    assert.match(ui, /format\.audioCodec/);
    assert.match(ui, /format\.bitrateKbps/);
    assert.match(ui, /format\.sampleRateHz/);
    assert.match(ui, /format\.bitDepth/);
    assert.match(ui, /format\.channels/);
    const audioLabelStart = ui.indexOf('function audioTechnicalLabel(');
    const audioLabelEnd = ui.indexOf('function deduplicateAudioChoices(', audioLabelStart);
    assert.ok(audioLabelStart >= 0 && audioLabelEnd > audioLabelStart);
    assert.doesNotMatch(ui.slice(audioLabelStart, audioLabelEnd), /format\.quality/);
    assert.doesNotMatch(ui, /calidad alta|calidad media|calidad baja/i);
    assert.match(ui, /sourceTab\.hidden = !available/);
    assert.match(server, /sampleRateHz:/);
    assert.match(server, /bitDepth:/);
    assert.match(server, /channels:/);
    assert.doesNotMatch(server.slice(server.indexOf('function normalizeAudioFormats'), server.indexOf('function isAllowedGenDownloadStreamUrl')), /quality:/);
});

test('la transcripción desde enlace usa tokens de pista opacos y no acepta URLs del cliente', () => {
    const router = fs.readFileSync(path.join(__dirname, '..', 'transcription', 'router.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /const AUDIO_SELECTION_TOKEN_TTL_MS = 30 \* 60 \* 1000/);
    assert.match(server, /createSelectionToken\(/);
    assert.match(server, /SELECTION_TOKEN_SECRET/);
    assert.match(server, /getTemporaryPermissionExpiresAt\(now, AUDIO_SELECTION_TOKEN_TTL_MS\)/);
    assert.match(server, /availableAudioFormats\.find\(f => audioFormatFingerprint\(f\) === tokenEntry\.fingerprint\)/);
    assert.match(router, /router\.post\('\/jobs\/from-source'/);
    assert.match(router, /options\.resolveSource\(formatId\)/);
    assert.match(router, /\^\[a-f0-9\]\{36\}\$/);
    assert.match(server, /publicTranscriptionSourceTokens\.get\(token\)/);
    assert.match(server, /readSelectionToken\(token, getSelectionTokenSecret\(\), 'audio'\)/);
    assert.doesNotMatch(server, /publicAudioFormatTokens/);
    assert.match(server, /app\.post\('\/api\/transcription\/source-token'/);
    assert.match(server, /allowTranscriptionSourceTokenRequest\(req\)/);
    assert.match(server, /transcriptionSourceTokenRateLimits = new Map\(\)/);
    assert.doesNotMatch(server, /rateLimit\(/);
    assert.match(server, /toPublicTranscriptionSource\(url\)/);
    assert.match(server, /await assertPublicHttpUrl\(url\)/);
    assert.match(server, /gendownload extraction request started/);
    assert.match(server, /gendownload extraction response received/);
    assert.match(server, /gendownload extraction request failed/);
    assert.match(ui, /requestIndependentTranscriptionSource\(analyzedUrl, formatsController\.signal\)/);
    assert.match(ui, /transcriptionSource,\s*infoOnly: false/);
    assert.match(server, /fingerprint: audioFormatFingerprint\(result\)/);
    assert.match(server, /type: 'audio', sourceUrl, formatId: internalId/);
    assert.match(server, /X-Extraction-Provider/);
    assert.match(server, /X-Download-Provider/);
    assert.match(server, /X-Audio-Provider/);
    const sourceStart = server.indexOf('async function resolveAudioSourceForTranscription(formatToken)');
    const sourceEnd = server.indexOf("\napp.post('/api/download-audio'", sourceStart);
    const sourceResolver = server.slice(sourceStart, sourceEnd);
    assert.match(server, /getTranscriptionFormatSelector\(tokenEntry\.formatId\)/);
    assert.match(sourceResolver, /ytDlpExtractionSemaphore\.acquire\(timeout\.signal/);
    assert.match(sourceResolver, /provider: 'yt-dlp'/);
    assert.doesNotMatch(sourceResolver, /getInfo\(|openGenDownloadAudioStream|providerAudioFormats|isAllowedGenDownloadStreamUrl/);
    assert.match(server, /await assertPublicHttpUrl\(url\)/);
    assert.match(server, /app\.use\('\/api\/transcription', createTranscriptionRouter\(\{ resolveSource: resolveAudioSourceForTranscription, ytDlpSemaphore: ytDlpExtractionSemaphore \}\)\)/);
});

test('la normalización de pistas de audio conserva únicamente metadatos técnicos reales', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function normalizeAudioFormats(');
    const end = source.indexOf('\nfunction isAllowedGenDownloadStreamUrl', start);
    const normalize = new Function('getProviderUrlExpiresAt', source.slice(start, end) + '; return normalizeAudioFormats;')(getProviderUrlExpiresAt);
    const formats = normalize({ formats: [
        { format_id: 'aac-a', vcodec: 'none', acodec: 'aac', abr: 128, asr: 44100, audio_channels: 2, bits_per_sample: 16, ext: 'm4a' },
        { format_id: 'opus-a', vcodec: 'none', acodec: 'opus', abr: 160, asr: 48000, audio_channels: 2, ext: 'webm' },
        { format_id: 'video', vcodec: 'avc1', acodec: 'none', ext: 'mp4' }
    ] });
    assert.equal(formats.length, 2);
    assert.equal(formats[0].bitrateKbps, 128);
    assert.equal(formats[0].sampleRateHz, 44100);
    assert.equal(formats[0].bitDepth, 16);
    assert.equal(formats[0].channels, 2);
    assert.equal(Object.hasOwn(formats[0], 'quality'), false);
    assert.equal(formats[1].sampleRateHz, 48000);
    assert.equal(formats[1].bitDepth, null);
});


test('solo el trabajo de transcripción activo puede actualizar el estado visible', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = html.indexOf('function pollTranscription(jobId, runToken) {');
    const end = html.indexOf("document.getElementById('startTranscriptionButton')", start);
    const poll = html.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.ok(poll.includes('const isCurrentRun = () => runToken === transcriptionRunToken && jobId === transcriptionJobId'));
    assert.ok(poll.split('if (!isCurrentRun()) return;').length - 1 >= 2,
        'debe descartar respuestas viejas antes y después de consultar el servidor');
    assert.ok(poll.includes('if (isCurrentRun()) transcriptionPollTimer = setTimeout(check, 2000);'));
    const startHandler = html.slice(end, html.indexOf("transcriptionDownload?.addEventListener", end));
    assert.ok(startHandler.includes('const runToken = ++transcriptionRunToken'));
    assert.ok(startHandler.includes("transcriptionJobId = ''"));
    assert.ok(startHandler.includes('if (runToken !== transcriptionRunToken) return'));
    assert.ok(!html.includes('Whisper recibirá esta pista directamente. FFmpeg preparará el audio internamente'));
    assert.ok(!html.includes('No se convierte previamente a MP3'));
});

test('audio y vídeo informan etapas específicas y marcan 100% al iniciar la descarga', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const audioStart = server.indexOf("app.post('/api/download-audio'");
    const audioEnd = server.indexOf("\napp.post('/api/download-best'", audioStart);
    const videoStart = server.indexOf("app.post('/api/download-best'");
    const videoEnd = server.indexOf("\napp.get('*'", videoStart);
    assert.ok(audioStart >= 0 && audioEnd > audioStart);
    assert.ok(videoStart >= 0 && videoEnd > videoStart);
    const audio = server.slice(audioStart, audioEnd);
    const video = server.slice(videoStart, videoEnd);
    for (const stage of ['conectando al servidor', 'esperando proveedor', 'obteniendo audio', 'preparando audio']) {
        assert.ok(audio.includes(stage), 'audio debe incluir ' + stage);
    }
    for (const stage of ['conectando al servidor', 'esperando proveedor', 'obteniendo video', 'preparando video']) {
        assert.ok(video.includes(stage), 'vídeo debe incluir ' + stage);
    }
    assert.match(audio, /status:'completed',phase:'descarga iniciada',percent:100/);
    assert.match(video, /status: 'completed', phase: 'descarga iniciada', percent: 100/);
    assert.match(html, /'preparando descarga': isAudio \? 'Preparando audio' : 'Preparando descarga'/);
    assert.match(html, /'conectando al servidor': isAudio \? 'Conectando para obtener audio' : 'Conectando al servidor'/);
    assert.match(html, /'esperando proveedor': isAudio \? 'Esperando fuente de audio' : 'Esperando proveedor'/);
    assert.match(html, /'obteniendo audio': 'Obteniendo audio'/);
    assert.match(html, /'preparando audio': 'Preparando audio'/);
    assert.match(html, /'obteniendo video': isAudio \? 'Obteniendo audio' : 'Obteniendo vídeo'/);
    assert.match(html, /'preparando video': isAudio \? 'Preparando audio' : 'Preparando vídeo'/);
    assert.match(html, /'descarga iniciada': isAudio \? 'Descarga de audio iniciada' : 'Descarga iniciada'/);
    assert.doesNotMatch(html, /Enviando MP3 al dispositivo|Convirtiendo a MP3/);
    assert.doesNotMatch(audio, /audioProgressStream|enviando MP3/);
    assert.doesNotMatch(video, /progressStream|enviando al dispositivo/);
});


test('la extracción instrumentada limita estados y protege DNS y procesos sin alterar la cola', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const wrapper = fs.readFileSync(path.join(__dirname, '..', 'yt_dlp_instrumented.py'), 'utf8');
    assert.match(server, /youtubeExtractionStatuses\.size > 512/);
    assert.match(server, /stderrLineBuffer\.length > 16 \* 1024/);
    assert.match(server, /resolveAndAssertPublicHost/);
    assert.match(wrapper, /install_public_dns_guard/);
    assert.match(wrapper, /address\.is_global/);
    assert.match(server, /const downloadSemaphore = createSemaphore\(MAX_ACTIVE_DOWNLOADS\)/);
    assert.match(server, /function acquireDownloadSlot\(signal\)/);
    assert.match(server, /sourceSlot = await ytDlpExtractionSemaphore\.acquire\(timeout\.signal/);
    assert.match(server, /sourceSlot\.release\(\)/);
    assert.match(server, /slot = await acquireDownloadSlot\(controller\.signal\)/);
    assert.match(server, /slot = await acquireDownloadSlot\(downloadAbortController\.signal\)/);
});


test('las redirecciones de TikTok se validan salto a salto antes de abrir el destino', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /async function fetchValidatedPublicUrl/);
    assert.match(server, /redirect: 'manual'/);
    assert.match(server, /validateUrl: parsed => parsed\.protocol === 'https:' && isTikTokHost/);
    assert.match(server, /validateUrl: parsed => parsed\.protocol === 'https:' && isTikTokMediaUrl/);
    assert.doesNotMatch(server.slice(server.indexOf('async function getTikTokWebInfo'), server.indexOf('async function downloadTikTokDirect')), /redirect: 'follow'/);
});


test('yt-dlp limita sus conexiones HTTP abiertas sin cambiar la cola de Render', () => {
    const wrapper = fs.readFileSync(path.join(__dirname, '..', 'yt_dlp_instrumented.py'), 'utf8');
    assert.match(wrapper, /BoundedSemaphore/);
    assert.match(wrapper, /max_inflight=8/);
    assert.match(wrapper, /semaphore\.acquire\(timeout=10\)/);
    assert.match(wrapper, /release_slot\(meta\)/);
    assert.match(wrapper, /semaphore\.release\(\)/);
});

test('YouTube uses GenDownload exclusively without a yt-dlp fallback', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const policy = getPlatformProviderPolicy('youtube');
    const youtubeStart = server.indexOf('async function getInfo(');
    const genDownloadPrimary = server.indexOf("const result = await tryGenDownloadProvider('GenDownload es el proveedor exclusivo de YouTube')", youtubeStart);
    const firstYtDlpCall = server.indexOf('const result = await runYtDlp(extractArgs', youtubeStart);
    assert.equal(policy.primary, 'gendownload');
    assert.deepEqual(policy.fallbacks, []);
    assert.ok(youtubeStart >= 0 && genDownloadPrimary > youtubeStart);
    assert.ok(firstYtDlpCall > genDownloadPrimary, 'el bloque de yt-dlp está después del retorno/throw exclusivo');
    const youtubeBlockEnd = server.indexOf('\n    try {', genDownloadPrimary);
    assert.match(server.slice(genDownloadPrimary, youtubeBlockEnd), /throw error/);
    assert.doesNotMatch(server, /raceProviders\s*\(/);
    assert.doesNotMatch(server, /sourceLabel:\s*'GenDownload'/);
    assert.doesNotMatch(ui, /if \(f\.sourceLabel\) details\.push/);
    assert.doesNotMatch(ui, /GenDownload ya están disponibles|etiqueta original de GenDownload|name === 'gendownload' \? 'GenDownload'/);
    assert.match(ui, /quality-loading-track/);
    assert.match(ui, /inset:0; overflow:hidden/);
    assert.match(ui, /quality-row-label, \.quality-row-action/);
    assert.doesNotMatch(ui, /pb-6/);
    assert.match(ui, /qualitySlashSweep/);
    assert.match(ui, /qualitySlashSecond/);
    assert.match(ui, /for \(const \[key, value\] of Object\.entries\(data\)\)/);
});

test('la prueba E2E registra el proveedor de cada formato', () => {
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(e2e, /provider:f\.sourceLabel\|\|null/);
    assert.match(e2e, /Proveedor \| ID de selección/);
});

test('el runtime de yt-dlp instala una sola copia Python con impersonación curl_cffi', () => {
    const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /yt-dlp\[default,curl-cffi\]/);
    assert.match(dockerfile, /python -m yt_dlp --list-impersonate-targets/);
    assert.match(dockerfile, /YTDLP_BINARY=\/app\/yt_dlp_instrumented\.py/);
    assert.doesNotMatch(dockerfile, /yt-dlp_linux|\/usr\/local\/bin\/yt-dlp|update-ytdlp\.sh/);
});

test('GenDownload verifica audio y dimensiones con enlaces de inspección separados de la descarga', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const probe = fs.readFileSync(path.join(__dirname, '..', 'gendownload-format-probe.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(server.includes("require('./gendownload-format-probe')"));
    assert.ok(server.includes('startGenDownloadAnalysis(url, diagnosticId, providerContext)'));
    assert.doesNotMatch(server.slice(server.indexOf('async function getGenDownloadInfo('), server.indexOf('async function getCobaltDirectInfo(')), /await probeGenDownloadFormats/);
    assert.ok(server.includes('const probeExtraction = await getGenDownloadInfo'));
    assert.ok(server.includes('fresh.url === original.url'));
    assert.ok(server.includes('originalDownloadUrlsPreserved: true'));
    assert.ok(server.includes('[download verified format metadata attached]'));
    assert.ok(server.includes('analysisJob.cacheEntry.data.formats'));
    assert.ok(server.includes('hasAudio: verified.hasAudio === true'));
    assert.ok(server.includes('probeAudioAvailable: verified.hasAudio === true'));
    assert.ok(server.includes('hasAudio: false') || server.includes("acodec: verified.hasAudio === true ? format.acodec : 'none'"));
    assert.ok(server.includes('downloadOptions: buildPublicDownloadOptions('));
    assert.ok(server.includes("metadataVerificationIncomplete: job.status === 'partial'"));
    assert.ok(ui.includes('metadataVerificationIncomplete: status.metadataVerificationIncomplete'));
    assert.ok(server.includes('const verifiedById = new Map((analysisJob.cacheEntry.data.formats || [])'));
    assert.ok(server.includes('format.width = Number(metadata.width || 0)'));
    assert.ok(server.includes('format.height = Number(metadata.height || 0)'));
    assert.ok(server.includes('applyGenDownloadProbeSnapshot(analysisCacheEntry, probed)'));
    assert.ok(server.includes("console.info('[gendownload remote probe success]'"));
    assert.ok(server.includes("console.info('[gendownload remote probe summary]'"));
    assert.ok(server.includes('concurrency: 2'));
    assert.ok(server.includes('GENDOWNLOAD_ANALYSIS_BUDGET_MS = 15000'));
    assert.ok(probe.includes('const DEFAULT_BUDGET_MS = 15000'));
    assert.ok(server.includes("app.post('/api/formats/analysis/:diagnosticId/cancel'"));
    assert.ok(probe.includes('if (batchController.signal.aborted) return;'));
    assert.ok(probe.includes('const failures = (hostHeaderTimeouts.get(hostname) || 0) + 1'));
    assert.ok(probe.includes('if (failures >= 2) unresponsiveHosts.add(hostname)'));
    assert.ok(probe.includes("reason: 'host_unresponsive'"));
    assert.doesNotMatch(probe, /batchController\.abort\(error\)/);
    assert.ok(probe.includes('qualityUnverified: true'));
    assert.ok(probe.includes('metadataVerified: true'));
    assert.ok(probe.includes('const remoteProbeSemaphore = createSemaphore(4)'));
    assert.ok(probe.includes('remoteProbeSemaphore.setPaused(Boolean(paused))'));
    assert.ok(server.includes('setRemoteProbeAdmissionPaused(event.paused)'));
    assert.ok(server.includes('assertDeliveredVideoHeight(Number(selected.height || selectedHeight), finalProbe.height'));
    assert.ok(server.includes("analysisController.abort(new Error('El cliente cerró la solicitud.'))"));
    assert.ok(server.includes('analysisController.signal, diagnosticId'));
    assert.ok(ui.includes('downloadOptions: status.downloadOptions || {}'));
    assert.ok(ui.includes('startGenDownloadAnalysisPolling(data.analysisId, currentUrl, initialResult)'));
    assert.ok(ui.includes('startGenDownloadAnalysisPolling(formatsData.analysisId, analyzedUrl, mergedData)'));
    assert.ok(ui.includes('stopYoutubeFormatsStatus();'));
});

test('GenDownload download telemetry verifies that the selected muxed file includes audio', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.ok(server.includes('responseHeadersMs: responseHeadersAt-startedAt'));
    assert.ok(server.includes('firstByteMs: firstByteAt ? firstByteAt-startedAt : null'));
    assert.ok(server.includes('bodyTransferMs: firstByteAt ? Date.now()-firstByteAt : null'));
    assert.ok(server.includes('GENDOWNLOAD_FIRST_BYTE_TIMEOUT'));
    assert.ok(server.includes('GENDOWNLOAD_BODY_IDLE_TIMEOUT'));
    assert.doesNotMatch(server, /downloadYoutubeGenDownloadFallback/);
    assert.ok(e2e.includes('analysisWarmup'));
    assert.ok(server.includes('transferTimings: received.transferTimings'));
    assert.ok(e2e.includes('p.download.providerTransfer'));
    assert.ok(e2e.includes('MUXED_FORMATS_VERIFIED'));
    assert.ok(e2e.includes('format.hasAudio!==true'));
    assert.ok(e2e.includes('if(!audioStream&&option!==2)'), 'Opción 2 permite conservar vídeo original sin pista de audio');
    assert.ok(e2e.includes('if(!audioStream&&option!==2)throw new Error'), 'Opción 1 sigue exigiendo audio integrado');
});

test('las categorías se presentan en orden Estándar, HD y 2K', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('const categories = [');
    const end = ui.indexOf('availableCategories.forEach', start);
    assert.ok(start >= 0 && end > start);
    const categoryBlock = ui.slice(start, end);
    assert.ok(categoryBlock.indexOf('standard') < categoryBlock.indexOf('hd'));
    assert.ok(categoryBlock.indexOf('hd') < categoryBlock.indexOf('twoK'));
    assert.ok(ui.includes('downloadOptions: status.downloadOptions || {}'));
});

test('YouTube muestra skeleton y usa dimensiones detectadas por FFprobe para etiquetar formatos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(server.includes('startGenDownloadAnalysis(url, diagnosticId, providerContext)'));
    assert.doesNotMatch(server.slice(server.indexOf('async function getGenDownloadInfo('), server.indexOf('async function getCobaltDirectInfo(')), /await probeGenDownloadFormats/);
    assert.ok(server.includes('format.detectedWidth = metadata.detectedWidth || null'));
    assert.ok(server.includes('format.detectedHeight = metadata.detectedHeight || null'));
    assert.ok(server.includes('assertDeliveredVideoHeight(Number(selected.height || selectedHeight), finalProbe.height'));
    assert.ok(ui.includes('startGenDownloadAnalysisPolling(data.analysisId, currentUrl, initialResult)'));
    assert.ok(ui.includes('startGenDownloadAnalysisPolling(formatsData.analysisId, analyzedUrl, mergedData)'));
    assert.ok(ui.includes('quality-loading-track'));
    assert.ok(ui.includes('inset:0; overflow:hidden'));
    assert.ok(ui.includes('quality-row-label, .quality-row-action'));
    assert.ok(ui.includes('fa-circle-notch fa-spin text-2xl text-amber-200'));
    assert.ok(!ui.includes('Estado actualizado recientemente'));
    assert.doesNotMatch(ui, /dataset\.remoteProbeNote/);
    assert.ok(ui.includes('metadataVerificationPending: Boolean(formatsData.analysisId) || formatsData.metadataVerificationPending === true'));
    assert.ok(ui.includes("fetch('/api/formats/analysis/' + encodeURIComponent(id) + '/cancel'"));
    assert.ok(ui.includes('qualitySlashSweep'));
    assert.ok(ui.includes('qualitySlashSecond'));
    assert.ok(ui.includes('const receivedFormats = Array.isArray(data.formats) ? data.formats : []'));
});


test('YouTube no instala PO Tokens obsoletos y mantiene separada la política de cookies', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const docker = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    const entrypoint = fs.readFileSync(path.join(__dirname, '..', 'entrypoint.sh'), 'utf8');
    const cookieStart = server.indexOf('function cookieFileArgs(platform)');
    const cookieEnd = server.indexOf('\nfunction buildBaseArgs', cookieStart);
    assert.ok(cookieStart >= 0 && cookieEnd > cookieStart);
    const cookiePolicy = server.slice(cookieStart, cookieEnd);
    assert.ok(cookiePolicy.includes("platform === 'youtube'"));
    assert.ok(cookiePolicy.includes("return [];"));
    assert.ok(cookiePolicy.includes('const cookieFile = process.env.YTDLP_COOKIES_FILE'));
    assert.ok(!cookiePolicy.includes('YOUTUBE_COOKIES_FILE'));
    assert.doesNotMatch(docker + entrypoint + server, /bgutil|PO Token|player_client=mweb|4416|logYoutubePoTokenDiagnostics/i);
    assert.ok(server.includes("jsRuntimes: 'deno'"));
});

test('cada proveedor de extracción dispone de su propio límite de 120 segundos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const genAttemptStart = source.indexOf('const tryGenDownloadProvider = async');
    const genAttemptEnd = source.indexOf('// YouTube tiene un único proveedor', genAttemptStart);
    const genAttempt = source.slice(genAttemptStart, genAttemptEnd);
    assert.match(genAttempt, /timeoutMs: 120000/);

    const ytAttemptStart = source.indexOf("console.info('[extractor attempt]'");
    const ytAttemptEnd = source.indexOf('output = JSON.parse(result.stdout)', ytAttemptStart);
    const ytAttempt = source.slice(ytAttemptStart, ytAttemptEnd);
    assert.match(ytAttempt, /timeoutMs: 120000/);
    assert.match(ytAttempt, /runYtDlp\(extractArgs, \{ timeoutMs: 120000, signal \}\)/);
    assert.doesNotMatch(genAttempt, /timeoutMs: platform === 'youtube' \? 120000 : undefined/);
});


test('el informe E2E atribuye el proveedor por cabecera y redacta permisos temporales', () => {
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(e2e, /cabecera HTTP X-Extraction-Provider/);
    assert.match(e2e, /item\.provider=p\.extractionProvider/);
    assert.match(e2e, /function redactSelectionTokens/);
    assert.match(e2e, /selection-token-redacted/);
    assert.match(e2e, /Los identificadores de selección se redactan/);
});


test('la API no anuncia opciones de calidad sin archivo seleccionable y la UI omite categorías vacías', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(source, /downloadOptions: buildPublicDownloadOptions\(/);
    assert.match(source, /\.filter\(\(\[, format\]\) => Boolean\(format\)\)/);
    assert.match(ui, /const availableCategories = categories\.filter/);
    assert.match(ui, /Number\.isInteger\(height\) && height >= 0 && height <= 4320/);
    assert.match(ui, /const tierHeight = Number\(format\?\.qualityHeight\)/);
    assert.match(ui, /tierHeight >= 144 && tierHeight <= 699/);
    assert.match(ui, /tierHeight >= 700 && tierHeight <= 1439/);
    assert.match(ui, /tierHeight >= 1440 && tierHeight <= 4320/);
    assert.match(ui, /availableCategories\.forEach/);
    assert.match(ui, /hasDownloadOptions = availableCategories\.length > 0/);
});


test('todos los catálogos públicos separan archivos muxed de opciones split-track de último recurso', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /const selectablePublicFormats = internalFormats\s*\.map\(format => toPublicFormat/);
    assert.match(source, /const formats = internalFormats\.filter\(isAdvertisableVideoFormat\)/);
    assert.match(source, /const publicFormats = Array\.isArray\(data\.formats\)[\s\S]*?internalFormats\.filter\(isAdvertisableVideoFormat\)/);
    assert.match(source, /downloadOptions: buildPublicDownloadOptions\(\s*internalFormats, selectablePublicFormats/);
});


test('las opciones de audio de /api/formats reciben un token vinculado a la URL original', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const routeStart = source.indexOf("app.post('/api/formats'");
    const routeEnd = source.indexOf('function validHeight(', routeStart);
    assert.ok(routeStart >= 0 && routeEnd > routeStart);
    const route = source.slice(routeStart, routeEnd);
    assert.match(route, /audioFormats:\s*deduplicateAudioFormats\(data\.audioFormats\)\.map\(format\s*=>\s*\{/);
    assert.match(route, /providerContext\?\.providerAudioFormats\?\.find/);
    assert.match(route, /String\(item\.formatId\) === String\(format\.formatId\)/);
    assert.match(route, /toPublicAudioFormat\(format, url, providerAudioFormat, data\.title, selectedProvider, diagnosticId\)/);
});


test('un desafío de inicio de sesión no se clasifica como contenido privado o restringido', () => {
    const { classifyExtractionFailure } = require('../extraction-errors');
    const classified = classifyExtractionFailure('tiktok', 'Login required; please sign in to continue');
    assert.equal(classified.code, 'LOGIN_REQUIRED');
    assert.equal(classified.availability, 'unknown');
    assert.match(classified.message, /no confirma que la publicación sea privada o esté restringida/);
});


test('E2E descarga todas las opciones de audio devueltas después del análisis y conserva diagnóstico por opción', () => {
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(e2e, /for\(const \[audioIndex,audioSelected\] of audioFormats\.entries\(\)\)/);
    assert.match(e2e, /\/api\/download-audio/);
    assert.match(e2e, /p\.audio\.results\.push\(item\)/);
    assert.match(e2e, /audioProbe\.streams\?\.find\(stream=>stream\.codec_type==='audio'\)/);
    assert.match(e2e, /p\.audio\.success=passed===audioFormats\.length/);
    assert.match(e2e, /p\.audio\.partialSuccess=passed>0&&passed<audioFormats\.length/);
    assert.match(e2e, /Detalle de cada opción de audio/);
    assert.match(e2e, /tierHeight>=144&&tierHeight<=699/);
    assert.match(e2e, /tierHeight>=700&&tierHeight<=1439/);
});


test('las auditorías consumen todos los enlaces distintos configurados, sin truncarlos a cuatro', () => {
    for (const file of ['platform-download-audit.js', 'platform-metadata-audit.js']) {
        const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
        assert.match(source, /PLATFORM_AUDIT_EXTRA_URLS_JSON/);
        assert.match(source, /fingerprintDistinctUrl/);
        assert.doesNotMatch(source, /\.slice\(0,\s*4\)/);
    }
});

test('GenDownload refreshes stale video stream URLs after 404/410 and timeouts on every supported platform', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('const refreshableStreamFailure = providerError &&');
    const end = source.indexOf('if (!received && refreshableStreamFailure &&', start);
    assert.ok(start >= 0 && end > start, 'la decisión de renovar debe existir');
    const decision = source.slice(start, end);
    assert.match(decision, /GENDOWNLOAD_HTTP_\(\?:404\|410\|5\\d\\d\)/);
    assert.match(decision, /GENDOWNLOAD_\(\?:HEADERS\|FIRST_BYTE\|SOCKET_IDLE\|BODY_IDLE\)_TIMEOUT/);
    assert.doesNotMatch(decision, /platform === 'youtube'/);
    assert.match(source, /error\.status = status/);
});

test('video download permissions are bound to the exact winning label and dimensions', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /categoryToken = createSelectionToken\(\{/);
    assert.match(server, /category,\s*height: Number\(format\.height\),\s*qualityHeight: Number\(format\.qualityHeight\)/);
    assert.match(server, /if \(!requestedPublicFormatId\)/);
    assert.match(server, /tokenEntry\.category !== requestedCategory/);
    assert.match(server, /Number\(tokenEntry\.height\) !== height/);
    assert.match(server, /selected = selectExactVideoFormat\(info\.formats, height, requestedFormatId, platform\)/);
    assert.match(server, /if \(isProviderFormatSelection\)[\s\S]*?currentProviderFormat\.rawType !== 'video'/);
    assert.match(server, /Number\(requestedTokenEntry\.qualityHeight\) !== getQualityHeight\(selected\)/);
});

test('GenDownload stream refresh cannot change the selected format dimensions', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /refreshedCandidate = refreshedProviderFormats\.find\(item =>\s*String\(item\.formatId\) === String\(selected\.formatId\)\s*\)/);
    assert.match(server, /const sameReportedDimensions =/);
    assert.match(server, /expectedReportedHeight === refreshedReportedHeight/);
    assert.match(server, /expectedReportedWidth === refreshedReportedWidth/);
    assert.match(server, /sameReportedDimensions/);
    assert.match(server, /refreshedCandidate\.label[\s\S]*?providerFormat\.label/);
    assert.match(server, /refreshedCandidate\.ext[\s\S]*?providerFormat\.ext/);
});

test('browser direct delivery validates public HTTPS destinations and never switches the selected format', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const direct = fs.readFileSync(path.join(__dirname, '..', 'browser-direct-delivery.js'), 'utf8');
    assert.match(server, /await getBrowserDirectDecision\(/);
    assert.match(server, /await assertPublicHttpsUrl\(decision\.url\)/);
    assert.match(server, /isAllowedGenDownloadMediaHost\(parsed\.hostname\)/);
    assert.match(direct, /formats\.find\(format =>[\s\S]*?=== selectedId/);
    assert.match(direct, /usedAlternateFormat: false/);
    assert.doesNotMatch(direct, /sameHeight\.sort/);
});

test('GenDownload browser probe validates allowlisted public hosts and every redirect', () => {
    const probe = fs.readFileSync(path.join(__dirname, 'gendownload-direct-browser-audit.js'), 'utf8');
    assert.match(probe, /isAllowedGenDownloadStreamUrl/);
    assert.match(probe, /dns\.lookup\(parsed\.hostname, \{ all: true, verbatim: true \}\)/);
    assert.match(probe, /fetchWithValidatedRedirects/);
    assert.match(probe, /redirect: 'manual'/);
    assert.doesNotMatch(probe, /redirect: 'follow'/);
    assert.match(probe, /provider_redirect_limit/);
});

test('touching a quality button submits its existing winner token without calling the analysis endpoint again', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('function ejecutarDescargaDirecta(');
    const end = ui.indexOf('let transcriptionJobId', start);
    const handler = ui.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(handler, /form\.action = '\/api\/download-best'/);
    assert.match(handler, /formatId: String\(formatId \|\| ''\)/);
    assert.match(handler, /category: String\(category \|\| ''\)/);
    assert.doesNotMatch(handler, /\/api\/formats/);
});

test('metadata audit records nested null, empty, zero, false and type differences without dropping fields', () => {
    const audit = fs.readFileSync(path.join(__dirname, 'platform-metadata-audit.js'), 'utf8');
    assert.match(audit, /emptyObjects/);
    assert.match(audit, /falseValues/);
    assert.match(audit, /typeDifferences/);
    assert.match(audit, /valueStateDifferences/);
    assert.match(audit, /path \+ '\[' \+ index \+ '\]'/);
    assert.match(audit, /16 MiB per-provider safety limit/);
    assert.match(audit, /stdoutOverflow/);
    assert.match(audit, /async function readLimitedBody/);
    assert.match(audit, /reader\.cancel\(\)/);
});


test('the interface exposes numbered options above the URL field without naming providers', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const options = ui.indexOf('id="providerOptions"');
    const form = ui.indexOf('<form id="fetchForm"');
    assert.ok(options >= 0 && form > options);
    assert.match(ui, /id="providerOption1"[^>]*>Opción 1/);
    assert.match(ui, /id="providerOption2"[^>]*>Opción 2/);
    assert.match(ui, /providerOption: selectedProviderOption/);
    const optionMarkup = ui.slice(options, form);
    assert.doesNotMatch(optionMarkup, /GenDownload|yt-dlp/);
});

test('the chosen numbered option locks both extraction and subsequent download to the same provider', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /function getProviderForOption\(platform, optionValue\)/);
    assert.match(server, /getProviderForOption\(platform, providerOption\)/);
    assert.match(server, /selectedProvider === 'gendownload'/);
    assert.match(server, /selectedProvider === 'yt-dlp'/);
    assert.match(server, /requestedTokenEntry\?\.providerName/);
    assert.match(server, /requestedTokenEntry\?\.providerName \|\| getPlatformProviderPolicy\(platform\)\.primary/);
    assert.match(server, /providerName, expiresAt: permissionExpiresAt/);
});

test('audio selections preserve the user-chosen provider on download and refresh', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /function toPublicAudioFormat\([\s\S]*?providerName = 'yt-dlp', diagnosticId = null/);
    assert.match(server, /providerName: canUseProviderUrl \? 'gendownload' : String\(providerName \|\| 'yt-dlp'\)/);
    assert.equal((server.match(/toPublicAudioFormat\(format, url, providerAudioFormat, data\.title, selectedProvider, diagnosticId\)/g) || []).length, 2);
    assert.match(server, /getInfo\(url, platform, true, controller\.signal, tokenEntry\.diagnosticId, tokenEntry\.providerName \|\| getPlatformProviderPolicy\(platform\)\.primary\)/);
});

test('raw provider quality verification uses the short edge for portrait and landscape videos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /assertDeliveredVideoHeight\(Number\(selected\.height \|\| selectedHeight\), finalProbe\.height, Number\(selected\.width \|\| 0\), Number\(finalProbe\.width \|\| 0\)\)/);
    const { assertDeliveredVideoHeight } = require('../media-quality');
    // Provider labels such as 720p describe the short edge in either orientation.
    assert.equal(assertDeliveredVideoHeight(720, 1280, 0, 720).qualityHeight, 720); // portrait 720x1280
    assert.equal(assertDeliveredVideoHeight(720, 720, 0, 1280).qualityHeight, 720); // landscape 1280x720
    assert.equal(assertDeliveredVideoHeight(1080, 1920, 0, 1080).qualityHeight, 1080); // portrait 1080x1920
    assert.equal(assertDeliveredVideoHeight(1080, 1080, 0, 1920).qualityHeight, 1080); // landscape 1920x1080
});
