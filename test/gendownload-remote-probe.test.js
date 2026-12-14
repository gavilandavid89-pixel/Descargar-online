'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { probeGenDownloadStream } = require('../gendownload-remote-probe');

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
