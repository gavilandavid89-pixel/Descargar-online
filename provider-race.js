'use strict';

async function raceProviders(providers, parentSignal, options = {}) {
    if (!Array.isArray(providers) || providers.length < 2 ||
        providers.some(provider => !provider || typeof provider.run !== 'function' ||
            typeof provider.name !== 'string' || !provider.name.trim())) {
        throw new TypeError('Se requieren al menos dos proveedores válidos para iniciar una carrera.');
    }
    const names = providers.map(provider => provider.name);
    if (new Set(names).size !== names.length) {
        throw new TypeError('Cada proveedor debe tener un nombre único dentro de la carrera.');
    }
    const timeoutMs = Number(options.timeoutMs || 0);
    const retainedProviderNames = new Set(
        Array.isArray(options.retainProviders) ? options.retainProviders.filter(name => names.includes(name)) : []
    );
    const retainTimeoutMs = Number(options.retainTimeoutMs || 20000);
    const retainOnWinner = String(options.retainOnWinner || '');
    if (retainedProviderNames.size && (!Number.isSafeInteger(retainTimeoutMs) || retainTimeoutMs < 1000 || retainTimeoutMs > 120000)) {
        throw new RangeError('El límite para recopilar metadatos debe estar entre 1000 y 120000 ms.');
    }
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
    let winnerSelected = false;
    const providerStates = new Map(providers.map(provider => [provider.name, { state: 'waiting' }]));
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

    const attemptsByName = new Map();
    const attempts = providers.map(({ name, run }) => Promise.resolve()
        .then(() => {
            if (controller.signal.aborted) throw abortError(controller.signal.reason);
            const state = providerStates.get(name);
            state.state = 'processing';
            state.startedAt = Date.now();
            publishTick();
            return run(controller.signal);
        })
        .then(value => {
            if (value === null || value === undefined || value === false) {
                const error = new Error('El proveedor no devolvió un resultado válido.');
                error.code = 'INVALID_PROVIDER_RESULT';
                throw error;
            }
            const retainedAfterWinner = winnerSelected && retainedProviderNames.has(name);
            if (controller.signal.aborted || (winnerSelected && !retainedAfterWinner)) {
                const error = abortError(controller.signal.reason);
                error.name = 'AbortError';
                throw error;
            }
            if (!winnerSelected) winnerSelected = true;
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
            const code = String(error?.code || '');
            state.errorCode = /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'PROVIDER_FAILED';
            publishTick();
            throw error;
        }));
    providers.forEach((provider, index) => attemptsByName.set(provider.name, attempts[index]));

    try {
        const winner = await Promise.race([Promise.any(attempts), cancellation]);
        if (retainedProviderNames.size && winner.provider === retainOnWinner) {
            const retainedAttempts = [...retainedProviderNames]
                .filter(name => name !== winner.provider)
                .map(name => attemptsByName.get(name))
                .filter(Boolean);
            if (retainedAttempts.length) {
                let retainTimer;
                const retainDeadline = new Promise(resolve => {
                    retainTimer = setTimeout(() => {
                        controller.abort(new Error('Finalizó el tiempo adicional para recopilar metadatos.'));
                        resolve();
                    }, retainTimeoutMs);
                    retainTimer.unref?.();
                });
                await Promise.race([Promise.allSettled(retainedAttempts), retainDeadline, cancellation]);
                clearTimeout(retainTimer);
                if (parentSignal?.aborted) throw abortError(parentSignal.reason);
                winner.retainedResults = (await Promise.allSettled(retainedAttempts))
                    .filter(result => result.status === 'fulfilled')
                    .map(result => result.value);
            } else winner.retainedResults = [];
        }
        return winner;
    } finally {
        clearTimeout(timer);
        controller.abort(new Error('La carrera de proveedores ha finalizado.'));
        if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
    }
}

module.exports = { raceProviders };
