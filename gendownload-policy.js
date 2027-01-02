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

function inspectGenDownloadStreamUrl(value) {
    const raw = String(value || '');
    if (!raw.trim()) return { allowed: false, host: null, protocol: null, reason: 'missing_url' };
    let parsed;
    try { parsed = new URL(raw); }
    catch { return { allowed: false, host: null, protocol: null, reason: 'malformed_url' }; }
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const protocol = parsed.protocol;
    if (protocol !== 'https:') return { allowed: false, host: hostname || null, protocol, reason: 'https_required' };
    if (parsed.port && parsed.port !== '443') return { allowed: false, host: hostname || null, protocol, reason: 'port_not_allowed' };
    if (parsed.username || parsed.password) return { allowed: false, host: hostname || null, protocol, reason: 'credentials_not_allowed' };
    if (!isAllowedGenDownloadMediaHost(hostname)) return { allowed: false, host: hostname || null, protocol, reason: 'host_not_allowlisted' };
    if (hostname === 'gendownload.com' || hostname.endsWith('.gendownload.com')) {
        if (!['gendownload.com', 'dl.gendownload.com'].includes(hostname) ||
            parsed.pathname !== '/api/stream' || !parsed.searchParams.get('t') ||
            !/^\d+$/.test(parsed.searchParams.get('i') || '')) {
            return { allowed: false, host: hostname, protocol, reason: 'invalid_gendownload_stream_endpoint' };
        }
    }
    return { allowed: true, host: hostname, protocol, reason: null };
}

function isAllowedGenDownloadStreamUrl(value) {
    return inspectGenDownloadStreamUrl(value).allowed;
}

function getGenDownloadFormatType(format) {
    if (!format || typeof format !== 'object') return '';
    const declaredTypes = [format.type, format.kind, format.mediaType, format.media_type,
        format.mime, format.mimeType, format.mime_type, format.contentType, format.content_type]
        .map(candidate => String(candidate || '').trim().toLowerCase()).filter(Boolean);
    for (const value of declaredTypes) {
        if (value === 'video' || value.startsWith('video/')) return 'video';
        if (value === 'audio' || value.startsWith('audio/')) return 'audio';
    }
    if (declaredTypes.some(value => /^(image|photo|picture|document|text|subtitle|playlist|archive)(\/|$)/.test(value))) return '';
    const videoCodec = String(format.vcodec || format.videoCodec || format.video_codec || '').trim().toLowerCase();
    const audioCodec = String(format.acodec || format.audioCodec || format.audio_codec || '').trim().toLowerCase();
    const label = [format.label, format.quality, format.resolution, format.format_note, format.formatNote, format.format]
        .filter(value => value !== undefined && value !== null).join(' ').trim();
    const hasVideoDimensions = ['width', 'videoWidth', 'resolutionWidth', 'video_width', 'resolution_width', 'height', 'videoHeight', 'resolutionHeight', 'video_height', 'resolution_height']
        .some(key => Number(format[key]) > 0);
    const hasVideoLabel = /\b(?:\d{3,4}\s*p|\d{3,4}\s*[x×]\s*\d{3,4}|4k|2k)\b/i.test(label) || /\bvideo\b/i.test(label);
    if ((videoCodec && videoCodec !== 'none' && videoCodec !== 'unknown') || hasVideoDimensions || hasVideoLabel) return 'video';
    if ((audioCodec && audioCodec !== 'none' && audioCodec !== 'unknown') || /\baudio\b/i.test(label)) return 'audio';
    const ext = String(format.ext || format.extension || '').trim().toLowerCase().replace(/^\./, '');
    if (['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ts', 'mts', 'm2ts', 'avi', 'flv', '3gp', 'mpeg', 'mpg', 'ogv'].includes(ext)) return 'video';
    if (['m4a', 'mp3', 'aac', 'opus', 'ogg', 'oga', 'flac', 'wav', 'wma'].includes(ext)) return 'audio';
    return '';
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
    inspectGenDownloadStreamUrl,
    getGenDownloadFormatType,
    describeProviderPayloadShape
};
