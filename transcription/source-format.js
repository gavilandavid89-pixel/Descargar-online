'use strict';

const PROVIDER_OWNED_FORMAT_PREFIX = /^(?:gendownload-|cobalt-direct|tiktok-direct-)/i;

function getTranscriptionFormatSelector(formatId) {
    const id = String(formatId || '').trim();
    if (!id) throw new Error('La selección de audio no es válida.');
    // Provider-generated IDs are opaque to yt-dlp. Resolve the audio independently
    // from the source URL instead of consuming the provider's signed media URL.
    return PROVIDER_OWNED_FORMAT_PREFIX.test(id) ? 'bestaudio/best' : id;
}

module.exports = { getTranscriptionFormatSelector };
