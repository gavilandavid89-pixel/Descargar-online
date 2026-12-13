'use strict';

const fs = require('fs/promises');
const os = require('os');

const CGROUP = '/sys/fs/cgroup';

function parseKeyValue(text, key) {
    const line = String(text || '').split(/\r?\n/).find(item => item.startsWith(key + ' '));
    return line ? Number(line.slice(key.length + 1).trim()) : null;
}

function createCgroupResourceSampler(options = {}) {
    const readFile = options.readFile || fs.readFile;
    const now = options.now || (() => Number(process.hrtime.bigint() / 1000n));
    let previousCpu = null;

    async function readFirst(paths) {
        let lastError = null;
        for (const file of paths) {
            try {
                return String(await readFile(file, 'utf8')).trim();
            } catch (error) {
                if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
                lastError = error;
            }
        }
        if (lastError) throw lastError;
        throw new Error('No se encontraron archivos de métricas cgroup.');
    }

    async function readV2() {
        const files = [
            CGROUP + '/cpu.stat',
            CGROUP + '/cpu.max',
            CGROUP + '/memory.current',
            CGROUP + '/memory.max'
        ];
        const values = await Promise.all(files.map(async file => {
            try { return String(await readFile(file, 'utf8')).trim(); }
            catch (error) {
                if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
                throw error;
            }
        }));
        if (values.some(value => value === null)) return null;

        const usageUsec = parseKeyValue(values[0], 'usage_usec');
        const [quotaText, periodText] = values[1].split(/\s+/);
        const quota = quotaText === 'max' ? null : Number(quotaText);
        const period = Number(periodText);
        const quotaCpus = quota > 0 && period > 0 ? quota / period : os.cpus().length;
        const usedBytes = Number(values[2]);
        const limitBytes = values[3] === 'max' ? null : Number(values[3]);
        if (!Number.isFinite(usageUsec) || !Number.isFinite(usedBytes) || !Number.isFinite(limitBytes) || limitBytes <= 0) {
            return null;
        }
        return { usageUsec, quotaCpus, usedBytes, limitBytes };
    }

    async function readV1() {
        const [usageNsText, quotaText, periodText, usedText, limitText] = await Promise.all([
            readFirst([CGROUP + '/cpu,cpuacct/cpuacct.usage', CGROUP + '/cpuacct/cpuacct.usage']),
            readFirst([CGROUP + '/cpu,cpuacct/cpu.cfs_quota_us', CGROUP + '/cpu/cpu.cfs_quota_us']),
            readFirst([CGROUP + '/cpu,cpuacct/cpu.cfs_period_us', CGROUP + '/cpu/cpu.cfs_period_us']),
            readFirst([CGROUP + '/memory/memory.usage_in_bytes']),
            readFirst([CGROUP + '/memory/memory.limit_in_bytes'])
        ]);
        const usageNs = Number(usageNsText);
        const quota = Number(quotaText);
        const period = Number(periodText);
        const usedBytes = Number(usedText);
        const rawLimit = Number(limitText);
        // cgroup v1 uses a very large sentinel value when memory is unlimited.
        const limitBytes = Number.isFinite(rawLimit) && rawLimit > 0 && rawLimit < 2 ** 60 ? rawLimit : null;
        const quotaCpus = Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0
            ? quota / period
            : os.cpus().length;
        if (!Number.isFinite(usageNs) || !Number.isFinite(usedBytes) || !Number.isFinite(limitBytes) || limitBytes <= 0) {
            return null;
        }
        return { usageUsec: usageNs / 1000, quotaCpus, usedBytes, limitBytes };
    }

    return async function sampleResources() {
        let metrics = await readV2();
        if (!metrics) metrics = await readV1();
        if (!metrics) return { cpuPercent: null, memoryPercent: null, usedBytes: null, limitBytes: null };

        const timestampUsec = now();
        let cpuPercent = null;
        if (Number.isFinite(metrics.usageUsec) && previousCpu && timestampUsec > previousCpu.timestampUsec) {
            const elapsed = timestampUsec - previousCpu.timestampUsec;
            const consumed = metrics.usageUsec - previousCpu.usageUsec;
            if (consumed >= 0 && metrics.quotaCpus > 0) {
                cpuPercent = Math.max(0, Math.min(100, consumed / (elapsed * metrics.quotaCpus) * 100));
            }
        }
        previousCpu = { usageUsec: metrics.usageUsec, timestampUsec };
        const memoryPercent = metrics.limitBytes > 0
            ? Math.max(0, Math.min(100, metrics.usedBytes / metrics.limitBytes * 100))
            : null;
        return {
            cpuPercent,
            memoryPercent,
            usedBytes: metrics.usedBytes,
            limitBytes: metrics.limitBytes
        };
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
            // Both resource metrics must recover to 65% or lower before resuming.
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
