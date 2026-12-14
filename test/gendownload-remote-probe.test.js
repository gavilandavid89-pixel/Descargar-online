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
