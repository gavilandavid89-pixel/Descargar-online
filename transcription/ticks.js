'use strict';

const fs = require('fs');
const path = require('path');

const MEMORY_EVENT_LIMIT = 300;
const IO_COUNTERS = ['rchar', 'wchar', 'read_bytes', 'write_bytes'];

function createTickRecorder(root, job) {
    const directory = path.join(root, 'ticks');
    const filePath = path.join(directory, job.id + '.jsonl');
    const recentEvents = [];
    let sequence = 0;
    let lastMonotonicTime = process.hrtime.bigint();
    let writeChain = Promise.resolve();
    let writeError = null;

    fs.mkdirSync(directory, { recursive: true });

    function record(type, details = {}) {
        const wallTime = Date.now();
        const monotonicTime = process.hrtime.bigint();
        const elapsedMs = Number(monotonicTime - recorderStartedAt) / 1e6;
        const deltaMs = Number(monotonicTime - lastMonotonicTime) / 1e6;
        lastMonotonicTime = monotonicTime;

        // Caller metadata is deliberately placed before authoritative event fields.
        const event = {
            ...details,
            sequence: ++sequence,
            type: String(type),
            at: wallTime,
            elapsedMs: Math.max(0, Math.round(elapsedMs)),
            deltaMs: Math.max(0, Math.round(deltaMs)),
        };

        recentEvents.push(event);
        if (recentEvents.length > MEMORY_EVENT_LIMIT) recentEvents.shift();

        job.tickCount = sequence;
        job.lastTickAt = wallTime;
        if (event.type.includes('activity') || event.type === 'engine_progress') {
            job.lastActivityAt = wallTime;
            job.lastActivityType = event.type;
            if (event.process) job.currentProcess = event.process;
        }

        const line = JSON.stringify(event) + '\n';
        writeChain = writeChain.then(() => fs.promises.appendFile(filePath, line)).catch(error => {
            if (!writeError) writeError = error;
            console.error('[transcription-ticks]', job.id, error.message);
        });
        return event;
    }

    const recorderStartedAt = process.hrtime.bigint();

    async function flush() {
        await writeChain;
        if (writeError) throw writeError;
    }

    async function readAll() {
        await flush();
        try {
            const content = await fs.promises.readFile(filePath, 'utf8');
            const lines = content.split('\n');
            if (lines[lines.length - 1] === '') lines.pop();
            return lines.filter(Boolean).map((line, index) => {
                try {
                    return JSON.parse(line);
                } catch (error) {
                    const isTrailingPartialLine = index === lines.length - 1 && !content.endsWith('\n');
                    if (isTrailingPartialLine) return null;
                    throw new Error('Historial de ticks corrupto en la línea ' + (index + 1) + ': ' + error.message);
                }
            }).filter(Boolean);
        } catch (error) {
            if (error.code === 'ENOENT') return recentEvents.slice();
            throw error;
        }
    }

    return {
        record,
        flush,
        readAll,
        filePath,
        recent: () => recentEvents.slice(),
        getWriteError: () => writeError,
    };
}

// Linux /proc counters distinguish real CPU or I/O work from a process that is
// merely alive. startTimeTicks protects against PID reuse between samples.
async function readProcessCounters(pid) {
    if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return null;

    try {
        const [stat, io] = await Promise.all([
            fs.promises.readFile('/proc/' + pid + '/stat', 'utf8'),
            fs.promises.readFile('/proc/' + pid + '/io', 'utf8').catch(() => ''),
        ]);

        // comm is parenthesized and may itself contain spaces or parentheses.
        const close = stat.lastIndexOf(')');
        if (close < 0) return null;
        const fields = stat.slice(close + 2).trim().split(/\s+/);
        // After comm: state=0, utime=11, stime=12, starttime=19.
        if (fields.length < 20) return null;

        const userTicks = Number(fields[11]);
        const systemTicks = Number(fields[12]);
        const startTimeTicks = Number(fields[19]);
        if (![userTicks, systemTicks, startTimeTicks].every(Number.isFinite)) return null;

        const counters = {};
        for (const line of io.split('\n')) {
            const match = /^(rchar|wchar|read_bytes|write_bytes):\s*(\d+)/.exec(line);
            if (match) counters[match[1]] = Number(match[2]);
        }

        return { cpuTicks: userTicks + systemTicks, startTimeTicks, ...counters };
    } catch {
        // The process can exit between samples or /proc access can be restricted.
        return null;
    }
}

function monitorChildProcess(child, onActivity, sampleMs = 1000) {
    if (typeof onActivity !== 'function' || !child || !Number.isInteger(child.pid) || child.pid <= 0) {
        return () => {};
    }

    const interval = Math.max(100, Number(sampleMs) || 1000);
    let previous = null;
    let previousSampleAt = null;
    let sampling = false;
    let stopped = false;
    let timer = null;

    const emit = (type, details) => {
        try {
            onActivity(type, details);
        } catch (error) {
            console.error('[transcription-ticks] activity callback failed:', error.message);
        }
    };

    const stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer) clearInterval(timer);
        child.removeListener('close', stop);
        child.removeListener('error', stop);
    };

    const sample = async () => {
        if (sampling || stopped) return;
        sampling = true;
        try {
            const current = await readProcessCounters(child.pid);
            const sampledAt = process.hrtime.bigint();
            if (!current || stopped) return;

            // A changed start time means the PID now belongs to another process.
            if (previous && current.startTimeTicks !== previous.startTimeTicks) {
                emit('process_identity_changed', { pid: child.pid });
                stop();
                return;
            }

            if (previous) {
                const sampleIntervalMs = Math.max(0, Number(sampledAt - previousSampleAt) / 1e6);
                const cpuDelta = current.cpuTicks - previous.cpuTicks;
                const ioDelta = {};
                for (const key of IO_COUNTERS) {
                    const delta = (current[key] || 0) - (previous[key] || 0);
                    if (delta > 0) ioDelta[key] = delta;
                }

                // Emit only positive counter deltas: a live-but-idle process is not activity.
                if (cpuDelta > 0) emit('process_cpu_activity', {
                    cpuTicksDelta: cpuDelta,
                    sampleIntervalMs: Math.round(sampleIntervalMs),
                });
                if (Object.keys(ioDelta).length) emit('process_io_activity', {
                    ...ioDelta,
                    sampleIntervalMs: Math.round(sampleIntervalMs),
                });
            }
            previous = current;
            previousSampleAt = sampledAt;
        } finally {
            sampling = false;
        }
    };

    child.once('close', stop);
    child.once('error', stop);
    timer = setInterval(() => {
        sample().catch(error => console.error('[transcription-ticks] sample failed:', error.message));
    }, interval);
    timer.unref?.();
    sample().catch(error => console.error('[transcription-ticks] sample failed:', error.message));

    return stop;
}

module.exports = { createTickRecorder, monitorChildProcess, readProcessCounters };
