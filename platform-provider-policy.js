'use strict';

// Cada plataforma declara su extractor principal y los respaldos que realmente
// puede utilizar. Los proveedores externos nunca se habilitan globalmente.
const PLATFORM_PROVIDER_POLICIES = Object.freeze({
    tiktok: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload'])
    }),
    youtube: Object.freeze({
        metadataProvider: 'gendownload',
        primary: 'gendownload',
        fallbacks: Object.freeze([])
    }),
    instagram: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload'])
    }),
    facebook: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload'])
    }),
    x: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload'])
    }),
    douyin: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload'])
    }),
    reddit: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload'])
    }),
    // yt-dlp conserva la prioridad; GenDownload solo se consulta en secuencia
    // cuando la extracción primaria falla o no produce formatos utilizables.
    xhamster: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    pornhub: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    xvideos: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    redgifs: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    // GenDownload marca Tube8 como CURRENTLY BROKEN en su lista pública (19-12-2026).
    // Se conserva yt-dlp como proveedor principal y se evita el fallback que solo añade latencia.
    tube8: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) }),
    adult_extra: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) }),
    generic: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze(['gendownload']) })
});

const DEFAULT_POLICY = Object.freeze({
    metadataProvider: 'yt-dlp',
    primary: 'yt-dlp',
    fallbacks: Object.freeze([])
});

function getPlatformProviderPolicy(platform) {
    const key = String(platform || '').trim().toLowerCase();
    return PLATFORM_PROVIDER_POLICIES[key] || DEFAULT_POLICY;
}

function canUseFallback(platform, provider) {
    return getPlatformProviderPolicy(platform).fallbacks.includes(String(provider || '').toLowerCase());
}

module.exports = {
    PLATFORM_PROVIDER_POLICIES,
    getPlatformProviderPolicy,
    canUseFallback
};
