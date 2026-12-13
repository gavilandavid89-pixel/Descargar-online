'use strict';

const fs = require('fs/promises');
const os = require('os');

const CGROUP = '/sys/fs/cgroup';

function parseKeyValue(text, key) {
    const line = String(text || '').split('\n').find(item => item.startsWith(key + ' '));
    return line ? Number(line.slice(key.length + 1).trim()) : null;
}

function createCgroupResourceSampler(options = {}) {
    const readFile = options.readFile || fs.readFile;
    const now = options.now || (() => Number(process.hrtime.bigint() / 1000n));
    let previousCpu = null;

    return async function sampleResources() {
        const [cpuStat, cpuMax, memoryCurrent, memoryMax] = await Promise.all([
            readFile(CGROUP + '/cpu.stat', 'utf8'),
            readFile(CGROUP + '/cpu.max', 'utf8'),
            readFile(CGROUP + '/memory.current', 'utf8'),
            readFile(CGROUP + '/memory.max', 'utf8')
        ]);
        const usageUsec = parseKeyValue(cpuStat, 'usage_usec');
        const [quotaText, periodText] = String(cpuMax).trim().split(/\s+/);
        const quota = quotaText === 'max' ? null : Number(quotaText);
        const period = Number(periodText);
        const quotaCpus = quota > 0 && period > 0 ? quota / period : os.cpus().length;
        const timestampUsec = now();
        let cpuPercent = null;
        if (Number.isFinite(usageUsec) && previousCpu && timestampUsec > previousCpu.timestampUsec) {
            const elapsed = timestampUsec - previousCpu.timestampUsec;
            const consumed = usageUsec - previousCpu.usageUsec;
            if (consumed >= 0 && quotaCpus > 0) {
                cpuPercent = Math.max(0, Math.min(100, consumed / (elapsed * quotaCpus) * 100));
            }
        }
        previousCpu = { usageUsec, timestampUsec };

        const usedBytes = Number(memoryCurrent);
        const limitBytes = memoryMax === 'max' ? null : Number(memoryMax);
        const memoryPercent = Number.isFinite(usedBytes) && Number.isFinite(limitBytes) && limitBytes > 0
            ? Math.max(0, Math.min(100, usedBytes / limitBytes * 100))
            : null;
        return { cpuPercent, memoryPercent, usedBytes, limitBytes };
    };
}

function createResourceAdmissionController(semaphore, options = {}) {
    if (!semaphore || typeof semaphore.setPaused !== 'function') {
        throw new TypeError('El semáforo debe permitir pausar nuevas admisiones.');
    }
    const pauseAt = Number.isFinite(options.pauseAt) ? options.pauseAt : 70;
    const resumeAt = Number.isFinite(options.resumeAt) ? options.resumeAt : 65;
    const intervalMs = Number.isFinite(options.intervalMs) ? options.intervalMs : 2000;
    if (resumeAt < 0 || pauseAt > 100 || resumeAt >= pauseAt || intervalMs < 250) {
        throw new RangeError('Los umbrales o el intervalo de admisión no son válidos.');
    }
    const sampleResources = options.sampleResources || createCgroupResourceSampler();
    const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
    // Fail closed on startup until both resource metrics are available.
    let paused = true;
    semaphore.setPaused(true);
    let timer = null;
    let checking = false;
    let lastSample = null;

    async function checkNow() {
        if (checking) return lastSample;
        checking = true;
        try {
            const sample = await sampleResources();
            lastSample = sample;
            const cpu = sample?.cpuPercent;
            const memory = sample?.memoryPercent;
            const cpuKnown = Number.isFinite(cpu);
            const memoryKnown = Number.isFinite(memory);
            const pressure = (cpuKnown && cpu >= pauseAt) || (memoryKnown && memory >= pauseAt);
            // Never reopen the gate until both cgroup metrics confirm recovery.
            const recovered = cpuKnown && memoryKnown && cpu <= resumeAt && memory <= resumeAt;
            if (!paused && pressure) {
                paused = true;
                semaphore.setPaused(true);
                onChange({ paused, sample, reason: 'resource_threshold_reached' });
            } else if (paused && recovered) {
                const queuedBefore = semaphore.getStats?.().queued || 0;
                if (queuedBefore > 0 && typeof semaphore.admitOne === 'function') {
                    const admitted = semaphore.admitOne();
                    const queuedAfter = semaphore.getStats?.().queued || 0;
                    if (admitted && queuedAfter > 0) {
                        onChange({ paused: true, sample, reason: 'one_queued_job_admitted' });
                    } else if (admitted) {
                        paused = false;
                        semaphore.setPaused(false);
                        onChange({ paused, sample, reason: 'resources_recovered' });
                    } else {
                        // No free slot yet. Keep the gate closed until a later
                        // sample can admit one waiter after an active job finishes.
                        onChange({ paused: true, sample, reason: 'waiting_for_active_slot' });
                    }
                } else {
                    paused = false;
                    semaphore.setPaused(false);
                    onChange({ paused, sample, reason: 'resources_recovered' });
                }
            }
            return sample;
        } finally {
            checking = false;
        }
    }

    function start() {
        if (timer) return;
        checkNow().catch(error => onChange({ paused, error, reason: 'resource_sample_failed' }));
        timer = setInterval(() => {
            checkNow().catch(error => onChange({ paused, error, reason: 'resource_sample_failed' }));
        }, intervalMs);
        timer.unref?.();
    }

    function stop() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    function getState() {
        return { paused, lastSample, thresholds: { pauseAt, resumeAt } };
    }

    return { start, stop, checkNow, getState };
}

module.exports = { createCgroupResourceSampler, createResourceAdmissionController };
