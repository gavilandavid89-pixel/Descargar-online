'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { probeGenDownloadStream, normalizeProbeRange } = require('../gendownload-remote-probe');
const { probeGenDownloadFormats } = require('../gendownload-format-probe');

test('remote FFprobe rejects insecure URLs before opening a socket', async () => {
    await assert.rejects(
        probeGenDownloadStream('http://dl.gendownload.com/api/stream?token=test'),
        /host permitido/
    );
});

test('remote FFprobe rejects arbitrary public hosts', async () => {
    await assert.rejects(
        probeGenDownloadStream('https://example.com/video.mp4'),
        /host permitido/
    );
});

test('remote FFprobe rejects URL credentials', async () => {
    await assert.rejects(
        probeGenDownloadStream('https://user:pass@dl.gendownload.com/api/stream?token=test'),
        /host permitido/
    );
});

test('remote FFprobe forwards the configured read timeout to the child process', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-remote-probe'), 'utf8');
    assert.match(source, /readTimeoutUs: options\.readTimeoutUs/);
    assert.match(source, /options\.readTimeoutUs \|\| 60000000/);
});

test('remote FFprobe allows slow GenDownload headers but stops waiting immediately on an early response', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-remote-probe'), 'utf8');
    assert.match(source, /const DEFAULT_TIMEOUT_MS = 60000/);
    assert.match(source, /Math\.min\(45000, Number\(options\.responseHeaderTimeoutMs\)\)/);
    assert.match(source, /: 45000;/);
    assert.match(source, /response => \{ clearHeaderTimer\(\); markStage\('upstream_headers'\)/);
});

test('GenDownload streaming endpoints are probed sequentially without unsupported byte ranges', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-remote-probe'), 'utf8');
    assert.match(source, /sourceHost === 'gendownload\.com' \|\| sourceHost === 'dl\.gendownload\.com'/);
    assert.match(source, /rangeMode === 'forwarded' \? normalizeProbeRange/);
    assert.match(source, /range_omitted_for_stream_endpoint/);
    assert.match(source, /res\.setHeader\('accept-ranges', 'none'\)/);
});

test('remote FFprobe keeps bounded metadata reads and reports upstream timing on failures', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-remote-probe'), 'utf8');
    assert.match(source, /stageSummary = stageTimings\.map/);
    assert.match(source, /upstreamError=/);
    assert.match(source, /upstreamTimeoutMs/);
});

test('remote FFprobe converts open-ended reads into bounded byte ranges', () => {
    assert.equal(normalizeProbeRange('bytes=0-', 8 * 1024 * 1024), 'bytes=0-2097151');
    assert.equal(normalizeProbeRange('bytes=1048576-', 1024 * 1024), 'bytes=1048576-2097151');
    assert.equal(normalizeProbeRange('bytes=0-65535', 8 * 1024 * 1024), 'bytes=0-65535');
    assert.equal(normalizeProbeRange(null, 8 * 1024 * 1024), null);
});

test('remote FFprobe bounds DNS resolution and uses an unguessable local proxy path', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-remote-probe'), 'utf8');
    assert.match(source, /function resolvePinnedPublicIpv4\(hostname, signal, timeoutMs\)/);
    assert.match(source, /La resolución DNS del proveedor superó el tiempo máximo/);
    assert.match(source, /const proxyPath = '\/stream-' \+ crypto\.randomBytes\(18\)\.toString\('hex'\)/);
    assert.match(source, /req\.url !== proxyPath/);
});


test('GenDownload remote probing stops the batch immediately after missing HTTP response headers', async () => {
    let calls = 0;
    const formats = Array.from({ length: 7 }, (_, index) => ({
        url: 'https://rr1.googlevideo.com/videoplayback?format=' + index,
        formatId: 'gendownload-' + index,
        height: 0
    }));
    const result = await probeGenDownloadFormats(formats, {
        concurrency: 4,
        probe: async () => {
            calls++;
            const error = new Error('El proveedor no respondió las cabeceras HTTP dentro del límite de inspección.');
            error.code = 'UPSTREAM_HEADERS_TIMEOUT';
            throw error;
        }
    });
    assert.ok(calls <= 5, 'only the bounded in-flight probes and at most one pre-threshold probe may reach the unresponsive host');
    assert.equal(result.length, 7);
    assert.ok(result.every(format => format.qualityUnverified === true));
    assert.ok(result.every(format => format.metadataVerified === false));
});

test('remote FFprobe failure preserves phase and stage diagnostics without stream URLs', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-remote-probe'), 'utf8');
    assert.match(source, /failure\.phase = proxyErrorCode/);
    assert.match(source, /failure\.stageTimings = stageTimings/);
    assert.match(source, /failure\.upstreamBytes = upstreamBytes/);
    assert.match(source, /failure\.proxyErrorCode = proxyErrorCode/);
    assert.match(source, /UPSTREAM_SOCKET_TIMEOUT/);
    assert.match(source, /!stages\.includes\('upstream_first_byte'\)/);
    assert.match(source, /failure\.proxyError = String\(proxyError \|\| ''\)\.replace/);
});
