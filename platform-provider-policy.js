'use strict';

// Cada plataforma declara su extractor principal y los respaldos que realmente
// puede utilizar. Los proveedores externos nunca se habilitan globalmente.
const PLATFORM_PROVIDER_POLICIES = Object.freeze({
    tiktok: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['tiktok-web'])
    }),
    youtube: Object.freeze({
        metadataProvider: 'youtube-data-api',
        primary: 'gendownload',
        fallbacks: Object.freeze(['yt-dlp'])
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
        fallbacks: Object.freeze([])
    }),
    // Estas plataformas usan exclusivamente yt-dlp: no se delegan sus enlaces
    // ni sus metadatos a proveedores externos genéricos.
    xhamster: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) }),
    pornhub: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) }),
    xvideos: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) }),
    redgifs: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) }),
    adult_extra: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) }),
    generic: Object.freeze({ metadataProvider: 'yt-dlp', primary: 'yt-dlp', fallbacks: Object.freeze([]) })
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
