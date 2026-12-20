'use strict';

const { canUseFallback } = require('./platform-provider-policy');

// A provider error is scoped to that provider. Try the configured independent
// fallback before classifying the media as unavailable. The fallback owns its
// own timeout and cancellation handling; this helper never shares provider state.
async function tryIndependentProviderFallback({ platform, primaryError, signal, fallback }) {
    if (signal?.aborted) throw primaryError || signal.reason || new Error('La extracción fue cancelada.');
    if (typeof fallback !== 'function' || !canUseFallback(platform, 'gendownload')) return null;
    const reason = String(primaryError?.message || primaryError || 'primary provider failed');
    return fallback(reason);
}

module.exports = { tryIndependentProviderFallback };
