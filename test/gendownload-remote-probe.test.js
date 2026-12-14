'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { probeGenDownloadStream, normalizeProbeRange } = require('../gendownload-remote-probe');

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
    assert.match(source, /options\.readTimeoutUs \|\| 32000000/);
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
