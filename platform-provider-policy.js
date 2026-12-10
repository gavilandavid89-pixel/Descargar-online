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
        fallbacks: Object.freeze(['yt-dlp', 'cobalt'])
    }),
    instagram: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload', 'cobalt'])
    }),
    facebook: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload', 'cobalt'])
    }),
    x: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload', 'cobalt'])
    }),
    douyin: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze(['gendownload', 'cobalt'])
    }),
    reddit: Object.freeze({
        metadataProvider: 'yt-dlp',
        primary: 'yt-dlp',
        fallbacks: Object.freeze([])
    })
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
