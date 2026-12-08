'use strict';

const PLATFORM_TESTS = [
    ['youtube', process.env.TEST_YOUTUBE_URL, ['youtube.com', 'youtu.be']],
    ['tiktok', process.env.TEST_TIKTOK_URL, ['tiktok.com']],
    ['instagram', process.env.TEST_INSTAGRAM_URL, ['instagram.com']],
    ['facebook', process.env.TEST_FACEBOOK_URL, ['facebook.com', 'fb.watch']],
    ['x', process.env.TEST_X_URL, ['x.com', 'twitter.com']],
    ['douyin', process.env.TEST_DOUYIN_URL, ['douyin.com']],
    ['reddit', process.env.TEST_REDDIT_URL, ['reddit.com', 'redd.it']]
].filter(([, url]) => String(url || '').trim());

const BASE_URL = process.env.DOWNLOADER_BASE_URL || 'http://127.0.0.1:3000';
const LOG_PATH = '/tmp/downloader-server.log';
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;

function assertAllowedPlatformUrl(platform, rawUrl, hosts) {
    let parsed;
    try { parsed = new URL(rawUrl); } catch { throw new Error(platform + ': URL inválida'); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error(platform + ': solo se aceptan URL HTTP(S) públicas sin credenciales');
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!hosts.some(allowed => host === allowed || host.endsWith('.' + allowed))) {
        throw new Error(platform + ': el host no corresponde a la plataforma declarada (' + host + ')');
    }
}

async function postJson(path, payload, timeoutMs) {
    const response = await fetch(BASE_URL + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error('HTTP ' + response.status + ': ' + (data.error || 'respuesta no válida') +
            (data.failureCode ? ' [' + data.failureCode + ']' : ''));
    }
    return data;
}

async function assertPrimaryProvider(platform, diagnosticId, formatCount) {
    const fs = require('node:fs');
    const logs = fs.existsSync(LOG_PATH) ? fs.readFileSync(LOG_PATH, 'utf8') : '';
    const matching = logs.split(/\r?\n/).filter(line => line.includes('[provider response]') && line.includes(diagnosticId));
    const parseEntries = marker => logs.split(/\\r?\\n/)
        .filter(line => line.includes(marker) && line.includes(diagnosticId))
        .map(line => {
            const start = line.indexOf('{');
            try { return JSON.parse(line.slice(start)); } catch { return null; }
        })
        .filter(entry => entry && entry.platform === platform && entry.provider === 'yt-dlp');
    const primary = parseEntries('[provider response]').at(-1);
    const normalized = parseEntries('[provider normalized]').at(-1);

    if (!primary) {
        throw new Error(platform + ': yt-dlp no registró una respuesta exitosa; el respaldo pudo haber resuelto la extracción.');
    }
    if (!Number(primary.formats || 0)) {
        throw new Error(platform + ': yt-dlp respondió, pero devolvió cero formatos en bruto.');
    }
    if (!normalized || !Number(normalized.formats || 0)) {
        throw new Error(platform + ': yt-dlp no produjo formatos normalizados; no cuenta como proveedor principal funcional.');
    }
    console.log('PRIMARY_OK ' + platform + ' provider=yt-dlp rawFormats=' + primary.formats + ' normalizedFormats=' + normalized.formats + ' apiFormats=' + formatCount);
}

async function testPlatform(platform, rawUrl, hosts) {
    assertAllowedPlatformUrl(platform, rawUrl, hosts);
    console.log('\n=== ' + platform + ' ===');

    const info = await postJson('/api/formats', { url: rawUrl }, 150000);
    if (info.platform !== platform) {
        throw new Error(platform + ': el servidor detectó la plataforma como ' + String(info.platform));
    }
    if (!Array.isArray(info.formats) || info.formats.length === 0) {
        throw new Error(platform + ': /api/formats no devolvió formatos descargables');
    }

    await assertPrimaryProvider(platform, info.diagnosticId, info.formats.length);

    const selected = [...info.formats]
        .filter(item => Number.isInteger(Number(item.height)) && Number(item.height) > 0 && item.formatId)
        .sort((a, b) => Number(a.height) - Number(b.height))[0];
    if (!selected) throw new Error(platform + ': no hay una pista seleccionable');

    const response = await fetch(BASE_URL + '/api/download-best', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            url: rawUrl,
            height: Number(selected.height),
            formatId: String(selected.formatId)
        }),
        signal: AbortSignal.timeout(240000),
        redirect: 'follow'
    });

    if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        throw new Error(platform + ': /api/download-best respondió HTTP ' + response.status + ' ' + detail);
    }

    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const reader = response.body?.getReader();
    if (!reader) throw new Error(platform + ': la respuesta de descarga no tiene cuerpo');

    let bytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value?.byteLength || 0;
            if (bytes > MAX_DOWNLOAD_BYTES) {
                await reader.cancel();
                throw new Error(platform + ': el clip de prueba supera el límite de 50 MB; usa un vídeo corto');
            }
        }
    } finally {
        try { reader.releaseLock(); } catch {}
    }

    if (bytes < 1024) throw new Error(platform + ': la ruta de descarga no entregó suficientes bytes (' + bytes + ')');
    if (!(contentType.startsWith('video/') || contentType.startsWith('application/octet-stream') ||
          contentType.startsWith('audio/'))) {
        throw new Error(platform + ': tipo de contenido inesperado en la descarga: ' + contentType);
    }

    console.log('DOWNLOAD_OK ' + platform + ' height=' + selected.height + 'p bytes=' + bytes + ' contentType=' + contentType);
}

async function main() {
    if (!PLATFORM_TESTS.length) {
        throw new Error('No se proporcionaron URLs. Ejecuta la acción manual e introduce al menos una URL pública de prueba.');
    }

    const failures = [];
    for (const [platform, url, hosts] of PLATFORM_TESTS) {
        try {
            await testPlatform(platform, url.trim(), hosts);
        } catch (error) {
            failures.push({ platform, message: String(error?.message || error) });
            console.error('PLATFORM_FAILED ' + platform + ': ' + String(error?.message || error));
        }
    }

    console.log('\n=== RESUMEN ===');
    for (const [platform] of PLATFORM_TESTS) {
        const failed = failures.find(item => item.platform === platform);
        console.log((failed ? 'FAIL ' : 'PASS ') + platform + (failed ? ' — ' + failed.message : ''));
    }
    if (failures.length) process.exitCode = 1;
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
