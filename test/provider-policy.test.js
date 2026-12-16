'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
    PLATFORM_PROVIDER_POLICIES,
    getPlatformProviderPolicy,
    canUseFallback
} = require('../platform-provider-policy');

test('cada plataforma pública tiene un extractor principal explícito', () => {
    for (const [platform, policy] of Object.entries(PLATFORM_PROVIDER_POLICIES)) {
        assert.ok(['yt-dlp', 'gendownload'].includes(policy.primary), platform);
        assert.ok(Array.isArray(policy.fallbacks), platform);
    }
});

test('TikTok prioriza su extractor dedicado y no llama a GenDownload', () => {
    const policy = getPlatformProviderPolicy('tiktok');
    assert.equal(policy.primary, 'yt-dlp');
    assert.deepEqual(policy.fallbacks, ['tiktok-web']);
    assert.equal(canUseFallback('tiktok', 'gendownload'), false);
    assert.equal(canUseFallback('tiktok', 'cobalt'), false);
});

test('YouTube separa metadatos oficiales de extracción de formatos', () => {
    const policy = getPlatformProviderPolicy('youtube');
    assert.equal(policy.metadataProvider, 'youtube-data-api');
    assert.equal(policy.primary, 'gendownload');
    assert.deepEqual(policy.fallbacks, ['yt-dlp']);
    assert.equal(canUseFallback('youtube', 'gendownload'), false);
});

test('los respaldos externos solo están permitidos en plataformas declaradas', () => {
    for (const platform of ['instagram', 'facebook', 'x', 'douyin']) {
        assert.equal(canUseFallback(platform, 'gendownload'), true, platform);
    }
    assert.equal(canUseFallback('youtube', 'gendownload'), false, 'YouTube usa GenDownload como proveedor principal');
    assert.equal(getPlatformProviderPolicy('youtube').primary, 'gendownload');
    assert.equal(canUseFallback('reddit', 'gendownload'), false);
    assert.equal(canUseFallback('generic', 'gendownload'), false);
    assert.equal(canUseFallback('unknown', 'cobalt'), false);
});

