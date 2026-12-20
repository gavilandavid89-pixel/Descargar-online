'use strict';

const net = require('node:net');

function getProgressiveDirectDecision(format) {
    const reject = reason => ({ url: null, reason });
    if (!format || typeof format !== 'object') return reject('missing_format');
    const videoCodec = String(format.vcodec || '').toLowerCase();
    const audioCodec = String(format.acodec || '').toLowerCase();
    if (!videoCodec || videoCodec === 'none') return reject('missing_video_codec');
    if (!audioCodec || audioCodec === 'none') return reject('missing_embedded_audio');
    if (format.has_drm === true || format.has_drm === 'maybe') return reject('drm');
    if (Array.isArray(format.fragments) && format.fragments.length) return reject('fragmented');
    if (format.fragment_base_url || format.manifest_url || format.hls_aes || format.hls_media_playlist_data) return reject('manifest');
    const protocol = String(format.protocol || '').toLowerCase();
    if (protocol && !['https', 'http'].includes(protocol)) return reject('unsupported_protocol');
    const headers = format.http_headers;
    if (headers && typeof headers === 'object' && Object.keys(headers).length) {
        return reject('requires_headers:' + Object.keys(headers).map(key => key.toLowerCase()).sort().join(','));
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

function getSafeProgressiveDirectUrl(format) {
    return getProgressiveDirectDecision(format).url;
}

module.exports = { getSafeProgressiveDirectUrl, getProgressiveDirectDecision };
