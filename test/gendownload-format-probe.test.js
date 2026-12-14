'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { probeGenDownloadFormats, setRemoteProbeAdmissionPaused } = require('../gendownload-format-probe');

test('the default preselection analysis budget allows slow GenDownload CDN responses', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-format-probe'), 'utf8');
    assert.match(source, /const DEFAULT_BUDGET_MS = 120000/);
    assert.match(source, /timeoutMs: Math\.min\(60000, remainingMs\)/);
    assert.match(source, /upstreamTimeoutMs: Math\.min\(57000/);
});

test('FFprobe dimensions replace misleading GenDownload quality labels', async () => {
    const formats = await probeGenDownloadFormats([{
        formatId: 'gendownload-0',
        url: 'https://dl.gendownload.com/api/stream?t=test&i=0',
        width: 1920,
        height: 1920,
        qualityUnverified: false
    }], {
        probe: async () => ({
            video: { width: 1080, height: 1920, codec: 'h264' },
            audio: null
        })
    });

    assert.equal(formats[0].width, 1080);
    assert.equal(formats[0].height, 1920);
    assert.equal(formats[0].detectedWidth, 1080);
    assert.equal(formats[0].detectedHeight, 1920);
    assert.equal(formats[0].metadataVerified, true);
    assert.equal(formats[0].qualityUnverified, false);
    assert.equal(formats[0].probeAudioAvailable, false);
});

test('failed remote probes never expose provider-declared dimensions as verified', async () => {
    const formats = await probeGenDownloadFormats([{
        formatId: 'gendownload-1',
        url: 'https://dl.gendownload.com/api/stream?t=test&i=1',
        width: 3840,
        height: 2160,
        qualityUnverified: false
    }], {
        probe: async () => { throw new Error('remote probe unavailable'); }
    });

    assert.equal(formats[0].width, 0);
    assert.equal(formats[0].height, 0);
    assert.equal(formats[0].providerReportedWidth, 3840);
    assert.equal(formats[0].providerReportedHeight, 2160);
    assert.equal(formats[0].metadataVerified, false);
    assert.equal(formats[0].qualityUnverified, true);
});

test('remote format probing deduplicates URLs and respects bounded concurrency', async () => {
    const formats = [
        { formatId: 'a', url: 'https://dl.gendownload.com/api/stream?t=a&i=1' },
        { formatId: 'b', url: 'https://dl.gendownload.com/api/stream?t=b&i=2' },
        { formatId: 'c', url: 'https://dl.gendownload.com/api/stream?t=a&i=1' },
        { formatId: 'd', url: 'https://dl.gendownload.com/api/stream?t=c&i=3' }
    ];
    let active = 0;
    let maximumActive = 0;
    let calls = 0;
    const result = await probeGenDownloadFormats(formats, {
        concurrency: 2,
        probe: async () => {
            calls++;
            active++;
            maximumActive = Math.max(maximumActive, active);
            await new Promise(resolve => setTimeout(resolve, 10));
            active--;
            return { video: { width: 1280, height: 720 }, audio: { codec: 'aac' } };
        }
    });

    assert.equal(calls, 3);
    assert.equal(maximumActive, 2);
    assert.equal(result.length, 4);
    assert.ok(result.every(format => format.metadataVerified && format.height === 720));
});

test('invalid FFprobe dimensions are not accepted as verified metadata', async () => {
    const result = await probeGenDownloadFormats([{
        formatId: 'bad',
        url: 'https://dl.gendownload.com/api/stream?t=bad&i=4',
        height: 1080
    }], {
        probe: async () => ({ video: { width: 0, height: 1080 } })
    });
    assert.equal(result[0].metadataVerified, false);
    assert.equal(result[0].height, 0);
});

test('the FFprobe semaphore is shared across simultaneous format analyses', async () => {
    let active = 0;
    let maximumActive = 0;
    const makeFormats = prefix => Array.from({ length: 4 }, (_, index) => ({
        formatId: prefix + '-' + index,
        url: 'https://dl.gendownload.com/api/stream?t=' + prefix + '&i=' + index
    }));
    const probe = async () => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
        return { video: { width: 1080, height: 1920 }, audio: null };
    };
    const [first, second] = await Promise.all([
        probeGenDownloadFormats(makeFormats('first'), { concurrency: 4, budgetMs: 10000, probe }),
        probeGenDownloadFormats(makeFormats('second'), { concurrency: 4, budgetMs: 10000, probe })
    ]);
    assert.equal(first.length + second.length, 8);
    assert.equal(maximumActive, 4);
});

test('the analysis budget also bounds time waiting for global probe admission', async () => {
    setRemoteProbeAdmissionPaused(true);
    const startedAt = Date.now();
    try {
        const result = await probeGenDownloadFormats([{
            formatId: 'queued',
            url: 'https://dl.gendownload.com/api/stream?t=queued&i=1'
        }], {
            concurrency: 1,
            budgetMs: 1000,
            probe: async () => { throw new Error('must not start while admission is paused'); }
        });
        assert.equal(result[0].probeFailure, 'budget_exhausted');
        assert.ok(Date.now() - startedAt < 2500);
    } finally {
        setRemoteProbeAdmissionPaused(false);
    }
});
