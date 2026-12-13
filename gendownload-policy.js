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
        if (hostname === 'gendownload.com' || hostname.endsWith('.gendownload.com')) {
            if (!['gendownload.com', 'dl.gendownload.com'].includes(hostname)) return false;
            return parsed.pathname === '/api/stream' &&
                Boolean(parsed.searchParams.get('t')) &&
                /^\d+$/.test(parsed.searchParams.get('i') || '');
        }
        return true;
    } catch {
        return false;
    }
}


function describeProviderPayloadShape(value, path = 'root', output = [], limit = 1200) {
    if (output.length >= limit) return output;
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (Array.isArray(value)) {
        output.push({ path, type, length: value.length });
        for (let index = 0; index < value.length && output.length < limit; index++) {
            describeProviderPayloadShape(value[index], path + '[' + index + ']', output, limit);
        }
    } else if (value && typeof value === 'object') {
        const keys = Object.keys(value);
        output.push({ path, type: 'object', keys });
        for (const key of keys) {
            if (output.length >= limit) break;
            describeProviderPayloadShape(value[key], path + '.' + key, output, limit);
        }
    } else {
        output.push({ path, type });
    }
    return output;
}

module.exports = {
    isAllowedGenDownloadMediaHost,
    isAllowedGenDownloadStreamUrl,
    describeProviderPayloadShape
};
