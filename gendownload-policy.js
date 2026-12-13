'use strict';

const MEDIA_HOST_SUFFIXES = Object.freeze([
    'gendownload.com',
    'fbcdn.net',
    'cdninstagram.com',
    'tiktokcdn.com',
    'tiktokcdn-us.com',
    'byteoversea.com',
    'ibytedtos.com',
    'bytefcdn-oversea.com',
    'tiktokv.com',
    'googlevideo.com'
]);

function isAllowedGenDownloadMediaHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return MEDIA_HOST_SUFFIXES.some(domain => host === domain || host.endsWith('.' + domain));
}

function isAllowedGenDownloadStreamUrl(value) {
    try {
        const parsed = new URL(value);
        const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
            !isAllowedGenDownloadMediaHost(hostname)) return false;

        // Signed GenDownload links have a strict endpoint/token contract.
        // Known social media CDNs may be returned directly by the extraction API.
        if (hostname === 'gendownload.com' || hostname === 'dl.gendownload.com') {
            return parsed.pathname === '/api/stream' &&
                Boolean(parsed.searchParams.get('t')) &&
                /^\d+$/.test(parsed.searchParams.get('i') || '');
        }
        return true;
    } catch {
        return false;
    }
}

module.exports = { isAllowedGenDownloadMediaHost, isAllowedGenDownloadStreamUrl };
