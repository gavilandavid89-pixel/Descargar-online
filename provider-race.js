'use strict';

async function raceProviders(providers, parentSignal) {
    if (!Array.isArray(providers) || providers.length < 2) {
        throw new TypeError('Se requieren al menos dos proveedores para iniciar una carrera.');
    }
    const controller = new AbortController();
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) abortFromParent();
    else parentSignal?.addEventListener('abort', abortFromParent, { once: true });

    const attempts = providers.map(({ name, run }) => Promise.resolve()
        .then(() => {
            if (controller.signal.aborted) throw new Error('La carrera de proveedores fue cancelada.');
            return run(controller.signal);
        })
        .then(value => {
            if (value === null || value === undefined || value === false) {
                throw new Error('El proveedor no devolvió un resultado válido.');
            }
            return { provider: name, value };
        }));

    try {
        return await Promise.any(attempts);
    } finally {
        controller.abort(new Error('La carrera de proveedores ha finalizado.'));
        parentSignal?.removeEventListener('abort', abortFromParent);
    }
}

module.exports = { raceProviders };
