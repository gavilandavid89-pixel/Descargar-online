'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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
    assert.deepEqual(policy.fallbacks, ['yt-dlp', 'cobalt']);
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

test('server.js conserva la API de YouTube como fuente de metadatos y no como fuente de formatos', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const getInfoStart = source.indexOf('async function getInfo(');
    assert.notEqual(getInfoStart, -1);
    const apiCall = source.indexOf('youtubeApiInfo = await getYouTubeApiInfo(url)', getInfoStart);
    const extractorCall = source.indexOf('runBinary(extractArgs', getInfoStart);
    assert.ok(apiCall > getInfoStart, 'la API debe consultarse dentro de getInfo');
    assert.ok(extractorCall > apiCall, 'la extracción de formatos debe ejecutarse después de la API');
    assert.match(source, /formats:GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'[GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000']/);
    assert.match(source, /infoOnly:GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*true/);
});

test('GenDownload se invoca únicamente según la política de proveedor principal o respaldo', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(genDownloadAttempted GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(providerPolicyGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.primary !== 'gendownload' && !canUseFallbackGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(platform, 'gendownload'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') return null;/);
    assert.equal((source.match(/getGenDownloadInfoGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(url, platform, signalGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/g) || []).length, 1);
    assert.match(source, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(providerPolicyGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.primary === 'gendownload'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'{[GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'sGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'S]*?tryGenDownloadProviderGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('proveedor principal de YouTube'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(source, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/);
    assert.match(source, /youtubeExtractorDeadline = DateGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.nowGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'+ 10000/);
    assert.ok(source.indexOf("tryGenDownloadProvider('proveedor principal de YouTube')") < source.indexOf('youtubeExtractorDeadline = Date.now() + 10000'), 'el presupuesto de yt-dlp debe empezar después del intento de GenDownload');
});

test('yt-dlp conserva formatos de vídeo con dimensiones aunque falte el códec', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function normalizeFormats(');
    const end = source.indexOf('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'nfunction isAllowedGenDownloadStreamUrl', start);
    const block = source.slice(start, end);
    assert.match(block, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(height > 0 && width > 0GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(block, /_normalizedWidth: width/);
    assert.match(block, /vcodec: StringGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'._normalizedVcodec GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| 'unknown'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
});

test('los metadatos de audio desconocidos no se presentan como ausencia de audio', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /hasAudio: fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.acodec === 'none' GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? false : GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.acodec GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? true : nullGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(source, /selectedGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === false/);
    assert.match(source, /else if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(formatIdGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'{[GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'sGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'S]*?selectorsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.pushGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(formatIdGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000');/);
});

test('la interfaz muestra atributos técnicos por separado y no calcula una calidad global', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(source, /qualityScore|bestQualityFormat|canEstimateQuality|recomendada/);
    assert.match(source, /const bitrateKbps = NumberGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.bitrateKbps GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| 0GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
});


test('el indicador de sin audio se aplica de forma común a todas las plataformas', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(source, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === false && fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.canCombineAudio === falseGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') detailsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.pushGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('🔇'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.doesNotMatch(source, /dataGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.platform === ['"]x['"][GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'sGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'S]{0,300}hasAudio/);
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const challenge = serverSource.indexOf("const challengeFallback = await tryGenDownloadProvider('YouTube bloqueó yt-dlp con un desafío anti-bot')");
    const alternatePlayer = serverSource.indexOf("youtube:player_client=ios,web_safari");
    assert.ok(challenge >= 0 && alternatePlayer > challenge, 'GenDownload debe probarse antes del segundo intento de yt-dlp cuando YouTube bloquea la extracción');
});

test('la interfaz no marca como sin audio los formatos cuyo estado es desconocido', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(source, /fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === false/);
    assert.doesNotMatch(source, /!fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio|!BooleanGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudioGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
});


test('los proveedores alternativos no inventan que una calidad tiene audio', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const tiktokStart = source.indexOf('async function getTikTokWebInfo(');
    const tiktokEnd = source.indexOf('async function downloadTikTokDirect(', tiktokStart);
    const tiktokBlock = source.slice(tiktokStart, tiktokEnd);
    assert.match(tiktokBlock, /hasAudio: typeof videoGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === 'boolean' GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? videoGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio : null/);
    const genStart = source.indexOf('async function getGenDownloadInfo(');
    const genEnd = source.indexOf('async function ', genStart + 10);
    const genBlock = source.slice(genStart, genEnd);
    assert.match(genBlock, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'?GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === false/);
    assert.match(genBlock, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'?GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === true GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? true : null/);
    const cobaltStart = source.indexOf("extractionProvider: 'cobalt'");
    const cobaltBlock = source.slice(Math.max(0, cobaltStart - 700), cobaltStart);
    assert.match(cobaltBlock, /hasAudio: typeof payloadGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === 'boolean' GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? payloadGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio : null/);
    assert.doesNotMatch(tiktokBlock, /hasAudio: true/);
    assert.doesNotMatch(genBlock, /hasAudio: true/);
    assert.doesNotMatch(cobaltBlock, /hasAudio: true/);
});


test('solo muestra el símbolo de silencio cuando no hay audio integrado ni pista separada', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(server, /canCombineAudio: hasSeparateAudioTrack/);
    assert.match(server, /canCombineAudio: fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.canCombineAudio/);
    assert.match(ui, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasAudio === false && fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.canCombineAudio === falseGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') detailsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.push/);
    assert.doesNotMatch(ui, /Sin audio GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(se combina al descargarGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
});

test('los formatos de yt-dlp y GenDownload conservan el orden del proveedor', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const normalizeStart = source.indexOf('function normalizeFormats(');
    const normalizeEnd = source.indexOf('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'nfunction isAllowedGenDownloadStreamUrl', normalizeStart);
    assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart);
    const normalizeBlock = source.slice(normalizeStart, normalizeEnd);
    assert.match(normalizeBlock, /return candidatesGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.mapGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(f =>/);
    assert.doesNotMatch(normalizeBlock, /groupGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.sort|selectedGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.sort|visualBitrate/);
    const genStart = source.indexOf('async function getGenDownloadInfo(');
    const genEnd = source.indexOf('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'nasync function ', genStart + 10);
    assert.ok(genStart >= 0 && genEnd > genStart);
    const genBlock = source.slice(genStart, genEnd);
    assert.match(genBlock, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'}GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.filterGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(BooleanGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000');/);
    assert.doesNotMatch(genBlock, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'}GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.filterGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(BooleanGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.sort/);
});


test('las descargas con audio integrado conservan el archivo original sin transcodificar', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /agentDecision = 'archivo_original_passthrough_sin_conversion'/);
    assert.match(source, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(videoFileGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.audioGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'{[GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'sGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'S]*?finalPath = videoFileGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.path;/);
    assert.doesNotMatch(source, /libx264|libx265|videoNeedsTranscode|audioNeedsTranscode|shouldDownscale/);
    assert.doesNotMatch(source, /scale=-2:/);
});

test('las pistas separadas se unen mediante copia directa en Matroska', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('async function finalizeOriginalStreams(');
    const end = source.indexOf('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'napp.post(', start);
    assert.ok(start >= 0 && end > start);
    const block = source.slice(start, end);
    assert.match(block, /'-c', 'copy'/);
    assert.match(block, /'-f', 'matroska'/);
    assert.doesNotMatch(block, /libx264|libx265|aac|scale=/);
});

test('la respuesta conserva el MIME y la extensión del archivo final', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /mimeByExtensionGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'[finalExtensionGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'] GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| 'applicationGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/octet-stream'/);
    assert.match(source, /contentDispositionGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(infoGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.title, finalProbeGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.height, finalExtensionGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
});


test('la interfaz omite atributos técnicos que el proveedor no informó', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /const details = GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'[GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000']/);
    assert.match(ui, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(width > 0 && height > 0GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(ui, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(rateLabelGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') detailsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.push/);
    assert.match(ui, /if GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(extLabelGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') detailsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.push/);
    assert.doesNotMatch(ui, /bitrate no confirmado|calidad no confirmada|ancho no confirmado|Resolución no verificada/);
    assert.doesNotMatch(ui, /fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.ext GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| 'video'/);
});

test('normalizar formatos no inventa resolución, códec ni extensión cuando faltan', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /quality: fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.width && fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.height GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? StringGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.widthGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'+ '×' GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'+ StringGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.heightGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000') : ''/);
    assert.match(source, /ext: fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.ext GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| ''/);
    assert.match(source, /fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.vcodec && fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.vcodec !== 'unknown' GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.vcodec : ''/);
});

test('la lista de formatos clasifica todos los proveedores sin referencias globales inexistentes', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('availableFormats.forEach((f, index) => {');
    const end = ui.indexOf('formatsList.appendChild(btn);', start);
    assert.ok(start >= 0 && end > start, 'debe existir el renderizador de formatos');
    const renderer = ui.slice(start, end);
    assert.match(renderer, /const isProviderFormat = isGenDownloadFormat GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| BooleanGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.directDownloadGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(renderer, /formatIdGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.startsWithGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('cobalt-direct'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(renderer, /formatIdGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.startsWithGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('tiktok-direct-'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(renderer, /!isProviderFormat/);
});

test('GenDownload muestra la etiqueta de calidad sin presentarla como alto en píxeles', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(ui, /const isGenDownloadFormat = StringGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.formatId GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| ''GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.startsWithGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('gendownload-'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(ui, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.directDownload GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'| isGenDownloadFormatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000').*fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.quality/);
});

test('las pruebas reales de descarga se ejecutan en PR hacia main y al actualizar main', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'provider-tests.yml'), 'utf8');
    assert.match(workflow, /pull_request:GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'nGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*branches:GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'nGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*- main/);
    assert.match(workflow, /githubGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.event_name == 'pull_request'/);
    assert.match(workflow, /githubGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.ref == 'refsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/headsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/main'/);
    for (const platform of ['YOUTUBE', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'X']) {
        assert.match(workflow, new RegExp('TEST_' + platform + '_URL:'));
    }
});

test('el informe E2E verifica dimensiones reales con FFprobe aunque el proveedor solo dé un nivel de calidad', () => {
    const source = fs.readFileSync(path.join(__dirname, 'e2e-platform-download.js'), 'utf8');
    assert.match(source, /verifiedByFfprobe:GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*true/);
    assert.match(source, /qualityTier:GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*StringGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(selectedGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.qualityGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000's*''GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(source, /FFprobe verificó/);
    assert.match(source, /no pudo verificar las dimensiones reales/);
});

test('la interfaz oculta solo variantes técnicas duplicadas y conserva las diferencias reales', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = ui.indexOf('const fingerprint = value => {');
    const end = ui.indexOf('availableFormats.forEach((f, index) => {', start);
    assert.ok(start >= 0 && end > start, 'debe deduplicar antes de renderizar cada formato');
    const key = ui.slice(start, end);
    assert.match(key, /ObjectGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.keysGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(valueGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(key, /filterGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(key => key !== 'formatId'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(key, /receivedFormatsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.filterGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(format =>/);
    assert.match(key, /seenFormatVariantsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hasGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(keyGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(key, /seenFormatVariantsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.addGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(keyGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.doesNotMatch(key, /fGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.formatId/, 'formatId no debe impedir colapsar duplicados exactos');
});

test('GenDownload de YouTube dispone de hasta 120 segundos por defecto', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.equal((source.match(/GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'|GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/g) || []).length, 2, 'el timeout real y el límite informado deben usar 120 segundos');
    assert.match(source, /MathGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.maxGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(4000, MathGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.minGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(120000, configuredYoutubeTimeoutGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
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
    assert.match(ui, /audioButtonGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.datasetGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.mode = availableAudioFormatsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.length > 1 GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'? 'menu' : 'direct'/);
    assert.match(ui, /transcriptionActionWrap'GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hidden = isImage/);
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
    assert.match(ui, /audioTechnicalLabelGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(format/);
    assert.match(ui, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.audioCodec/);
    assert.match(ui, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.bitrateKbps/);
    assert.match(ui, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.sampleRateHz/);
    assert.match(ui, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.bitDepth/);
    assert.match(ui, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.channels/);
    assert.doesNotMatch(ui, /formatGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.quality/);
    assert.doesNotMatch(ui, /calidad alta|calidad media|calidad baja/i);
    assert.match(ui, /sourceTabGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.hidden = !available/);
    assert.match(server, /sampleRateHz:/);
    assert.match(server, /bitDepth:/);
    assert.match(server, /channels:/);
    assert.doesNotMatch(server.slice(server.indexOf('function normalizeAudioFormats'), server.indexOf('function isAllowedGenDownloadStreamUrl')), /quality:/);
});

test('la transcripción desde enlace usa tokens de pista opacos y no acepta URLs del cliente', () => {
    const router = fs.readFileSync(path.join(__dirname, '..', 'transcription', 'router.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(router, /routerGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.postGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/jobsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/from-source'/);
    assert.match(router, /optionsGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.resolveSourceGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(formatIdGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(router, /GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'^GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'[a-f0-9GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000']GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'{36GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'}GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'$/);
    assert.match(server, /publicAudioFormatTokensGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.getGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(StringGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(formatToken/);
    assert.match(server, /fingerprint: audioFormatFingerprintGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(resultGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(server, /findSelectedAudio/);
    assert.match(server, /await assertPublicHttpUrlGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(urlGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
    assert.match(server, /appGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'.useGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/apiGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'/transcription', createTranscriptionRouterGENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'(GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'{ resolveSource: resolveAudioSourceForTranscription GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'}GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000')/);
});

test('la normalización de pistas de audio conserva únicamente metadatos técnicos reales', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function normalizeAudioFormats(');
    const end = source.indexOf('GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'nfunction isAllowedGenDownloadStreamUrl', start);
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

test('audio y vídeo comparten las mismas etapas visibles y marcan 100% al iniciar la descarga', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const audioStart = server.indexOf("app.post('/api/download-audio'");
    const audioEnd = server.indexOf("GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'napp.post('/api/download-best'", audioStart);
    const videoStart = server.indexOf("app.post('/api/download-best'");
    const videoEnd = server.indexOf("GENDOWNLOAD_YOUTUBE_TIMEOUT_MS \\|\\| '120000'napp.get('*'", videoStart);
    assert.ok(audioStart >= 0 && audioEnd > audioStart);
    assert.ok(videoStart >= 0 && videoEnd > videoStart);
    const audio = server.slice(audioStart, audioEnd);
    const video = server.slice(videoStart, videoEnd);
    for (const stage of ['conectando al servidor', 'esperando proveedor', 'obteniendo video', 'preparando video']) {
        assert.ok(audio.includes(stage), 'audio debe incluir ' + stage);
        assert.ok(video.includes(stage), 'vídeo debe incluir ' + stage);
    }
    assert.match(audio, /status:'completed',phase:'descarga iniciada',percent:100/);
    assert.match(video, /status: 'completed', phase: 'descarga iniciada', percent: 100/);
    assert.match(html, /'preparando descarga': 'Preparando descarga'/);
    assert.match(html, /'conectando al servidor': 'Conectando al servidor'/);
    assert.match(html, /'esperando proveedor': 'Esperando proveedor'/);
    assert.match(html, /'obteniendo video': 'Obteniendo vídeo'/);
    assert.match(html, /'preparando video': 'Preparando vídeo'/);
    assert.match(html, /'descarga iniciada': 'Descarga iniciada'/);
    assert.doesNotMatch(html, /Enviando MP3 al dispositivo|Convirtiendo a MP3/);
    assert.doesNotMatch(audio, /audioProgressStream|enviando MP3/);
    assert.doesNotMatch(video, /progressStream|enviando al dispositivo/);
});
