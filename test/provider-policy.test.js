'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
    PLATFORM_PROVIDER_POLICIES,
    getPlatformProviderPolicy,
    getProviderForOption
} = require('../platform-provider-policy');
const { getProviderUrlExpiresAt } = require('../download-expiration');

test('cada plataforma conserva su propio criterio para desempatar calidades', () => {
    assert.equal(getPlatformProviderPolicy('tiktok').formatTieBreak, 'provider-order');
    assert.equal(getPlatformProviderPolicy('facebook').formatTieBreak, 'provider-order');
    assert.equal(getPlatformProviderPolicy('instagram').formatTieBreak, 'video-bitrate');
    assert.equal(getPlatformProviderPolicy('youtube').formatTieBreak, 'provider-order');
    assert.equal(getPlatformProviderPolicy('generic').formatTieBreak, 'bitrate');
});

test('el índice original se conserva internamente y se elimina de la respuesta pública', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('function normalizeFormats(');
    const end = server.indexOf('\nfunction normalizeAudioFormats', start);
    const normalization = server.slice(start, end);
    assert.match(normalization, /all\.map\(\(f, providerIndex\) =>/);
    assert.match(normalization, /_providerIndex: providerIndex/);
    assert.match(normalization, /providerIndex: Number\(f\._providerIndex\)/);
    assert.match(server, /'providerIndex', 'videoEvidenceVerified'[\s\S]*?delete publicFormat\[key\]/);
});

test('Instagram y X exigen URL o manifest si yt-dlp omite el códec de vídeo', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /const mayInferVideoWithoutCodec = !\['instagram', 'x'\]\.includes\(platform\)/);
    assert.match(server, /hasDimensions && \(mayInferVideoWithoutCodec \|\| hasPublicStreamReference\)/);
});

