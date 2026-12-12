'use strict';

async function raceProviders(providers, parentSignal, options = {}) {
    if (!Array.isArray(providers) || providers.length < 2 ||
        providers.some(provider => !provider || typeof provider.run !== 'function' ||
            typeof provider.name !== 'string' || !provider.name.trim())) {
        throw new TypeError('Se requieren al menos dos proveedores válidos para iniciar una carrera.');
    }
    const timeoutMs = Number(options.timeoutMs || 0);
    if (timeoutMs && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000)) {
        throw new RangeError('El límite de la carrera debe estar entre 1000 y 120000 ms.');
    }
    if (parentSignal?.aborted) {
        const error = parentSignal.reason instanceof Error ? parentSignal.reason : new Error('La solicitud fue cancelada.');
        error.name = error.name || 'AbortError';
        throw error;
    }

    const controller = new AbortController();
    let timer;
    let heartbeatTimer;
    const providerStates = new Map(providers.map(provider => [provider.name, { state: 'waiting', ticks: 0, lastTickAt: null }]));
    const publishTick = () => {
        if (typeof options.onTick !== 'function') return;
        const snapshot = Object.fromEntries([...providerStates].map(([name, state]) => [name, { ...state }]));
        try { options.onTick(snapshot); } catch {}
    };
    let onParentAbort;
    const abortError = reason => reason instanceof Error ? reason : Object.assign(new Error('La carrera fue cancelada.'), { name: 'AbortError' });
    const cancellation = new Promise((_, reject) => {
        if (parentSignal) {
            onParentAbort = () => {
                const error = abortError(parentSignal.reason);
                reject(error);
                controller.abort(error);
            };
            parentSignal.addEventListener('abort', onParentAbort, { once: true });
        }
        if (timeoutMs) {
            timer = setTimeout(() => {
                const error = Object.assign(new Error('La carrera de proveedores superó el límite de ' + timeoutMs + ' ms.'), { code: 'PROVIDER_RACE_TIMEOUT' });
                reject(error);
                controller.abort(error);
            }, timeoutMs);
        }
    });

    heartbeatTimer = setInterval(() => {
        const now = Date.now();
        for (const state of providerStates.values()) {
            if (state.state === 'processing') {
                state.ticks++;
                state.lastTickAt = now;
            }
        }
        publishTick();
    }, 3000);
    const attempts = providers.map(({ name, run }) => Promise.resolve()
        .then(() => {
            if (controller.signal.aborted) throw abortError(controller.signal.reason);
            const state = providerStates.get(name);
            state.state = 'processing';
            state.startedAt = Date.now();
            state.lastTickAt = state.startedAt;
            publishTick();
            return run(controller.signal);
        })
        .then(value => {
            if (value === null || value === undefined || value === false) {
                throw new Error('El proveedor ' + name + ' no devolvió un resultado válido.');
            }
            const state = providerStates.get(name);
            state.state = 'success';
            state.finishedAt = Date.now();
            publishTick();
            return { provider: name, value };
        })
        .catch(error => {
            const state = providerStates.get(name);
            state.state = controller.signal.aborted ? 'cancelled' : 'failed';
            state.finishedAt = Date.now();
            state.error = String(error?.message || error).slice(0, 180);
            publishTick();
            throw error;
        }));

    try {
        return await Promise.race([Promise.any(attempts), cancellation]);
    } finally {
        clearTimeout(timer);
        clearInterval(heartbeatTimer);
        controller.abort(new Error('La carrera de proveedores ha finalizado.'));
        if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
    }
}

module.exports = { raceProviders };
