'use strict';

const fs = require('fs');
const path = require('path');

function createTickRecorder(root, job) {
    const directory = path.join(root, 'ticks');
    const filePath = path.join(directory, job.id + '.jsonl');
    const events = [];
    let sequence = 0;
    let lastAt = job.createdAt;
    let writeChain = Promise.resolve();

    fs.mkdirSync(directory, { recursive: true });

    function record(type, details = {}) {
        const at = Date.now();
        const event = {
            sequence: ++sequence,
            type,
            at,
            elapsedMs: Math.max(0, at - job.createdAt),
            deltaMs: Math.max(0, at - lastAt),
            ...details
        };
        lastAt = at;
        events.push(event);
        job.tickCount = sequence;
        job.lastTickAt = at;
        if (type.includes('activity') || type === 'engine_progress') {
            job.lastActivityAt = at;
            job.lastActivityType = type;
            if (details.process) job.currentProcess = details.process;
        }
        if (events.length > 300) events.shift();
        writeChain = writeChain
            .then(() => fs.promises.appendFile(filePath, JSON.stringify(event) + '\n'))
            .catch(error => console.error('[transcription-ticks]', job.id, error.message));
        return event;
    }

    async function flush() {
        await writeChain;
    }

    async function readAll() {
        await flush();
        try {
            const content = await fs.promises.readFile(filePath, 'utf8');
            return content.split('\n').filter(Boolean).map(line => JSON.parse(line));
        } catch (error) {
            if (error.code === 'ENOENT') return events.slice();
            throw error;
        }
    }

    return { record, flush, readAll, filePath, recent: () => events.slice() };
}

// Linux /proc counters let us distinguish a process that is actually consuming
// CPU or doing I/O from one that is merely still alive.
async function readProcessCounters(pid) {
    try {
        const [stat, io] = await Promise.all([
            fs.promises.readFile('/proc/' + pid + '/stat', 'utf8'),
            fs.promises.readFile('/proc/' + pid + '/io', 'utf8').catch(() => '')
        ]);
        const close = stat.lastIndexOf(')');
        if (close < 0) return null;
        const fields = stat.slice(close + 2).trim().split(/\s+/);
        const cpuTicks = Number(fields[11] || 0) + Number(fields[12] || 0);
        const counters = {};
        for (const line of io.split('\n')) {
            const match = /^(rchar|wchar|read_bytes|write_bytes):\s*(\d+)/.exec(line);
            if (match) counters[match[1]] = Number(match[2]);
        }
        return { cpuTicks, ...counters };
    } catch {
        return null;
    }
}

function monitorChildProcess(child, onActivity, sampleMs = 1000) {
    if (typeof onActivity !== 'function' || !child.pid) return () => {};
    let previous = null;
    let sampling = false;
    let stopped = false;

    const sample = async () => {
        if (sampling || stopped) return;
        sampling = true;
        try {
            const current = await readProcessCounters(child.pid);
            if (!current || stopped) return;
            if (previous) {
                const cpuDelta = current.cpuTicks - previous.cpuTicks;
                const ioDelta = {};
                for (const key of ['rchar', 'wchar', 'read_bytes', 'write_bytes']) {
                    const delta = (current[key] || 0) - (previous[key] || 0);
                    if (delta > 0) ioDelta[key] = delta;
                }
                if (cpuDelta > 0) onActivity('process_cpu_activity', { cpuTicksDelta: cpuDelta });
                if (Object.keys(ioDelta).length) onActivity('process_io_activity', ioDelta);
            }
            previous = current;
        } finally {
            sampling = false;
        }
    };

    sample().catch(() => {});
    const timer = setInterval(() => sample().catch(() => {}), sampleMs);
    timer.unref?.();
    return () => {
        stopped = true;
        clearInterval(timer);
    };
}

module.exports = { createTickRecorder, monitorChildProcess, readProcessCounters };
