'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSemaphore } = require('../yt-dlp-semaphore');
const { createResourceAdmissionController, createCgroupResourceSampler } = require('../resource-admission');

test('cgroup sampler calculates CPU relative to the container quota', async () => {
    let usage = 1000000;
    let timestamp = 1000000;
    const readFile = async file => {
        if (file.endsWith('/cpu.stat')) return 'usage_usec ' + usage + '\nuser_usec 0\nsystem_usec 0';
        if (file.endsWith('/cpu.max')) return '100000 100000';
        if (file.endsWith('/memory.current')) return '400';
        if (file.endsWith('/memory.max')) return '1000';
        throw new Error('Unexpected cgroup path: ' + file);
    };
    const sampler = createCgroupResourceSampler({
        readFile,
        now: () => timestamp
    });
    const first = await sampler();
    assert.equal(first.cpuPercent, null);
    usage += 700000;
    timestamp += 1000000;
    const second = await sampler();
    assert.equal(second.cpuPercent, 70);
    assert.equal(second.memoryPercent, 40);
});



test('cgroup sampler falls back to cgroup v1 when v2 files are unavailable', async () => {
    let usageNs = 1000000000;
    let timestamp = 1000000;
    const readFile = async file => {
        if (file.endsWith('/cpu.stat') || file.endsWith('/cpu.max') ||
            file.endsWith('/memory.current') || file.endsWith('/memory.max')) {
            const error = new Error('not found');
            error.code = 'ENOENT';
            throw error;
        }
        if (file.endsWith('/cpuacct.usage')) return String(usageNs);
        if (file.endsWith('/cpu.cfs_quota_us')) return '100000';
        if (file.endsWith('/cpu.cfs_period_us')) return '100000';
        if (file.endsWith('/memory.usage_in_bytes')) return '400';
        if (file.endsWith('/memory.limit_in_bytes')) return '1000';
        const error = new Error('Unexpected cgroup path: ' + file);
        error.code = 'ENOENT';
        throw error;
    };
    const sampler = createCgroupResourceSampler({ readFile, now: () => timestamp });
    const first = await sampler();
    assert.equal(first.cpuPercent, null);
    usageNs += 700000000;
    timestamp += 1000000;
    const second = await sampler();
    assert.equal(second.cpuPercent, 70);
    assert.equal(second.memoryPercent, 40);
});

test('startup keeps admissions closed until CPU and memory metrics are known', async () => {
    const semaphore = createSemaphore(1);
    let sample = { cpuPercent: null, memoryPercent: 20 };
    const controller = createResourceAdmissionController(semaphore, {
        sampleResources: async () => sample
    });
    const queuedPromise = semaphore.acquire();
    await controller.checkNow();
    assert.equal(controller.getState().paused, true);
    assert.equal(semaphore.getStats().queued, 1);

    sample = { cpuPercent: 30, memoryPercent: 20 };
    await controller.checkNow();
    const slot = await queuedPromise;
    assert.equal(controller.getState().paused, false);
    slot.release();
    controller.stop();
});

test('resource pressure pauses only new admissions and lets active work finish', async () => {
    const semaphore = createSemaphore(1);
    let sample = { cpuPercent: 40, memoryPercent: 30 };
    const controller = createResourceAdmissionController(semaphore, {
        sampleResources: async () => sample
    });
    await controller.checkNow();
    assert.equal(controller.getState().paused, false);
    const active = await semaphore.acquire();

    sample = { cpuPercent: 69.9, memoryPercent: 30 };
    await controller.checkNow();
    assert.equal(controller.getState().paused, false, 'admission remains open below 70 percent');

    sample = { cpuPercent: 70, memoryPercent: 30 };
    await controller.checkNow();
    assert.equal(controller.getState().paused, true);
    assert.equal(semaphore.getStats().active, 1);

    let queuedStarted = false;
    const queuedPromise = semaphore.acquire().then(slot => {
        queuedStarted = true;
        return slot;
    });
    active.release();

    assert.equal(semaphore.getStats().active, 0);
    assert.equal(semaphore.getStats().queued, 1);
    assert.equal(queuedStarted, false);

    sample = { cpuPercent: 48, memoryPercent: 50 };
    await controller.checkNow();
    const queued = await queuedPromise;
    assert.equal(queued.queued, true);
    assert.equal(semaphore.getStats().active, 1);
    queued.release();
    controller.stop();
});


