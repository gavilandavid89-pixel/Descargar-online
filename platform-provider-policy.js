'use strict';

// Cada plataforma declara su extractor principal y los respaldos que realmente
// puede utilizar. Los proveedores externos nunca se habilitan globalmente.
const PLATFORM_PROVIDER_POLICIES = Object.freeze({
    tiktok: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload']),
        formatTieBreak: 'provider-order'
    }),
    youtube: Object.freeze({
        metadataProvider: 'gendownload',
        primary: 'gendownload',
        fallbacks: Object.freeze([]),
        formatTieBreak: 'provider-order'
    }),
    instagram: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload']),
        // Dentro de la misma resolución, Instagram conserva la variante con
        // mayor bitrate de vídeo; el orden del extractor queda como desempate.
        formatTieBreak: 'video-bitrate'
    }),
    facebook: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload']),
        // Facebook tiene streams GenDownload verificables en la auditoría;
        // probar ese respaldo si yt-dlp solo ofrece pistas separadas.
        fallbackOnNoMuxedFormats: true,
        formatTieBreak: 'provider-order'
    }),
    x: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload']),
        fallbackOnEmptyResult: false,
        formatTieBreak: 'provider-order'
    }),
    douyin: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload']),
        formatTieBreak: 'bitrate'
    }),
    reddit: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload']),
        fallbackOnEmptyResult: false,
        formatTieBreak: 'bitrate'
    }),
    // yt-dlp conserva la prioridad; GenDownload solo se consulta en secuencia
    // cuando la extracción primaria falla o no produce formatos utilizables.
    xhamster: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    pornhub: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    xvideos: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    redgifs: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    adult_extra: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    generic: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']), formatTieBreak: 'bitrate' })
});

const DEFAULT_POLICY = Object.freeze({
    metadataProvider: 'yt-dlp',
    primary: 'yt-dlp',
    fallbacks: Object.freeze([]),
    formatTieBreak: 'bitrate',
    fallbackOnNoMuxedFormats: false
});

function getPlatformProviderPolicy(platform) {
    const key = String(platform || '').trim().toLowerCase();
    return PLATFORM_PROVIDER_POLICIES[key] || DEFAULT_POLICY;
}

function canUseFallback(platform, provider) {
    return getPlatformProviderPolicy(platform).fallbacks.includes(String(provider || '').toLowerCase());
}

function shouldFallbackWhenNoMuxedFormats(platform) {
    const policy = getPlatformProviderPolicy(platform);
    return policy.fallbackOnNoMuxedFormats !== false &&
        canUseFallback(platform, 'gendownload');
}

function shouldFallbackOnEmptyResult(platform) {
    return getPlatformProviderPolicy(platform).fallbackOnEmptyResult !== false &&
        canUseFallback(platform, 'gendownload');
}

module.exports = {
    PLATFORM_PROVIDER_POLICIES,
    getPlatformProviderPolicy,
    canUseFallback,
    shouldFallbackWhenNoMuxedFormats,
    shouldFallbackOnEmptyResult
};
