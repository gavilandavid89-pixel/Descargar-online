'use strict';

function getSafeProgressiveDirectUrl(format) {
    if (!format || typeof format !== 'object') return null;
    const videoCodec = String(format.vcodec || '').toLowerCase();
    const audioCodec = String(format.acodec || '').toLowerCase();
    if (!videoCodec || !audioCodec || videoCodec === 'none' || audioCodec === 'none') return null;
    if (format.has_drm === true || format.has_drm === 'maybe') return null;
    if (Array.isArray(format.fragments) && format.fragments.length) return null;
    if (format.fragment_base_url || format.manifest_url || format.hls_aes || format.hls_media_playlist_data) return null;
    const protocol = String(format.protocol || '').toLowerCase();
    if (protocol && !['https', 'http'].includes(protocol)) return null;
    const headers = format.http_headers;
    if (headers && typeof headers === 'object' && Object.keys(headers).length) return null;

    try {
        const parsed = new URL(String(format.url || ''));
        if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return null;
        if (parsed.hostname === 'localhost' || parsed.hostname.endsWith('.localhost') ||
            parsed.hostname.endsWith('.local') || parsed.hostname.endsWith('.internal')) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

module.exports = { getSafeProgressiveDirectUrl };
