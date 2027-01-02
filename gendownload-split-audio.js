'use strict';

const path = require('node:path');

// Use only audio resources returned by the same initial GenDownload extraction.
// This helper deliberately has no extraction/refresh/fallback capability.
async function downloadRequiredSeparateAudio({
    selected, providerAudioFormats, providerDir, id, platform, signal,
    isAllowedUrl, downloadAudio
}) {
    if (selected?.hasAudio !== false || selected?.canCombineAudio !== true) return null;
    if (typeof isAllowedUrl !== 'function' || typeof downloadAudio !== 'function') {
        throw new TypeError('Separate-audio validation and transfer functions are required.');
    }
    const candidates = (Array.isArray(providerAudioFormats) ? providerAudioFormats : [])
        .filter(item => item?.url && isAllowedUrl(item.url))
        .sort((a, b) => Number(b.bitrateKbps || 0) - Number(a.bitrateKbps || 0));
    const initialAudioFormat = candidates[0];
    if (!initialAudioFormat) {
        throw new Error('El proveedor indicó que había audio separado, pero no entregó una pista de audio verificable.');
    }
    const audioExt = String(initialAudioFormat.ext || 'm4a').toLowerCase()
        .match(/^[a-z0-9]{1,8}$/)?.[0] || 'm4a';
    const splitAudioPath = path.join(providerDir, id + '-audio.' + audioExt);
    await downloadAudio(initialAudioFormat.url, splitAudioPath, signal, {
        platform, formatId: initialAudioFormat.formatId
    });
    return splitAudioPath;
}

module.exports = { downloadRequiredSeparateAudio };
