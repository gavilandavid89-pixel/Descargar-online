'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { probeGenDownloadFormats, validDimensions, setRemoteProbeAdmissionPaused } = require('../gendownload-format-probe');

test('the default preselection analysis budget allows slow GenDownload CDN responses', () => {
    const fs = require('node:fs');
    const source = fs.readFileSync(require.resolve('../gendownload-format-probe'), 'utf8');
    assert.match(source, /const DEFAULT_BUDGET_MS = 120000/);
    const server = fs.readFileSync(require.resolve('../server'), 'utf8');
    assert.match(server, /GENDOWNLOAD_ANALYSIS_BUDGET_MS = 120000/);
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


test('a single upstream header timeout does not cancel other formats in the same batch', async () => {
    const formats = [0, 1, 2].map(index => ({
        formatId: 'gendownload-' + index,
        url: 'https://dl.gendownload.com/api/stream?t=continue&i=' + index,
        width: 1920,
        height: 1080
    }));
    let calls = 0;
    const result = await probeGenDownloadFormats(formats, {
        concurrency: 2,
        budgetMs: 120000,
        probe: async () => {
            calls++;
            if (calls === 1) {
                const error = new Error('one format stream did not return headers in time');
                error.code = 'UPSTREAM_HEADERS_TIMEOUT';
                error.phase = 'upstream_headers';
                throw error;
            }
            return { video: { width: 1280, height: 720 } };
        }
    });

    assert.equal(calls, 3);
    assert.equal(result.length, 3);
    assert.equal(result[0].metadataVerified, false);
    assert.equal(result[0].qualityUnverified, true);
    assert.ok(result.slice(1).every(format => format.metadataVerified && format.height === 720));
    assert.equal(result[0].providerReportedHeight, 1080);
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

test('remote format analysis emits progressive updates as formats finish', async () => {
    const updates = [];
    const formats = [0, 1, 2].map(index => ({
        formatId: 'progress-' + index,
        url: 'https://dl.gendownload.com/api/stream?t=progress&i=' + index
    }));
    const result = await probeGenDownloadFormats(formats, {
        concurrency: 1, budgetMs: 5000,
        probe: async () => ({ video: { width: 1280, height: 720 }, audio: null }),
        onProgress: update => updates.push(update)
    });
    assert.equal(result.length, 3);
    assert.equal(updates.length, 3);
    assert.deepEqual(updates.map(update => update.completed), [1, 2, 3]);
    assert.ok(updates.every(update => update.total === 3 && update.result.ok));
});

test('repeated header timeouts stop scheduling one unresponsive host but report every skipped format', async () => {
    let calls = 0;
    const updates = [];
    const formats = Array.from({ length: 4 }, (_, index) => ({
        formatId: 'fail-progress-' + index,
        url: 'https://dl.gendownload.com/api/stream?t=fail-progress&i=' + index
    }));
    const result = await probeGenDownloadFormats(formats, {
        concurrency: 1, budgetMs: 5000,
        probe: async () => {
            calls++;
            const error = new Error('HTTP response headers timed out');
            error.code = 'UPSTREAM_HEADERS_TIMEOUT';
            error.phase = 'upstream_headers';
            error.stageTimings = [{ stage: 'tls_connected', elapsedMs: 12 }];
            throw error;
        },
        onProgress: update => updates.push(update)
    });
    assert.equal(calls, 2);
    assert.equal(updates.length, 4);
    assert.equal(updates[0].completed, 1);
    assert.equal(updates[0].result.ok, false);
    assert.equal(updates[0].result.phase, 'upstream_headers');
    assert.deepEqual(updates[0].result.stageTimings, [{ stage: 'tls_connected', elapsedMs: 12 }]);
    assert.equal(updates[2].result.reason, 'host_unresponsive');
    assert.equal(updates[3].result.reason, 'host_unresponsive');
    assert.ok(result.every(format => format.qualityUnverified === true));
});


test('accepts portrait 8K dimensions within the 8K pixel budget', () => {
    assert.equal(validDimensions({ width: 4320, height: 7680 }), true);
    assert.equal(validDimensions({ width: 7680, height: 4320 }), true);
    assert.equal(validDimensions({ width: 7680, height: 7680 }), false);
});