test('YouTube muestra metadatos oficiales sin bloquear la extracción posterior de formatos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const apiRouteStart = source.indexOf("app.post('/api/info'");
    const apiRouteCall = source.indexOf('const apiInfo = await getYouTubeApiInfo(url)', apiRouteStart);
    const getInfoStart = source.indexOf('async function getInfo(');
    const extractorCall = source.indexOf('runYtDlp(extractArgs', getInfoStart);
    const apiFallbackCall = source.indexOf('youtubeApiInfo || await getYouTubeApiInfo(url)', getInfoStart);
    assert.ok(getInfoStart > 0);
    assert.ok(apiRouteStart > getInfoStart);
    assert.ok(apiRouteCall > apiRouteStart, 'la ficha inicial puede usar la API oficial de metadatos');
    assert.ok(extractorCall > getInfoStart, 'la extracción de formatos arranca dentro de getInfo');
    assert.ok(apiFallbackCall > extractorCall, 'la API oficial solo se espera después de fallar la extracción');
    assert.doesNotMatch(source.slice(getInfoStart, extractorCall), /await getYouTubeApiInfo/,
        'la API no debe añadir una espera antes de la carrera de proveedores');
    assert.ok(source.includes('formats: [],'));
    assert.ok(source.includes('infoOnly: true'));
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
    const widthHeader = source.indexOf("res.setHeader('X-Actual-Width', String(finalProbe.width))");
    const headers = source.indexOf("res.setHeader('X-Actual-Height', String(finalProbe.height))");
    const send = source.indexOf('await pipelineAsync(fs.createReadStream(finalPath), res)', validation);
    assert.ok(validation >= 0, 'la calidad o las dimensiones se verifican con FFprobe');
    assert.match(source, /assertDeliveredVideoHeight\(selectedHeight, finalProbe\.height/);
    assert.match(source, /assertDetectedVideoDimensions\(finalProbe\.height, finalProbe\.width, platform === 'youtube' \? \{/);
    assert.ok(widthHeader > validation, 'el ancho real se publica después de validar');
    assert.ok(headers > validation, 'el alto real se publica después de validar');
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
    assert.match(source, /await runBinary\(args, \{ timeoutMs: 12 \* 60 \* 1000, signal: timeout\.signal \}\)/);
    assert.match(source, /await runBinary\(attemptArgs, \{ timeoutMs: 12 \* 60 \* 1000, signal: controller\.signal \}\)/);
});

test('GenDownload es el proveedor principal secuencial de YouTube y yt-dlp queda como respaldo', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /if \(genDownloadAttempted \|\| \(providerPolicy\.primary !== 'gendownload' && !canUseFallback\(platform, 'gendownload'\)\)\) return null;/);
    assert.equal((source.match(/getGenDownloadInfo\(url, platform, providerSignal, \{ timeoutMs: options\.timeoutMs, diagnosticId \}\)/g) || []).length, 1);
    assert.doesNotMatch(source, /require\(['"]\.\/provider-race['"]\)/);
    assert.doesNotMatch(source, /raceProviders\s*\(/);
    assert.match(source, /if \(platform === 'youtube' && providerPolicy\.primary === 'gendownload'\) \{[\s\S]*?tryGenDownloadProvider\('proveedor principal de YouTube'/);
    assert.match(source, /mode: 'primary-sequential-no-race'/);
    assert.match(source, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS || '60000'/);
    assert.match(source, /Math\.min\(120000, requestedTimeout\)/);
    assert.match(source, /remainingExtractorTimeout\(YOUTUBE_EXTRACTION_BUDGET_MS\)/);
    assert.match(source, /failureCode: error\.code \|\| undefined/);
    assert.match(source, /youtubeExtractorDeadline = Date\.now\(\) \+ YOUTUBE_EXTRACTION_BUDGET_MS/);
    assert.match(source, /readJsonResponseLimited\(response, 2 \* 1024 \* 1024\)/);
    assert.match(source, /payload\.formats\.length > 100/);
    const genDownloadBlock = source.slice(
        source.indexOf('async function getGenDownloadInfo('),
        source.indexOf('async function getCobaltDirectInfo(', source.indexOf('async function getGenDownloadInfo('))
    );
    assert.doesNotMatch(genDownloadBlock, /probeProviderFileSize\(/,
        'el análisis no debe consumir enlaces firmados mediante HEAD o Range');
    assert.match(genDownloadBlock, /No hacemos HEAD ni GET Range especulativos para estimar tamaños/);
    assert.doesNotMatch(genDownloadBlock, /await probeGenDownloadFormats\(providerFormats/);
    assert.match(source, /probeGenDownloadFormats\(analysisCacheEntry\.providerFormats/);
    assert.match(source, /phase: progress\.result\?\.phase \|\| 'unknown'/);
    assert.match(source, /stageTimings: progress\.result\?\.stageTimings \|\| \[\]/);
    assert.match(source, /deferCache: true/);
    assert.match(source, /primary-sequential-no-race/);
    assert.match(source, /unverifiedGenDownloadSelection && \/\^gendownload-\\d\+\$\//);
    assert.match(source, /cancelGenDownloadAnalysis\(analysisId, 'download_started'\)/);
    assert.match(source, /const analysisCacheEntry = \{/);
    assert.match(source, /const infoCacheEntryByData = new WeakMap\(\)/);
    assert.match(source, /infoCacheEntryByData\.get\(data\)/);
    assert.match(source, /infoCache\.get\(url\) === cacheEntry\) cacheInfoEntry\(url, analysisCacheEntry\)/);
    assert.match(source, /requestedCacheEntry = tokenEntry\.cacheEntry \|\| null/);
    assert.match(source, /requestedCacheEntry\?\.data \|\| await getInfo/);
    assert.match(source, /const cachedExtraction = requestedCacheEntry \|\| infoCacheEntryByData\.get\(info\) \|\| infoCache\.get\(url\)/);
    assert.match(source, /expiresAt: now \+ \(tokenCacheEntry \? GENDOWNLOAD_ANALYSIS_TTL_MS : INFO_CACHE_TTL\)/);
    assert.match(source, /controller\.signal\.aborted \|\| genDownloadAnalysisJobs\.get\(diagnosticId\) !== job/);
});

test('los vídeos de GenDownload se descargan y procesan en el servidor, nunca se redirigen al navegador', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /async function downloadGenDownloadVideo\(url, destination, signal, options = \{\}\)/);
    assert.match(source, /GENDOWNLOAD_HEADERS_TIMEOUT/);
    assert.match(source, /GENDOWNLOAD_FIRST_BYTE_TIMEOUT/);
    assert.match(source, /GENDOWNLOAD_BODY_IDLE_TIMEOUT/);
    assert.match(source, /downloadYoutubeGenDownloadFallback\(\s*url,\s*selected,\s*outputTemplate,\s*downloadAbortController\.signal,\s*requestedTokenEntry\?\.diagnosticId/);
    assert.match(source, /getGenDownloadInfo\(url, platform, downloadAbortController\.signal, \{/);
    assert.match(source, /String\(item\.formatId\) === String\(selected\.formatId\)/);
    assert.match(source, /refreshedCandidate\.label.*providerFormat\.label/);
    assert.match(source, /firstByteTimeoutMs: 60000/);
    assert.match(source, /yt-dlp no encontró una pista que conserve exactamente la dimensión, categoría y estado de audio seleccionados/);
    assert.match(source, /https\.request\(parsed, \{/);
    assert.match(source, /lookup: \(_hostname, lookupOptions, callback\)/);
    assert.match(source, /transport: 'https_pinned_ipv4'/);
    assert.match(source, /isAllowedGenDownloadStreamUrl\(nextUrl\)/);
    assert.match(source, /socket\.once\('secureConnect'/);
    assert.match(source, /const maxBytes = 512 \* 1024 \* 1024/);
    assert.match(source, /gendownload-secure-server-download/);
    assert.match(source, /const downloadResult = providerDownloadResult \|\| await downloadWithHeight/);
    const providerBlock = source.slice(
        source.indexOf("if (String(selected.formatId || '').startsWith('gendownload-'))"),
        source.indexOf('const browserDirectUrl', source.indexOf("if (String(selected.formatId || '').startsWith('gendownload-'))"))
    );
    assert.doesNotMatch(providerBlock, /res\.redirect/);
});

test('ninguna plataforma entrega archivos sin inspección mediante redirección directa', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function getBrowserDirectUrl()');
    const end = source.indexOf('async function probeMedia(', start);
    assert.ok(start >= 0 && end > start);
    assert.match(source.slice(start, end), /return null/);
    assert.match(source, /const browserDirectUrl = providerDownloadResult \? null : await getBrowserDirectUrl/);
    assert.match(source, /La entrega directa al navegador queda deshabilitada/);
});

test('el reempaquetado MP4 usa temporales, límites, protocolos locales y copia de streams', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function remuxFragmentedMp4(');
    const end = source.indexOf('async function finalizeOriginalStreams(', start);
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
    const end = source.indexOf('\nfunction isAllowedGenDownloadStreamUrl', start);
    const block = source.slice(start, end);
    assert.match(block, /\(height > 0 && width > 0\)/);
    assert.match(block, /_normalizedWidth: width/);
    assert.match(block, /vcodec: String\(f\._normalizedVcodec \|\| 'unknown'\)/);
});

test('los metadatos de audio desconocidos no se presentan como ausencia de audio', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /hasAudio: f\.acodec === 'none' \? false : \(f\.acodec \? true : null\)/);
    assert.match(source, /selected\.hasAudio === false/);
    assert.match(source, /else if \(formatId\) \{[\s\S]*?selectors\.push\(formatId\);/);
});

test('la interfaz muestra atributos técnicos por separado y no calcula una calidad global', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(source, /qualityScore|bestQualityFormat|canEstimateQuality|recomendada/);
    assert.match(source, /const bitrateKbps = Number\(f\.bitrateKbps \|\| \(Number\(f\.rateBps\) > 0 \? Number\(f\.rateBps\) \/ 1000 : 0\)\)/);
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

test('el indicador de sin audio se aplica de forma común a todas las plataformas', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(source, /if \(f\.hasAudio === false && f\.canCombineAudio !== true\) details\.push\('Sin audio'\)/);
    assert.doesNotMatch(source, /data\.platform === ['"]x['"][\s\S]{0,300}hasAudio/);
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const challenge = serverSource.indexOf("const challengeFallback = await tryGenDownloadProvider('YouTube bloqueó yt-dlp con un desafío anti-bot')");
    const alternatePlayer = serverSource.indexOf("youtube:player_client=ios,web_safari");
    assert.ok(challenge >= 0 && alternatePlayer > challenge, 'GenDownload debe probarse antes del segundo intento de yt-dlp cuando YouTube bloquea la extracción');
});

test('la interfaz no marca como sin audio los formatos cuyo estado es desconocido', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(source, /f\.hasAudio === false/);
    assert.doesNotMatch(source, /!f\.hasAudio|!Boolean\(f\.hasAudio\)/);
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


test('etiqueta como sin audio los formatos sin pista integrada ni combinación disponible', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /canCombineAudio: hasSeparateAudioTrack/);
    assert.match(server, /canCombineAudio: f\.canCombineAudio/);
    assert.match(ui, /if \(f\.hasAudio === false && f\.canCombineAudio !== true\) details\.push\('Sin audio'\)/);
    assert.doesNotMatch(ui, /Sin audio \(se combina al descargar\)/);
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
    assert.match(source, /if \(videoFile\.audio\) \{[\s\S]*?finalPath = videoFile\.path;/);
    assert.doesNotMatch(source, /libx264|libx265|videoNeedsTranscode|audioNeedsTranscode|shouldDownscale/);
    assert.doesNotMatch(source, /scale=-2:/);
});

test('las pistas separadas se unen mediante copia directa en Matroska', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function finalizeOriginalStreams(');
    const end = source.indexOf('\napp.post(', start);
    assert.ok(start >= 0 && end > start);
    const block = source.slice(start, end);
    assert.match(block, /'-c', 'copy'/);
    assert.match(block, /'-f', 'matroska'/);
    assert.doesNotMatch(block, /libx264|libx265|aac|scale=/);
});

test('la respuesta conserva el MIME y la extensión del archivo final', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /mimeByExtension\[finalExtension\] \|\| 'application\/octet-stream'/);
    assert.match(source, /contentDisposition\(info\.title, platform === 'youtube' \? qualityVerification\.qualityHeight : finalProbe\.height, finalExtension\)/);
});


test('YouTube informa el estado de GenDownload sin ejecutar instrumentación de yt-dlp en paralelo', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /youtubeExtractionStatuses\.size > 512/);
    assert.match(server, /app\.get\('\/api\/formats\/status\/:diagnosticId'/);
    assert.match(server, /mode: 'primary-sequential-no-race'/);
    assert.doesNotMatch(server, /YTDLP_INSTRUMENTED_BINARY|YTDLP_NETWORK_DIAGNOSTICS|activeNetworkRequests/);
    assert.doesNotMatch(server, /raceProviders\s*\(/);
    assert.match(ui, /pollYoutubeFormatsStatus\(data\.diagnosticId, analyzedUrl, formatsController\)/);
    assert.match(ui, /fa-circle-notch fa-spin text-2xl text-amber-200/);
    assert.doesNotMatch(ui, /02:00|restantes\.|130000|formatsTimeout/);
});

test('la interfaz omite atributos técnicos que el proveedor no informó', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /const details = \[\]/);
    assert.match(ui, /getVideoResolutionLabel\(f, data\.platform\)/);
    assert.match(ui, /src="\/video-resolution\.js"/);
    assert.match(ui, /if \(rateLabel\) details\.push/);
    assert.match(ui, /formatsController\.signal/);
    assert.match(ui, /pollYoutubeFormatsStatus\(data\.diagnosticId, analyzedUrl, formatsController\)/);
    assert.match(ui, /youtubeFormatsPollTimer = setInterval/);
    assert.match(ui, /fa-circle-notch fa-spin text-2xl text-amber-200/);
    assert.doesNotMatch(ui, /02:00|restantes\.|130000|formatsTimeout|updateYoutubeFormatsStatus/);
    assert.match(ui, /if \(extLabel\) details\.push/);
    assert.doesNotMatch(ui, /bitrate no confirmado|calidad no confirmada|ancho no confirmado|Resolución no verificada/);
    assert.doesNotMatch(ui, /f\.ext \|\| 'video'/);
});

test('normalizar formatos no inventa resolución, códec ni extensión cuando faltan', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /quality: f\.width && f\.height \? String\(f\.width\) \+ '×' \+ String\(f\.height\) : ''/);
    assert.match(source, /ext: f\.ext \|\| ''/);
    assert.match(source, /f\.vcodec && f\.vcodec !== 'unknown' \? f\.vcodec : ''/);
});

test('la lista de formatos clasifica todos los proveedores sin referencias globales inexistentes', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('availableFormats.forEach((f, index) => {');
    const end = ui.indexOf('formatsList.appendChild(btn);', start);
    assert.ok(start >= 0 && end > start, 'debe existir el renderizador de formatos');
    const renderer = ui.slice(start, end);
    assert.match(renderer, /const isProviderFormat = Boolean\(f\.directDownload\) \|\|/);
    assert.match(renderer, /formatId\.startsWith\('cobalt-direct'\)/);
    assert.match(renderer, /formatId\.startsWith\('tiktok-direct-'\)/);
    assert.match(renderer, /!isProviderFormat/);
});

test('la etiqueta de resolución prefiere dimensiones verificables y conserva la etiqueta del proveedor si faltan', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const helper = fs.readFileSync(path.join(__dirname, '..', 'public', 'video-resolution.js'), 'utf8');
    assert.match(ui, /getVideoResolutionLabel\(f, data\.platform\)/);
    assert.match(helper, /Math\.min\(width, height\)/);
    assert.match(helper, /if \(quality\) return quality/);
    assert.match(helper, /Alto: .* px/);
});

test('las pruebas reales de descarga se ejecutan en PR hacia main y al actualizar main', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'provider-tests.yml'), 'utf8');
    assert.match(workflow, /pull_request:\s*\n\s*branches:\s*\n\s*- main/);
    assert.match(workflow, /github\.event_name == 'pull_request'/);
    assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
    for (const platform of ['YOUTUBE', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'X']) {
        assert.match(workflow, new RegExp('TEST_' + platform + '_URL:'));
    }
});

test('el informe E2E verifica dimensiones reales con FFprobe aunque el proveedor solo dé un nivel de calidad', () => {
    const source = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(source, /verifiedByFfprobe:\s*true/);
    assert.match(source, /qualityTier:\s*String\(selected\.quality\s*\|\|\s*''\)/);
    assert.match(source, /FFprobe confirmó/);
    assert.match(source, /no pudo verificar las dimensiones reales/);
});

test('la interfaz oculta solo variantes técnicas duplicadas y conserva las diferencias reales', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('const fingerprint = value => {');
    const end = ui.indexOf('availableFormats.forEach((f, index) => {', start);
    assert.ok(start >= 0 && end > start, 'debe deduplicar antes de renderizar cada formato');
    const key = ui.slice(start, end);
    assert.match(key, /Object\.keys\(value\)/);
    assert.match(key, /filter\(key => key !== 'formatId'\)/);
    assert.match(key, /receivedFormats\.filter\(format =>/);
    assert.match(key, /seenFormatVariants\.has\(key\)/);
    assert.match(key, /seenFormatVariants\.add\(key\)/);
    assert.doesNotMatch(key, /f\.formatId/, 'formatId no debe impedir colapsar duplicados exactos');
});

test('YouTube reserva tiempo real para yt-dlp cuando GenDownload agota su presupuesto', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \|\| '60000'/);
    assert.match(source, /Math\.max\(15000, Math\.min\(60000, configuredYoutubeTimeout\)\)/);
    assert.match(source, /const youtubePrimaryTimeoutMs = Number\.isFinite\(configuredYoutubePrimaryTimeout\)/);
    assert.match(source, /Math\.min\(\s*youtubePrimaryTimeoutMs,/);
    assert.match(source, /YOUTUBE_EXTRACTION_BUDGET_MS = 120000/);
    assert.match(source, /YOUTUBE_YTDLP_FALLBACK_RESERVE_MS = 60000/);
    assert.match(source, /remainingExtractorTimeout\(YOUTUBE_EXTRACTION_BUDGET_MS\) - YOUTUBE_YTDLP_FALLBACK_RESERVE_MS/);
    assert.match(source, /timeoutMs: primaryTimeoutMs/);
    assert.match(source, /const initialExtractorTimeout = remainingExtractorTimeout\(45000\)/);
    assert.match(source, /primaryTimeoutMs,[\s\S]*?reservedFallbackMs: YOUTUBE_YTDLP_FALLBACK_RESERVE_MS/);
});

test('el fallo del diagnóstico directo de GenDownload no bloquea las pruebas reales de MediaGrab', () => {
    const raw = fs.readFileSync(path.join(__dirname, 'provider-raw-snapshot.js'), 'utf8');
    assert.match(raw, /providerName !== 'GenDownload' && providerResult\.status !== 'success'/);
    assert.match(raw, /GenDownload diagnóstico no disponible \(no bloqueante\)/);
    assert.match(raw, /item\.mediaGrab\.status !== 'success' \|\| item\.mediaGrab\.formatCount < 1/);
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
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function audioFormatFingerprint(');
    const end = source.indexOf('function deduplicateAudioFormats(', start);
    const block = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.ok(block.includes(".filter(key =>") && block.includes("key !== 'formatId'"));
    assert.ok(block.includes('Object.keys(value)'));
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(ui.includes('function deduplicateAudioChoices(formats)'));
    assert.ok(ui.includes("Object.keys(value).filter(key => key !== 'formatId')"));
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
    assert.match(server, /const AUDIO_SELECTION_TOKEN_TTL_MS = 30 \* 60 \* 1000/);
    assert.match(server, /expiresAt: now \+ AUDIO_SELECTION_TOKEN_TTL_MS/);
    assert.match(server, /availableAudioFormats\.find\(f => audioFormatFingerprint\(f\) === tokenEntry\.fingerprint\)/);
    assert.match(router, /router\.post\('\/jobs\/from-source'/);
    assert.match(router, /options\.resolveSource\(formatId\)/);
    assert.match(router, /\^\[a-f0-9\]\{36\}\$/);
    assert.match(server, /publicAudioFormatTokens\.get\(String\(formatToken/);
    assert.match(server, /fingerprint: audioFormatFingerprint\(result\)/);
    assert.match(server, /findSelectedAudio/);
    assert.match(server, /await assertPublicHttpUrl\(url\)/);
    assert.match(server, /app\.use\('\/api\/transcription', createTranscriptionRouter\(\{ resolveSource: resolveAudioSourceForTranscription, ytDlpSemaphore: ytDlpExtractionSemaphore \}\)\)/);
});

test('la normalización de pistas de audio conserva únicamente metadatos técnicos reales', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function normalizeAudioFormats(');
    const end = source.indexOf('\nfunction isAllowedGenDownloadStreamUrl', start);
    const normalize = new Function(source.slice(start, end) + '; return normalizeAudioFormats;')();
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
    const race = fs.readFileSync(path.join(__dirname, '..', 'provider-race.js'), 'utf8');
    assert.match(server, /youtubeExtractionStatuses\.size > 512/);
    assert.match(server, /stderrLineBuffer\.length > 16 \* 1024/);
    assert.match(server, /resolveAndAssertPublicHost/);
    assert.match(wrapper, /install_public_dns_guard/);
    assert.match(wrapper, /address\.is_global/);
    assert.match(race, /new Set\(names\)\.size/);
    assert.match(race, /winnerSelected/);
    assert.match(race, /errorCode/);
    assert.match(server, /const downloadSemaphore = createSemaphore\(MAX_ACTIVE_DOWNLOADS\)/);
    assert.match(server, /function acquireDownloadSlot\(signal\)/);
    assert.match(server, /sourceSlot = await acquireDownloadSlot\(timeout\.signal\)/);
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

test('YouTube format analysis is independent of yt-dlp unless its sequential fallback is reached', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const youtubeStart = server.indexOf("if (platform === 'youtube' && providerPolicy.primary === 'gendownload')");
    const genDownloadAttempt = server.indexOf("tryGenDownloadProvider('proveedor principal de YouTube'", youtubeStart);
    const sequentialYtDlpFallback = server.indexOf('await runYtDlp(extractArgs', youtubeStart);
    assert.ok(youtubeStart >= 0 && genDownloadAttempt > youtubeStart);
    assert.ok(sequentialYtDlpFallback > genDownloadAttempt);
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
    assert.match(e2e, /Proveedor \(si verificable\)/);
});

test('el runtime de yt-dlp conserva impersonación curl_cffi en Docker y en actualizaciones', () => {
    const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    const updater = fs.readFileSync(path.join(__dirname, '..', 'update-ytdlp.sh'), 'utf8');
    assert.match(dockerfile, /yt-dlp_linux(?:_aarch64)?/);
    assert.match(dockerfile, /yt-dlp\[default,curl-cffi\]/);
    assert.match(dockerfile, /--list-impersonate-targets/);
    assert.match(updater, /yt-dlp_linux(?:_aarch64)?/);
    assert.match(updater, /yt-dlp\[default,curl-cffi\]/);
    assert.match(updater, /--list-impersonate-targets/);
    assert.match(updater, /import yt_dlp, curl_cffi/);
});

test('GenDownload usa FFprobe remoto para publicar dimensiones reales y conserva la caché', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const probe = fs.readFileSync(path.join(__dirname, '..', 'gendownload-format-probe.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(server.includes("require('./gendownload-format-probe')"));
    assert.ok(server.includes('startGenDownloadAnalysis(url, diagnosticId, analysisCacheEntry)'));
    assert.doesNotMatch(server.slice(server.indexOf('async function getGenDownloadInfo('), server.indexOf('async function getCobaltDirectInfo(')), /await probeGenDownloadFormats/);
    assert.ok(server.includes('format.width = Number(metadata.width || 0)'));
    assert.ok(server.includes('format.height = Number(metadata.height || 0)'));
    assert.ok(server.includes('applyGenDownloadProbeSnapshot(cacheEntry, probedFormats)'));
    assert.ok(server.includes("console.info('[gendownload remote probe success]'"));
    assert.ok(server.includes("console.info('[gendownload remote probe summary]'"));
    assert.ok(server.includes('concurrency: 4'));
    assert.ok(server.includes('GENDOWNLOAD_ANALYSIS_BUDGET_MS = 120000'));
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
    assert.ok(server.includes('assertDeliveredVideoHeight(selectedHeight, finalProbe.height'));
    assert.ok(server.includes("analysisController.abort(new Error('El cliente cerró la solicitud.'))"));
    assert.ok(server.includes('analysisController.signal, diagnosticId'));
    assert.ok(ui.includes('globalThis.getVideoResolutionLabel(f, data.platform)'));
    assert.ok(ui.includes('startGenDownloadAnalysisPolling(data.analysisId, currentUrl, initialResult)'));
    assert.ok(ui.includes('startGenDownloadAnalysisPolling(formatsData.analysisId, analyzedUrl, mergedData)'));
    assert.ok(ui.includes('stopYoutubeFormatsStatus();'));
});

test('GenDownload download telemetry separates provider response, first byte and transfer time', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.ok(server.includes('responseHeadersMs: responseHeadersAt-startedAt'));
    assert.ok(server.includes('firstByteMs: firstByteAt ? firstByteAt-startedAt : null'));
    assert.ok(server.includes('bodyTransferMs: firstByteAt ? Date.now()-firstByteAt : null'));
    assert.ok(server.includes('GENDOWNLOAD_FIRST_BYTE_TIMEOUT'));
    assert.ok(server.includes('GENDOWNLOAD_BODY_IDLE_TIMEOUT'));
    assert.match(server, /downloadYoutubeGenDownloadFallback\(\s*url,\s*selected,\s*outputTemplate,\s*downloadAbortController\.signal,\s*requestedTokenEntry\?\.diagnosticId/);
    assert.ok(e2e.includes('analysisWarmup'));
    assert.ok(server.includes('transferTimings: received.transferTimings'));
    assert.ok(e2e.includes('p.download.providerTransfer'));
    assert.ok(e2e.includes('qualityUnverified===true'));
    assert.ok(e2e.includes('else heightMatches=qualityHeight>0;'));
    assert.ok(e2e.includes('VIDEO_ONLY_FORMATS_SUPPORTED'));
});

test('todas las plataformas ordenan las calidades de vídeo de mayor a menor', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const { sortVideoFormatsByQuality } = require('../public/video-resolution');
    const sorted = sortVideoFormatsByQuality([
        { formatId: 'low', quality: '720p' },
        { formatId: 'high', quality: '1080p' },
        { formatId: 'middle', width: 720, height: 1280 }
    ], 'generic').map(format => format.formatId);
    assert.deepEqual(Array.from(sorted), ['high', 'middle', 'low']);
    assert.ok(ui.includes('if (!isImage) {'));
});

test('YouTube muestra skeleton y usa dimensiones detectadas por FFprobe para etiquetar formatos', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(server.includes('startGenDownloadAnalysis(url, diagnosticId, analysisCacheEntry)'));
    assert.doesNotMatch(server.slice(server.indexOf('async function getGenDownloadInfo('), server.indexOf('async function getCobaltDirectInfo(')), /await probeGenDownloadFormats/);
    assert.ok(server.includes('format.detectedWidth = metadata.detectedWidth || null'));
    assert.ok(server.includes('format.detectedHeight = metadata.detectedHeight || null'));
    assert.ok(server.includes('assertDeliveredVideoHeight(selectedHeight, finalProbe.height'));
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


test('YouTube aplica el eje de calidad según orientación sin cambiar otras plataformas', () => {
    const { getVideoResolutionLabel, getVideoResolutionAxis } = require('../public/video-resolution');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /getVideoResolutionLabel\(f, data\.platform\)/);
    assert.match(ui, /getVideoResolutionAxis\(f, data\.platform\)/);
    assert.equal(getVideoResolutionLabel({ width: 1920, height: 1080 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionLabel({ width: 1280, height: 720 }, 'youtube'), '720p');
    assert.equal(getVideoResolutionLabel({ width: 720, height: 1280 }, 'youtube'), '720p');
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1920 }, 'tiktok'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080, height: 1920 }, 'youtube'), '');
    assert.equal(getVideoResolutionLabel({ width: 1920 }, 'youtube'), '1920p');
    assert.equal(getVideoResolutionAxis({ width: 1920 }, 'youtube'), 'W');
    assert.equal(getVideoResolutionLabel({ height: 1080 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ height: 1080 }, 'youtube'), 'H');
    assert.equal(getVideoResolutionLabel({ width: 1080, height: 1080 }, 'youtube'), '1080p');
    assert.equal(getVideoResolutionAxis({ width: 1080, height: 1080 }, 'youtube'), '');
});

test('la etiqueta de resolución no elimina los metadatos informados por el proveedor', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('availableFormats.forEach((f, index) => {');
    const end = ui.indexOf('formatsList.appendChild(btn);', start);
    const renderer = ui.slice(start, end);
    assert.match(renderer, /getVideoResolutionLabel\(f, data\.platform\)/);
    assert.match(renderer, /codecName/);
    assert.match(renderer, /Number\(f\.fps\)/);
    assert.match(renderer, /bitrateKbps/);
    assert.match(renderer, /formatBytes\(f\.filesize\)/);
    assert.match(renderer, /extLabel/);
    assert.match(renderer, /f\.hasAudio === false/);
    assert.match(renderer, /fallbackAxisLabel/);
});


test('GenDownload separates a p-tier from physical dimensions throughout the download pipeline', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const genStart = server.indexOf('async function getGenDownloadInfo(');
    const genEnd = server.indexOf('async function getCobaltDirectInfo(', genStart);
    const genBlock = server.slice(genStart, genEnd);
    assert.match(genBlock, /getGenDownloadReportedDimensions\(format, platform\)/);
    assert.doesNotMatch(genBlock, /const height = getFormatHeight\(format\)/);
    assert.match(genBlock, /qualityUnverified: platform === 'youtube' \? !\(height > 0 && width > 0\) : !height/);
    assert.match(server, /assertDetectedVideoDimensions\(finalProbe\.height, finalProbe\.width, platform === 'youtube' \? \{[\s\S]*?width: selected\.providerReportedWidth,[\s\S]*?height: selected\.providerReportedHeight,[\s\S]*?quality: selected\.quality/);
    const metadata = fs.readFileSync(path.join(__dirname, '..', 'gendownload-format-metadata.js'), 'utf8');
    assert.match(metadata, /For YouTube, a "1080p" tier is not a physical H dimension/);
});


test('GenDownload keeps provider metadata visible beside the normalized resolution', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const genStart = server.indexOf('async function getGenDownloadInfo(');
    const genEnd = server.indexOf('async function getCobaltDirectInfo(', genStart);
    const genBlock = server.slice(genStart, genEnd);
    assert.match(genBlock, /const vcodec = platform === 'youtube' \? String\(format\?\.vcodec \|\| format\?\.videoCodec \|\| format\?\.video_codec/);
    assert.match(genBlock, /const acodec = platform === 'youtube' \? String\(format\?\.acodec \|\| format\?\.audioCodec \|\| format\?\.audio_codec/);
    assert.match(genBlock, /const providerResolution = platform === 'youtube'/);
    const start = ui.indexOf('availableFormats.forEach((f, index) => {');
    const end = ui.indexOf('formatsList.appendChild(btn);', start);
    const renderer = ui.slice(start, end);
    for (const field of ['originalQualityLabel', 'providerResolution', 'providerQuality', 'providerFormatNote', 'codecName', 'audioCodecName', 'fps', 'bitrateKbps', 'filesize', 'extLabel']) {
        assert.ok(renderer.includes(field), field + ' must remain visible when supplied');
    }
});


test('GenDownload signed-URL refresh cannot replace the selected resolution dimensions', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('const refreshedFormat = refreshedCandidate');
    const end = source.indexOf('if (!refreshedFormat)', start);
    const refreshMatch = source.slice(start, end);
    assert.match(refreshMatch, /refreshedCandidate\.providerReportedWidth/);
    assert.match(refreshMatch, /providerFormat\.providerReportedWidth/);
    assert.match(refreshMatch, /refreshedCandidate\.providerReportedHeight/);
    assert.match(refreshMatch, /providerFormat\.providerReportedHeight/);
});


test('YouTube filename uses the same normalized axis as its visible quality label', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /assertDeliveredVideoHeight\(selectedHeight, finalProbe\.height, Number\(selected\.width \|\| 0\), Number\(finalProbe\.width \|\| 0\), platform\)/);
    assert.match(source, /contentDisposition\(info\.title, platform === 'youtube' \? qualityVerification\.qualityHeight : finalProbe\.height, finalExtension\)/);
});


test('YouTube format normalization and download endpoint allow portrait 8K only within the pixel budget', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /function getFormatHeight\(format, platform = ''\)[\s\S]*?platform === 'youtube' \? 7680 : 4320/);
    assert.match(source, /function validHeight\(value, platform = ''\)[\s\S]*?platform === 'youtube' \? 7680 : 4320/);
    assert.match(source, /width \* height <= 7680 \* 4320/);
    assert.match(source, /getYoutubeFallbackCriteria\(selected\)/);
    assert.match(source, /selectYoutubeFallbackFormat\(selected, normalizeFormats\(output, 'youtube'\)\)/);
});


test('YouTube yt-dlp fallback matches orientation-aware dimensions or tier and preserves audio state', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function downloadYoutubeGenDownloadFallback(');
    const end = source.indexOf('// La entrega directa al navegador', start);
    const fallback = source.slice(start, end);
    assert.match(fallback, /getYoutubeFallbackCriteria\(selected\)/);
    assert.match(fallback, /selectYoutubeFallbackFormat\(selected, normalizeFormats\(output, 'youtube'\)\)/);
    assert.doesNotMatch(fallback, /getFormatHeight\(\{ label: selected\?\.quality/);
    const policy = fs.readFileSync(path.join(__dirname, '..', 'youtube-format-policy.js'), 'utf8');
    assert.match(policy, /selected\?\.hasAudio === true/);
    assert.match(policy, /selected\?\.hasAudio === false/);
    assert.match(policy, /videoBitrateKbps/);
});


test('YouTube retains tier-only GenDownload formats when the provider omits type', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('async function getGenDownloadInfo(');
    const end = server.indexOf('async function getCobaltDirectInfo(', start);
    const genBlock = server.slice(start, end);
    assert.match(genBlock, /type === 'video' \|\| \(platform === 'youtube' && !type && hasYoutubeFormatEvidence\(format, \{ width, height \}\)\)/);
    assert.match(genBlock, /getGenDownloadReportedDimensions\(format, platform\)/);
});


test('the original YouTube label, quality, resolution and format note are preserved separately', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('async function getGenDownloadInfo(');
    const end = server.indexOf('async function getCobaltDirectInfo(', start);
    const genBlock = server.slice(start, end);
    assert.match(genBlock, /providerQuality = platform === 'youtube'/);
    assert.match(genBlock, /providerFormatNote = platform === 'youtube'/);
    assert.match(genBlock, /providerResolution,/);
    assert.match(genBlock, /providerQuality,/);
    assert.match(genBlock, /providerFormatNote,/);
});


test('download filename keeps normalized quality and extension when the title is longer than the filename limit', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('function safeFilename(');
    const end = server.indexOf('function runBinary(', start);
    assert.ok(start >= 0 && end > start);
    const helpers = server.slice(start, end);
    const context = { result: null, longTitle: 'Long video title '.repeat(20) };
    vm.runInNewContext(helpers + "\nresult = contentDisposition(longTitle, 1920, 'mp4');", context);
    const match = /filename="([^"]+)"/.exec(context.result);
    assert.ok(match, 'Content-Disposition must contain an ASCII filename');
    assert.match(match[1], /_1920p\.mp4$/);
    assert.ok(match[1].length <= 120);
});

