'use strict';

const net = require('node:net');

// These headers are controlled by the browser for navigations. Their exact
// values cannot be copied from yt-dlp, but the browser supplies its own
// standards-compliant equivalents. Authentication, cookies, Referer, Origin,
// and extractor-specific headers remain ineligible for direct delivery.
function isBrowserManagedHeader(name) {
    const key = String(name || '').toLowerCase();
    return key === 'accept' || key === 'accept-language' || key === 'user-agent' ||
        key.startsWith('sec-fetch-') || key.startsWith('sec-ch-');
}

function getProgressiveDirectDecision(format) {
    const reject = reason => ({ url: null, reason });
    if (!format || typeof format !== 'object') return reject('missing_format');
    const videoCodec = String(format.vcodec || '').toLowerCase();
    const audioCodec = String(format.acodec || '').toLowerCase();
    if (!videoCodec || videoCodec === 'none') return reject('missing_video_codec');
    if (!audioCodec || audioCodec === 'none') return reject('missing_embedded_audio');
    if (format.ext && !/^(mp4|m4v|webm|mov)$/i.test(String(format.ext))) return reject('unsupported_container');
    if (format.has_drm === true || format.has_drm === 'maybe') return reject('drm');
    if (Array.isArray(format.fragments) && format.fragments.length) return reject('fragmented');
    if (format.fragment_base_url || format.manifest_url || format.hls_aes || format.hls_media_playlist_data) return reject('manifest');
    const protocol = String(format.protocol || '').toLowerCase();
    if (protocol && !['https', 'http'].includes(protocol)) return reject('unsupported_protocol');
    const headers = format.http_headers;
    if (headers && typeof headers === 'object') {
        const required = Object.keys(headers).filter(key => !isBrowserManagedHeader(key)).map(key => key.toLowerCase()).sort();
        if (required.length) return reject('requires_headers:' + required.join(','));
    }

    try {
        const parsed = new URL(String(format.url || ''));
        if (parsed.protocol !== 'https:' || !parsed.hostname) return reject('https_required');
        if (parsed.username || parsed.password) return reject('url_credentials');
        const hostname = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']') ? parsed.hostname.slice(1, -1) : parsed.hostname;
        if (net.isIP(hostname)) return reject('ip_literal_not_allowed');
        if (parsed.hostname === 'localhost' || parsed.hostname.endsWith('.localhost') ||
            parsed.hostname.endsWith('.local') || parsed.hostname.endsWith('.internal')) return reject('local_host');
        return { url: parsed.toString(), reason: 'eligible_progressive_https' };
    } catch {
        return reject('invalid_url');
    }
}

function getBestProgressiveDirectFormat(formats, selected) {
    if (!Array.isArray(formats) || !selected || !Number.isFinite(Number(selected.height)) || Number(selected.height) <= 0) {
        return { url: null, reason: 'matching_quality_formats_missing', candidateReasons: [] };
    }
    const selectedId = String(selected.formatId || selected.format_id || '');
    if (!selectedId) {
        return { url: null, reason: 'selected_format_id_missing', candidateReasons: [] };
    }
    // The analyzed winner is immutable. Never replace it with a different
    // same-resolution format merely because that other URL is easier to redirect.
    const exact = formats.find(format =>
        String(format?.format_id || format?.formatId || '') === selectedId &&
        Number(format?.height || 0) === Number(selected.height)
    );
    if (!exact) return { url: null, reason: 'selected_format_not_found', candidateReasons: [] };
    const decision = getProgressiveDirectDecision(exact);
    const candidateReasons = decision.url ? [] : [{ formatId: selectedId, reason: decision.reason }];
    return {
        ...decision,
        formatId: selectedId,
        selectedFormatId: selectedId,
        usedAlternateFormat: false,
        candidateReasons
    };
}
function getSafeProgressiveDirectUrl(format) {
    return getProgressiveDirectDecision(format).url;
}

module.exports = {
    getSafeProgressiveDirectUrl,
    getProgressiveDirectDecision,
    getBestProgressiveDirectFormat,
    isBrowserManagedHeader
};