test('recovery admits queued downloads one at a time and preserves FIFO order', async () => {
    const semaphore = createSemaphore(2);
    let sample = { cpuPercent: 40, memoryPercent: 30 };
    const controller = createResourceAdmissionController(semaphore, {
        sampleResources: async () => sample
    });
    await controller.checkNow();
    const activeA = await semaphore.acquire();
    const activeB = await semaphore.acquire();
    sample = { cpuPercent: 72, memoryPercent: 30 };
    await controller.checkNow();

    const order = [];
    const firstPromise = semaphore.acquire().then(slot => {
        order.push('first');
        return slot;
    });
    const secondPromise = semaphore.acquire().then(slot => {
        order.push('second');
        return slot;
    });
    activeA.release();

    sample = { cpuPercent: 65, memoryPercent: 65 };
    await controller.checkNow();
    const first = await firstPromise;
    assert.deepEqual(order, ['first']);
    assert.equal(semaphore.getStats().queued, 1);
    assert.equal(controller.getState().paused, true);

    activeB.release();
    await controller.checkNow();
    const second = await secondPromise;
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(semaphore.getStats().queued, 0);
    assert.equal(controller.getState().paused, false);

    first.release();
    second.release();
    controller.stop();
});

test('memory pressure pauses admission even when CPU is low', async () => {
    const semaphore = createSemaphore(2);
    let sample = { cpuPercent: 20, memoryPercent: 40 };
    const controller = createResourceAdmissionController(semaphore, {
        sampleResources: async () => sample
    });

    await controller.checkNow();
    assert.equal(controller.getState().paused, false);
    sample = { cpuPercent: 20, memoryPercent: 75 };
    await controller.checkNow();
    assert.equal(controller.getState().paused, true);

    sample = { cpuPercent: 40, memoryPercent: 66 };
    await controller.checkNow();
    assert.equal(controller.getState().paused, true, 'both resources must be at or below 65 percent before admission resumes');

    sample = { cpuPercent: 40, memoryPercent: 65 };
    await controller.checkNow();
    assert.equal(controller.getState().paused, false);
    controller.stop();
});

test('unknown metrics cannot falsely resume a paused admission gate', async () => {
    const semaphore = createSemaphore(1);
    let sample = { cpuPercent: 40, memoryPercent: 40 };
    const controller = createResourceAdmissionController(semaphore, {
        sampleResources: async () => sample
    });

    await controller.checkNow();
    assert.equal(controller.getState().paused, false);
    sample = { cpuPercent: 80, memoryPercent: 40 };
    await controller.checkNow();
    assert.equal(controller.getState().paused, true);
    sample = { cpuPercent: 40, memoryPercent: null };
    await controller.checkNow();
    assert.equal(controller.getState().paused, true);
    controller.stop();
});

test('public download status never exposes queue position or resource metrics', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const routeStart = server.indexOf("app.get('/api/download-status/:jobId'");
    const routeEnd = server.indexOf("app.get('/api/health'", routeStart);
    const route = server.slice(routeStart, routeEnd);
    assert.ok(routeStart >= 0 && routeEnd > routeStart);
    assert.doesNotMatch(route, /queueDepth|queued|cpuPercent|memoryPercent|resourceAdmission|position/);
    assert.doesNotMatch(route, /en cola n[º#]?\s*\d+/i);
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(ui, /queueDepth|en cola:\s*\d+|esperando cupo de ejecución/i);
    assert.doesNotMatch(ui, /En cola de procesamiento/i);
    assert.match(ui, /queue|queued|cola/i);
});