test('TikTok presenta primero el formato de mayor prioridad entregado por yt-dlp', () => {
    const { sortVideoFormatsByQuality } = require('../public/video-resolution');
    const formats = [
        { formatId: 'provider-low', providerIndex: 1, height: 1920, width: 1080, bitrateKbps: 9000 },
        { formatId: 'provider-mid', providerIndex: 4, height: 1280, width: 720, bitrateKbps: 2000 },
        { formatId: 'provider-best', providerIndex: 7, height: 360, width: 640, bitrateKbps: 200 }
    ];
    const ordered = sortVideoFormatsByQuality(formats, 'tiktok');
    assert.deepEqual(ordered.map(format => format.providerIndex), [7, 4, 1]);
    assert.deepEqual(ordered.map(format => format.formatId), ['provider-best', 'provider-mid', 'provider-low']);
    const incomplete = [
        { formatId: 'first', providerIndex: 7 },
        { formatId: 'second', providerIndex: null },
        { formatId: 'third' }
    ];
    assert.deepEqual(sortVideoFormatsByQuality(incomplete, 'tiktok').map(format => format.formatId),
        ['first', 'second', 'third'], 'si falta algún índice, no se inventa prioridad ni se aplica otro criterio');
});

test('el endpoint público conserva providerIndex únicamente para TikTok', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /\.\.\.\(platform === 'tiktok' \? \{ providerIndex: f\.providerIndex \} : \{\}\)/);
    assert.match(source, /data\.platform === 'tiktok', diagnosticId\)\),\s*audioFormats:/);
    assert.match(source, /if \(!includeProviderIndex\) delete publicFormat\.providerIndex/);
    assert.match(source, /data\.platform === 'tiktok'\)/);
    assert.match(source, /diagnosticId: diagnosticId \|\| tokenCacheEntry\?\.diagnosticId \|\| null/);
    assert.match(source, /diagnosticId: requestedTokenEntry\?\.diagnosticId \|\| requestedCacheEntry\?\.diagnosticId \|\| null/);
    assert.match(source, /selectedProviderIndex: Number\.isInteger\(selected\.providerIndex\) \? selected\.providerIndex : null/);

});