test('GenDownload diagnostic metadata preserves zero and empty values without exposing opaque format IDs', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('formats: providerFormats.map(format => ({');
    const end = server.indexOf('            }))', start);
    const diagnostic = server.slice(start, end);
    assert.match(diagnostic, /formatIdPresent: Boolean\(format\.formatId\)/);
    assert.doesNotMatch(diagnostic, /formatId: format\.formatId/);
    for (const field of ['width', 'height', 'fps', 'bitrateKbps', 'reportedBitrateKbps', 'reportedFilesize', 'reportedApproxFilesize', 'probedFilesize', 'finalFilesize', 'estimatedBitrateKbps']) {
        const sourceField = field === 'finalFilesize' ? 'filesize' : field;
        assert.match(diagnostic, new RegExp(field + ': format\\.' + sourceField + '(?:,|\\s*$)'), field);
    }
    assert.doesNotMatch(diagnostic, /format\.(?:width|fps|bitrateKbps|reportedFilesize) \|\| null/);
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
    assert.doesNotMatch(workflow, /EXPECTED_RENDER_COMMIT|descargar-online\.onrender\.com/);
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

test('yt-dlp conserva el semáforo global y el audio reutiliza la extracción original sin reintentos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /const ytDlpExtractionSemaphore = createSemaphore\(MAX_CONCURRENT_YTDLP_EXTRACTORS\)/);
    assert.match(source, /async function runYtDlp\(args, options = \{\}\) \{[\s\S]*?ytDlpExtractionSemaphore\.acquire\(options\.signal/);
    assert.doesNotMatch(source, /runAudioDownloadWithInstagramRetry|refreshInfo:/);
    const audioStart = source.indexOf("app.post('/api/download-audio'");
    const audioEnd = source.indexOf("\napp.", audioStart + 10);
    const audioRoute = source.slice(audioStart, audioEnd > audioStart ? audioEnd : undefined);
    assert.match(audioRoute, /providerContextByDiagnosticId\.get/);
    assert.doesNotMatch(audioRoute, /await getInfo\(|await getGenDownloadInfo\(/);
    assert.match(source, /await runBinary\(args, \{ timeoutMs: 12 \* 60 \* 1000, signal: controller\.signal \}\)/);
});
test('TikTok reutiliza la URL del análisis inicial y no vuelve a extraer al descargar', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function downloadTikTokDirect(');
    const end = source.indexOf('\nasync function ', start + 10);
    const direct = source.slice(start, end > start ? end : undefined);
    assert.ok(start >= 0 && end > start);
    assert.match(direct, /providerContext\?\.mediaByFormat\?\.get\(formatId\)/);
    assert.doesNotMatch(direct, /getTikTokWebInfo\(/);
    assert.match(source, /downloadTikTokDirect\(url, formatId, outputTemplate, signal, providerContext\)/);
    assert.match(source, /downloadWithHeight\(url, platform, selected, outputTemplate, downloadAbortController\.signal, providerContext\)/);
});

test('GenDownload descarga su URL inicial por la ruta segura del servidor', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function downloadGenDownloadVideo(');
    const end = source.indexOf('\nasync function ', start + 10);
    const block = source.slice(start, end > start ? end : undefined);
    assert.ok(start >= 0 && end > start);
    assert.match(block, /isAllowedGenDownloadStreamUrl/);
    assert.match(block, /openPinnedStream/);
    assert.match(block, /firstByteTimeoutMs/);
    assert.match(source, /route:'gendownload-secure-server-download'/);
    assert.doesNotMatch(source, /res\.redirect\(302, browserDirectUrl\)/);
});

test('yt-dlp descarga el formato exacto seleccionado sin cambiar de calidad ni proveedor', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function downloadWithHeight(');
    const end = source.indexOf('\nasync function ', start + 10);
    const route = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(route, /selectors\.push\(formatId\)/);
    assert.match(route, /selectors\.push\(formatId \+ '\+bestaudio'\)/);
    assert.match(route, /const uniqueSelectors = \[\.\.\.new Set\(selectors\)\]\.slice\(0, 1\)/);
    assert.match(route, /'--format', selector/);
    assert.doesNotMatch(route, /getInfo\(|getGenDownloadInfo\(/);
    assert.match(source, /downloadWithHeight\(url, platform, selected, outputTemplate, downloadAbortController\.signal, providerContext\)/);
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

test('yt-dlp conserva formatos de vídeo con dimensiones aunque falte el códec', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function normalizeFormats(');
    const end = source.indexOf('\nfunction normalizeAudioFormats', start);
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
    assert.match(youtubeInfo, /const provider = selectedProvider \|\| 'yt-dlp'/);
    assert.match(youtubeInfo, /if \(provider === 'gendownload'\)/);
    assert.match(youtubeInfo, /runYtDlp\(extractArgs, \{ timeoutMs: 120000, signal \}\)/);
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
    assert.match(genBlock, /typeof format\?\.hasAudio === 'boolean' \? format\.hasAudio/);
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
    // GenDownload raw selections must still download and mux a separately returned audio track.
    assert.match(source, /if \(selected\.hasAudio === false && selected\.canCombineAudio === true\) \{/);
    assert.doesNotMatch(source, /selected\.hasAudio === false && selected\.canCombineAudio === true && selected\.providerRawSelection !== true/);
    assert.match(source, /if \(videoFile\.audio\) \{/);
    assert.doesNotMatch(source, /if \(videoFile\.audio \|\| selected\.providerRawSelection === true\)/);
    assert.match(source, /-c', 'copy'/);
    assert.match(source, /No existe una pista de audio separada verificable/);
});
test('la respuesta conserva el MIME y la extensión del archivo final', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /mimeByExtension\[finalExtension\] \|\| 'application\/octet-stream'/);
    assert.match(source, /contentDisposition\(info\.title, finalProbe\.height, finalExtension\)/);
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
    assert.match(ui, /providerOptions\.forEach\(format =>/);
    assert.doesNotMatch(ui, /distinctProviderOptions|seenProviderVariants/);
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
    assert.ok(remoteJob.includes("fromJSON('[\"1\",\"2\"]')"), 'el PR debe ejecutar ambas opciones');
    assert.ok(remoteJob.includes('PROVIDER_OPTION: ${{ matrix.provider_option }}'));
    assert.match(remoteJob, /inputs\.provider_option/);
    assert.match(remoteJob, /github\.ref == 'refs\/heads\/main'/);
    assert.match(remoteJob, /Start this PR revision locally/);
    assert.match(remoteJob, /DOWNLOADER_BASE_URL: http:\/\/127\.0\.0\.1:3000/);
    assert.doesNotMatch(remoteJob, /descargar-online\.onrender\.com|DOWNLOADER_REMOTE_SERVICE/);
    for (const platform of ['YOUTUBE', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'X']) {
        assert.match(remoteJob, new RegExp('TEST_' + platform + '_URL:'));
    }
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
    assert.match(source, /GENDOWNLOAD_TIMEOUT_MS \|\| '120000'/);
    assert.match(source, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \|\| String\(configuredGlobalTimeout\)/);
    assert.match(source, /Math\.max\(4000, Math\.min\(120000, defaultTimeout\)\)/);
    assert.match(source, /GENDOWNLOAD_HEADER_TIMEOUT_MS \|\| '90000'/);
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

test('la prueba E2E registra el proveedor de cada formato', () => {
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(e2e, /record\.selectedProvider=String\(extracted\.response\.headers\.get\('x-extraction-provider'/);
    assert.match(e2e, /providerSelectionConfirmed/);
    assert.match(e2e, /post\('\/api\/info'/);
    assert.match(e2e, /countProviderExtractions/);
});

test('la descarga confirma el mismo proveedor que el análisis y CI ejercita ambas opciones', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'provider-tests.yml'), 'utf8');
    assert.match(server, /res\.setHeader\('X-Download-Provider', String\(requestedTokenEntry\.providerName/);
    assert.match(e2e, /x-download-provider/);
    assert.match(e2e, /record\.download\.selectedProvider!==EXPECTED_PROVIDER/);
    assert.match(e2e, /downloadProviderMismatch/);
    assert.match(workflow, /provider_option:.*fromJSON/);
assert.match(workflow, /fromJSON\('\["1","2"\]'\)/);
    assert.match(workflow, /TEST_DOUYIN_URL: \$\{\{ inputs\.douyin_url \|\| '' \}\}/);
    assert.match(workflow, /TEST_REDDIT_URL: \$\{\{ inputs\.reddit_url \|\| '' \}\}/);
});

test('un permiso GenDownload nunca puede caer en la ruta de yt-dlp', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const videoStart = source.indexOf("app.post('/api/download-best'");
    const videoEnd = source.indexOf("\napp.get('*'", videoStart);
    const videoRoute = source.slice(videoStart, videoEnd);
    assert.match(videoRoute, /tokenEntry\.providerName === 'gendownload' && !isProviderFormatSelection/);
    assert.match(videoRoute, /La opción GenDownload debe descargarse desde su formato original/);
    const audioStart = source.indexOf("app.post('/api/download-audio'");
    const audioEnd = source.indexOf("\napp.post('/api/download-best'", audioStart);
    const audioRoute = source.slice(audioStart, audioEnd);
    assert.match(audioRoute, /let audioProvider = 'yt-dlp'/);
    assert.match(audioRoute, /audioProvider = String\(tokenEntry\.providerName/);
    assert.match(audioRoute, /if \(audioProvider === 'gendownload'\)/);
    assert.match(audioRoute, /La pista de audio no corresponde al proveedor elegido/);
});
test('GenDownload conserva labels y elige dimensiones y tamaños numéricos válidos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function buildPublicGenDownloadOptions(');
    const end = source.indexOf('\nfunction toPublicAudioFormat', start);
    const helper = source.slice(start, end);
    assert.match(helper, /rawPositiveField\(\['width'/);
    assert.match(helper, /rawPositiveField\(\['height'/);
    assert.match(helper, /rawPositiveField\(\['filesize', 'fileSize'/);
    assert.match(helper, /filesize_approx/);
    assert.match(helper, /width !== undefined/);
    assert.match(helper, /filesize !== undefined/);
    const genStart = source.indexOf('async function getGenDownloadInfo(');
    const genEnd = source.indexOf('\nfunction buildPublicGenDownloadOptions', genStart);
    assert.doesNotMatch(source.slice(genStart, genEnd), /const label = [^;]*\.slice\(0, ?80\)/);
});
test('los labels originales de GenDownload no se recortan ni se reconstruyen', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function buildPublicGenDownloadOptions(');
    const end = source.indexOf('\nfunction toPublicAudioFormat', start);
    const helper = source.slice(start, end);
    assert.match(helper, /const labelValue = \[raw\.label, raw\.quality, raw\.resolution/);
    assert.doesNotMatch(helper, /providerFormat\.label[^;]*\.slice\(0, 80\)/);
    const routeStart = source.indexOf("app.post('/api/download-best'");
    const routeEnd = source.indexOf("\napp.get('*'", routeStart);
    assert.match(source.slice(routeStart, routeEnd), /const currentLabelValue = \[currentRawMetadata\.label/);
});
test('Opción 2 expone providerOptions originales desde /api/info sin una segunda extracción', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.post('/api/info'");
    const end = source.indexOf("\napp.get('/api/download-status", start);
    const route = source.slice(start, end);
    assert.match(source, /function buildPublicGenDownloadOptions\(data, providerContext, url, diagnosticId\)/);
    assert.match(route, /buildPublicGenDownloadOptions\(data, providerContext, url, diagnosticId\)/);
    assert.match(route, /providerOptions/);
    assert.match(route, /X-Extraction-Provider/);
});
test('las descargas nativas usan un iframe oculto para conservar el estado visual ante errores', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /function ensureDownloadSink\(\)/);
    assert.match(ui, /frame\.name = 'downloadSink'/);
    assert.match(ui, /form\.target = 'downloadSink'/);
    assert.match(ui, /data\.failureCode === 'PROVIDER_URL_EXPIRED'/);
});
test('los scripts inline de la interfaz compilan sin errores de sintaxis', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
        .filter(([, attrs, body]) => !/\bsrc\s*=/.test(attrs) && !/type\s*=\s*['"]application\/ld\+json/i.test(attrs) && body.trim());
    assert.ok(scripts.length > 0);
    scripts.forEach(([, , body], index) => new vm.Script(body, { filename: 'public/index.html#inline-' + index }));
});
test('una nueva extracción reactiva el botón de audio después de una expiración anterior', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /audioButton\.disabled = Boolean\(data\.cacheMode\)/);
    assert.match(ui, /audioButtonLabel\.textContent = 'Descargar solo audio \(MP3\)'/);
});
test('las pistas de audio deshabilitan solo el enlace o permiso que expiró', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /markSingleProviderExpired/);
    assert.match(ui, /markSinglePermissionExpired/);
    assert.match(ui, /markAudioProviderExpired/);
    assert.match(ui, /markAudioPermissionExpired/);
    assert.match(ui, /action\.textContent = expiryLabel/);
});
test('el E2E de transcripción clasifica bloqueos upstream 403 y 429 sin usar GenDownload', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'long-video-transcription.yml'), 'utf8');
    assert.match(workflow, /HTTP Error 403/);
    assert.match(workflow, /HTTP Error 429/);
    assert.match(workflow, /provider:\"yt-dlp\"/);
    assert.doesNotMatch(workflow, /GenDownload.*transcription|transcription.*GenDownload media stream/);
});
test('los permisos temporales vencidos se informan sin confundirlos con URLs [EXPIRO]', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const videoStart = source.indexOf("app.post('/api/download-best'");
    const videoEnd = source.indexOf("\napp.get('*'", videoStart);
    const videoRoute = source.slice(videoStart, videoEnd);
    assert.match(videoRoute, /const failEarly =/);
    assert.match(videoRoute, /failureCode: 'ANALYSIS_LINK_EXPIRED'/);
    const audioStart = source.indexOf("app.post('/api/download-audio'");
    const audioEnd = source.indexOf("\napp.post('/api/download-best'", audioStart);
    const audioRoute = source.slice(audioStart, audioEnd);
    assert.match(audioRoute, /const failEarly =/);
    assert.match(audioRoute, /failureCode: 'ANALYSIS_LINK_EXPIRED'/);
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /data\.failureCode === 'ANALYSIS_LINK_EXPIRED'/);
    assert.match(ui, /\[SELECCIÓN VENCIDA\]/);
});
test('una expiración HTTP 410 marca [EXPIRO] y no renueva el enlace', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.post('/api/download-best'");
    const end = source.indexOf("\napp.get('*'", start);
    const route = source.slice(start, end);
    assert.match(route, /GENDOWNLOAD_HTTP_410/);
    assert.match(route, /PROVIDER_URL_EXPIRED/);
    assert.match(route, /res\.status\(410\)\.json/);
    assert.doesNotMatch(route, /await getInfo\(|await getGenDownloadInfo\(/);
    assert.match(source, /failureCode: job\.failureCode \|\| null/);
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /data\.failureCode === 'PROVIDER_URL_EXPIRED'/);
    assert.match(ui, /\[EXPIRO\]/);
});
test('el runtime de yt-dlp instala una sola copia Python con impersonación curl_cffi', () => {
    const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /yt-dlp\[default,curl-cffi\]/);
    assert.match(dockerfile, /python -m yt_dlp --list-impersonate-targets/);
    assert.match(dockerfile, /YTDLP_BINARY=\/app\/yt_dlp_instrumented\.py/);
    assert.doesNotMatch(dockerfile, /yt-dlp_linux|\/usr\/local\/bin\/yt-dlp|update-ytdlp\.sh/);
});

test('las categorías se presentan en orden Estándar, HD y 2K', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('const categories = [');
    const end = ui.indexOf('availableCategories.forEach', start);
    assert.ok(start >= 0 && end > start);
    const categoryBlock = ui.slice(start, end);
    assert.ok(categoryBlock.indexOf('standard') < categoryBlock.indexOf('hd'));
    assert.ok(categoryBlock.indexOf('hd') < categoryBlock.indexOf('twoK'));
    assert.match(ui, /const options = data\.downloadOptions && typeof data\.downloadOptions === 'object'/);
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
    const providerStart = source.indexOf("if (provider === 'gendownload') {", source.indexOf('async function getInfo('));
    const ytStart = source.indexOf("console.info('[extractor attempt]'", providerStart);
    const ytEnd = source.indexOf('output = JSON.parse(result.stdout)', ytStart);
    assert.ok(providerStart >= 0 && ytStart > providerStart && ytEnd > ytStart);
    assert.match(source.slice(providerStart, ytStart), /getGenDownloadInfo\(url, platform, signal, \{ diagnosticId \}\)/);
    assert.match(source, /GENDOWNLOAD_TIMEOUT_MS \|\| '120000'/);
    assert.match(source.slice(ytStart, ytEnd), /runYtDlp\(extractArgs, \{ timeoutMs: 120000, signal \}\)/);
});


test('el informe E2E atribuye el proveedor desde la cabecera de extracción y redacta tokens', () => {
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(e2e, /x-extraction-provider/);
    assert.match(e2e, /selectedProvider/);
    assert.match(e2e, /formatId:'\[token redactado\]'/);
    assert.match(e2e, /providerSelectionConfirmed/);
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


test('los catálogos públicos exponen ganadores exactos y conservan las variantes originales', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /function buildPublicDownloadOptions\(internalFormats, publicFormats, unresolvedCandidates, platform\)/);
    assert.match(source, /selectQualityCategories\(internalFormats, unresolvedCandidates, platform\)/);
    assert.match(source, /const publicFormat = publicByInternalId\.get/);
    assert.match(source, /downloadOptions: buildPublicDownloadOptions\(/);
    assert.match(source, /providerOptions/);
});

test('las opciones de audio de /api/formats reciben un token vinculado a la URL original', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const routeStart = source.indexOf("app.post('/api/formats'");
    const routeEnd = source.indexOf('function validHeight(', routeStart);
    assert.ok(routeStart >= 0 && routeEnd > routeStart);
    const route = source.slice(routeStart, routeEnd);
    assert.match(route, /audioFormats:\s*\(selectedProvider === 'gendownload' \? data\.audioFormats : deduplicateAudioFormats\(data\.audioFormats\)\)\.map\(format\s*=>\s*\{/);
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


test('E2E reutiliza las pistas de audio iniciales; FFprobe solo valida el archivo local después de descargarlo', () => {
    const e2e = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(e2e, /for\(let i=0;i<formats\.length;i\+\+\)/);
    assert.match(e2e, /\/api\/download-audio/);
    assert.match(e2e, /record\.audio\.results\.push\(item\)/);
    assert.match(e2e, /postRaw\('\/api\/download-audio'/);
    assert.match(e2e, /fs\.writeFileSync\(outputPath,file\.buffer\)[\s\S]*?execFileSync\('ffprobe'/);
    const extractionStart = server.indexOf('async function getGenDownloadInfo(');
    const extractionEnd = server.indexOf('\nasync function ', extractionStart + 10);
    assert.ok(extractionStart >= 0 && extractionEnd > extractionStart);
    assert.doesNotMatch(server.slice(extractionStart, extractionEnd), /spawn\(['\"]ffprobe|execFileSync\(['\"]ffprobe|probeMedia\(/i);
    assert.match(e2e, /item\.success=true;item\.bytes=file\.bytes/);
});


test('las auditorías consumen todos los enlaces distintos configurados, sin truncarlos a cuatro', () => {
    for (const file of ['platform-download-audit.js', 'platform-metadata-audit.js']) {
        const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
        assert.match(source, /PLATFORM_AUDIT_EXTRA_URLS_JSON/);
        assert.match(source, /fingerprintDistinctUrl/);
        assert.doesNotMatch(source, /\.slice\(0,\s*4\)/);
    }
});

test('video download permissions are bound to the exact winning label and dimensions', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /categoryToken = createSelectionToken\(\{/);
    assert.match(server, /category,\s*height: Number\(format\.height\),\s*qualityHeight: Number\(format\.qualityHeight\)/);
    assert.match(server, /if \(!requestedPublicFormatId\)/);
    assert.match(server, /tokenEntry\.category !== requestedCategory/);
    assert.match(server, /Number\(tokenEntry\.height\) !== height/);
    assert.match(server, /const selected = isProviderFormatSelection[\s\S]*?selectExactVideoFormat\(info\.formats, height, requestedFormatId, platform\)/);
    assert.match(server, /if \(isProviderFormatSelection\)[\s\S]*?currentProviderFormat\.rawType !== 'video'/);
    assert.match(server, /Number\(requestedTokenEntry\.qualityHeight\) !== getQualityHeight\(selected\)/);
});

test('la descarga GenDownload se entrega en servidor y no redirige al navegador', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const direct = fs.readFileSync(path.join(__dirname, '..', 'browser-direct-delivery.js'), 'utf8');
    assert.doesNotMatch(server, /getBrowserDirectDecision|browserDirectUrl/);
    assert.doesNotMatch(server, /res\.redirect\(302/);
    assert.match(server, /async function downloadGenDownloadVideo/);
    assert.match(server, /isAllowedGenDownloadStreamUrl/);
    assert.match(server, /route:'gendownload-secure-server-download'/);
    assert.match(direct, /usedAlternateFormat: false/);
});

test('la auditoría de navegador retirada ya no se referencia', () => {
    const probePath = path.join(__dirname, 'gendownload-direct-browser-audit.js');
    assert.equal(fs.existsSync(probePath), false);
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.doesNotMatch(server, /getBrowserDirectDecision|browserDirectUrl/);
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

test('the chosen numbered option locks extraction and subsequent download to the same provider', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const policy = fs.readFileSync(path.join(__dirname, '..', 'platform-provider-policy.js'), 'utf8');
    assert.match(policy, /function getProviderForOption\(platform, optionValue\)/);
    assert.match(server, /getProviderForOption\(platform, providerOption\)/);
    assert.match(server, /selectedProvider === 'gendownload'/);
    assert.match(server, /const provider = selectedProvider \|\| 'yt-dlp'/);
    assert.match(server, /runYtDlp\(extractArgs/);
    assert.match(server, /tokenEntry.providerName === 'gendownload'/);
    assert.match(server, /requestedTokenEntry = tokenEntry/);
    assert.match(server, /sourceUrl: url, formatId: String\(providerFormat\.formatId\)/);
    assert.match(server, /diagnosticId, providerName: 'gendownload'/);
});

test('las opciones de proveedor son fijas e independientes de la plataforma', () => {
    const { getProviderForOption, getPlatformProviderPolicy } = require('../platform-provider-policy');
    for (const platform of ['youtube', 'tiktok', 'instagram', 'facebook', 'x', 'xhamster', 'generic']) {
        assert.equal(getProviderForOption(platform, 1), 'yt-dlp', platform + ' opción 1');
        assert.equal(getProviderForOption(platform, 2), 'gendownload', platform + ' opción 2');
    }
    assert.equal(getProviderForOption('youtube', 3), null);
    for (const policy of Object.values(require('../platform-provider-policy').PLATFORM_PROVIDER_POLICIES)) {
        assert.equal(Object.hasOwn(policy, 'fallbacks'), false);
    }
    assert.equal(Object.hasOwn(getPlatformProviderPolicy('youtube'), 'primary'), false);
});

test('getInfo ejecuta solo el proveedor elegido y no contiene fallback automático', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('async function getInfo(');
    const end = server.indexOf("\napp.get('/api/download-status", start);
    assert.ok(start >= 0 && end > start);
    const getInfo = server.slice(start, end);
    assert.match(getInfo, /selectedProvider \|\| 'yt-dlp'/);
    assert.match(getInfo, /if \(provider === 'gendownload'\)/);
    assert.match(getInfo, /runYtDlp\(extractArgs/);
    assert.doesNotMatch(getInfo, /tryIndependentProviderFallback|tryGenDownloadProvider|shouldFallback|fallbacks/);
});

test('el análisis GenDownload no inicia una segunda extracción ni FFprobe remoto', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('async function getInfo(');
    const end = server.indexOf("app.get('/api/download-status", start);
    const body = server.slice(start, end);
    const genStart = body.indexOf("if (provider === 'gendownload')");
    const genEnd = body.indexOf('const extractArgs', genStart);
    const genBranch = body.slice(genStart, genEnd);
    assert.ok(genStart >= 0 && genEnd > genStart);
    assert.equal((genBranch.match(/getGenDownloadInfo\(/g) || []).length, 1);
    assert.doesNotMatch(genBranch, /probeGenDownloadFormats|ffprobe/);
    assert.doesNotMatch(server, /startGenDownloadAnalysis|releaseGenDownloadAnalysisProviderUrls/);
});

test('la descarga reutiliza el contexto de la extracción inicial sin volver a llamar al proveedor', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /providerContextByDiagnosticId = new Map/);
    assert.match(server, /rememberProviderContext\(diagnosticId, data, context\)/);
    const start = server.indexOf("app.post('/api/download-best'");
    const end = server.indexOf("\napp.", start + 10);
    const route = server.slice(start, end > start ? end : undefined);
    assert.match(route, /providerContextByDiagnosticId\.get/);
    assert.doesNotMatch(route, /await getInfo\(/);
    assert.doesNotMatch(route, /await getGenDownloadInfo\(/);
    const audioStart = server.indexOf("app.post('/api/download-audio'");
    const audioEnd = server.indexOf("\napp.", audioStart + 10);
    const audioRoute = server.slice(audioStart, audioEnd > audioStart ? audioEnd : undefined);
    assert.match(audioRoute, /providerContextByDiagnosticId\.get/);
    assert.doesNotMatch(audioRoute, /await getInfo\(/);
    assert.doesNotMatch(audioRoute, /await getGenDownloadInfo\(/);
});

test('la descarga de audio utiliza el enlace inicial sin renovar ni volver a extraer', async () => {
    const policy = require('../gendownload-audio-policy');
    let downloads = 0;
    const initial = { formatId: 'audio-1', url: 'https://example.com/audio.m4a' };
    const result = await policy.downloadGenDownloadAudioFromInitialUrl({
        initialFormat: initial,
        download: async format => { downloads++; assert.equal(format, initial); return { bytes: 10 }; }
    });
    assert.equal(downloads, 1);
    assert.equal(result.refreshed, false);
    assert.equal(result.format, initial);
});

test('ambas opciones permanecen visibles en YouTube y en el perfil del creador', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /id="providerOption1"[^>]*data-provider-option="1"/);
    assert.match(ui, /id="providerOption2"[^>]*data-provider-option="2"/);
    assert.match(ui, /id="creatorProviderOption1"[^>]*data-provider-option="1"/);
    assert.match(ui, /id="creatorProviderOption2"[^>]*data-provider-option="2"/);
    assert.match(ui, /creatorProviderOption1[^\n]*setProviderOption\(1\)/);
    assert.match(ui, /creatorProviderOption2[^\n]*setProviderOption\(2\)/);
    assert.doesNotMatch(ui, /youtubeOnly|option2\.hidden = youtubeOnly/);
});

test('la interfaz marca [EXPIRO] y bloquea la calidad al vencer el enlace firmado', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /const providerExpiryAt = Number\(format\.providerUrlExpiresAt\) \|\| 0/);
    assert.match(ui, /label\.textContent\.includes\('\[EXPIRO\]'\)/);
    assert.match(ui, /action\.disabled = true/);
    assert.match(ui, /El enlace expiró\. Vuelve a analizar para obtener calidades nuevas\./);
});

test('GenDownload conserva las dimensiones y metadatos de su primera respuesta sin inspección adicional', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = server.indexOf('async function getGenDownloadInfo(');
    const end = server.indexOf('async function getInfo(', start);
    assert.ok(start >= 0 && end > start);
    const extraction = server.slice(start, end);
    assert.doesNotMatch(extraction, /format\.width\s*=\s*0|format\.height\s*=\s*0|suspiciousRepeatedYoutubeSizes/);
    assert.match(extraction, /providerReportedHeight/);
    assert.match(extraction, /providerUrlExpiresAt: getProviderUrlExpiresAt\(format\)/);
    assert.doesNotMatch(extraction, /probeGenDownloadFormats|ffprobe\s*\(/i);
});

test('a format is mergeable only when its own audio codec is explicitly absent', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /canCombineAudio: hasSeparateAudioTrack && String\(f\.acodec \|\| ''\)\.toLowerCase\(\) === 'none'/);
});

test('XHamster uses the upstream-documented minimal user agent for challenge responses', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /if \(platform === 'xhamster'\) args\.userAgent = 'Mozilla'/);
});
