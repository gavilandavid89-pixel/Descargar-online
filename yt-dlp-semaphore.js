'use strict';

function createAbortError() {
    const error = new Error('La solicitud fue cancelada mientras esperaba un cupo de ejecución.');
    error.name = 'AbortError';
    error.code = 'ABORT_ERR';
    return error;
}

function createSemaphore(limit = 1) {
    const maxActive = Number.isInteger(limit) && limit > 0 ? limit : 1;
    let active = 0;
    let paused = false;
    const queue = [];

    function createRelease() {
        let released = false;
        return () => {
            if (released) return;
            released = true;
            active = Math.max(0, active - 1);
            pump();
        };
    }

    function pump() {
        while (!paused && active < maxActive && queue.length) {
            const waiter = queue.shift();
            waiter.signal?.removeEventListener('abort', waiter.onAbort);
            if (waiter.signal?.aborted) {
                waiter.reject(createAbortError());
                continue;
            }
            active++;
            waiter.resolve({
                queued: true,
                waitMs: Math.max(0, Date.now() - waiter.queuedAt),
                release: createRelease()
            });
        }
    }

    function acquire(signal, onQueued) {
        if (signal?.aborted) return Promise.reject(createAbortError());

        if (!paused && active < maxActive && queue.length === 0) {
            active++;
            return Promise.resolve({
                queued: false,
                waitMs: 0,
                release: createRelease()
            });
        }

        return new Promise((resolve, reject) => {
            const waiter = {
                signal, resolve, reject,
                queuedAt: Date.now(),
                onAbort: null
            };
            waiter.onAbort = () => {
                const index = queue.indexOf(waiter);
                if (index >= 0) queue.splice(index, 1);
                signal?.removeEventListener('abort', waiter.onAbort);
                reject(createAbortError());
            };
            queue.push(waiter);
            signal?.addEventListener('abort', waiter.onAbort, { once: true });
            try {
                onQueued?.({ active, queueDepth: queue.length, limit: maxActive });
            } catch {}
            if (signal?.aborted) waiter.onAbort();
            else pump();
        });
    }

    // Admit at most one queued job while resource pressure is recovering.
    // The gate remains paused so the next sample can re-check CPU and memory.
    function admitOne() {
        if (!paused || active >= maxActive || queue.length === 0) return false;
        while (queue.length) {
            const waiter = queue.shift();
            waiter.signal?.removeEventListener('abort', waiter.onAbort);
            if (waiter.signal?.aborted) {
                waiter.reject(createAbortError());
                continue;
            }
            active++;
            waiter.resolve({
                queued: true,
                waitMs: Math.max(0, Date.now() - waiter.queuedAt),
                release: createRelease()
            });
            return true;
        }
        return false;
    }

    function setPaused(value) {
        paused = Boolean(value);
        if (!paused) pump();
    }

    function getStats() {
        return { active, queued: queue.length, limit: maxActive };
    }

    return { acquire, getStats, setPaused, admitOne };
}

module.exports = { createSemaphore };
