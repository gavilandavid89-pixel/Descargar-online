'use strict';

// Platform-specific quality ordering only. Provider choice is never inferred
// from platform policy: it is always the user's numbered option.
const PLATFORM_PROVIDER_POLICIES = Object.freeze({
    tiktok: Object.freeze({ formatTieBreak: 'provider-order' }),
    youtube: Object.freeze({ formatTieBreak: 'provider-order' }),
    instagram: Object.freeze({ formatTieBreak: 'video-bitrate' }),
    facebook: Object.freeze({ formatTieBreak: 'provider-order' }),
    x: Object.freeze({ formatTieBreak: 'provider-order' }),
    douyin: Object.freeze({ formatTieBreak: 'bitrate' }),
    reddit: Object.freeze({ formatTieBreak: 'bitrate' }),
    xhamster: Object.freeze({ formatTieBreak: 'provider-order' }),
    pornhub: Object.freeze({ formatTieBreak: 'provider-order' }),
    xvideos: Object.freeze({ formatTieBreak: 'provider-order' }),
    redgifs: Object.freeze({ formatTieBreak: 'provider-order' }),
    adult_extra: Object.freeze({ formatTieBreak: 'provider-order' }),
    generic: Object.freeze({ formatTieBreak: 'bitrate' })
});
const DEFAULT_POLICY = Object.freeze({ formatTieBreak: 'bitrate' });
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
