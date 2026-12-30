'use strict';

const PLATFORM_PROVIDER_POLICIES = Object.freeze({
    tiktok: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'provider-order' }),
    youtube: Object.freeze({ primary: 'gendownload', formatTieBreak: 'provider-order' }),
    instagram: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'video-bitrate' }),
    facebook: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'provider-order' }),
    x: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'provider-order' }),
    douyin: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'bitrate' }),
    reddit: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'bitrate' }),
    xhamster: Object.freeze({ primary: 'yt-dlp' }),
    pornhub: Object.freeze({ primary: 'yt-dlp' }),
    xvideos: Object.freeze({ primary: 'yt-dlp' }),
    redgifs: Object.freeze({ primary: 'yt-dlp' }),
    adult_extra: Object.freeze({ primary: 'yt-dlp' }),
    generic: Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'bitrate' })
});
const DEFAULT_POLICY = Object.freeze({ primary: 'yt-dlp', formatTieBreak: 'bitrate' });

function getPlatformProviderPolicy(platform) {
    const key = String(platform || '').trim().toLowerCase();
    return PLATFORM_PROVIDER_POLICIES[key] || DEFAULT_POLICY;
}
function getProviderForOption(platform, optionValue) {
    void platform;
    const option = Number(optionValue);
    return option === 1 ? 'yt-dlp' : option === 2 ? 'gendownload' : null;
}
module.exports = { PLATFORM_PROVIDER_POLICIES, getPlatformProviderPolicy, getProviderForOption };
