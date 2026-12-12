'use strict';

async function raceProviders(providers, parentSignal, options = {}) {
    if (!Array.isArray(providers) || providers.length < 2 ||
        providers.some(provider => !provider || typeof provider.run !== 'function' ||
            typeof provider.name !== 'string' || !provider.name.trim())) {
        throw new TypeError('Se requieren al menos dos proveedores válidos para iniciar una carrera.');
    }
    const timeoutMs = Number(options.timeoutMs || 0);
    if (timeoutMs && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000)) {
        throw new RangeError('El límite de la carrera debe estar entre 1000 y 30000 ms.');
    }
    if (parentSignal?.aborted) {
        const error = parentSignal.reason instanceof Error ? parentSignal.reason : new Error('La solicitud fue cancelada.');
        error.name = error.name || 'AbortError';
        throw error;
    }

    const controller = new AbortController();
    let timer;
    let onParentAbort;
    const abortError = reason => reason instanceof Error ? reason : Object.assign(new Error('La carrera fue cancelada.'), { name: 'AbortError' });
    const cancellation = new Promise((_, reject) => {
        if (parentSignal) {
            onParentAbort = () => {
                const error = abortError(parentSignal.reason);
                controller.abort(error);
                reject(error);
            };
            parentSignal.addEventListener('abort', onParentAbort, { once: true });
        }
        if (timeoutMs) {
            timer = setTimeout(() => {
                const error = Object.assign(new Error('La carrera de proveedores superó el límite de ' + timeoutMs + ' ms.'), { code: 'PROVIDER_RACE_TIMEOUT' });
                controller.abort(error);
                reject(error);
            }, timeoutMs);
            timer.unref?.();
        }
    });

    const attempts = providers.map(({ name, run }) => Promise.resolve()
        .then(() => {
            if (controller.signal.aborted) throw abortError(controller.signal.reason);
            return run(controller.signal);
        })
        .then(value => {
            if (value === null || value === undefined || value === false) {
                throw new Error('El proveedor ' + name + ' no devolvió un resultado válido.');
            }
            return { provider: name, value };
        }));

    try {
        return await Promise.race([Promise.any(attempts), cancellation]);
    } finally {
        clearTimeout(timer);
        controller.abort(new Error('La carrera de proveedores ha finalizado.'));
        if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
    }
}

module.exports = { raceProviders };
