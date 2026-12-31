'use strict';

const { getGenDownloadFormatType, inspectGenDownloadStreamUrl } = require('./gendownload-policy');

function positiveNumber(format, keys, maximum = Number.MAX_SAFE_INTEGER, integerOnly = false) {
    for (const key of keys) {
        const value = Number(format?.[key]);
        if (Number.isFinite(value) && value > 0 && value <= maximum && (!integerOnly || Number.isInteger(value))) return value;
    }
    return 0;
}

function getGenDownloadFormatHeight(format) {
    const explicit = positiveNumber(format, ['height', 'videoHeight', 'resolutionHeight', 'video_height', 'resolution_height'], 4320, true);
    if (explicit) return explicit;
    const label = [format?.label, format?.quality, format?.resolution, format?.format_note, format?.formatNote]
        .filter(value => value != null).join(' ');
    const qualityMatch = label.match(/(?:^|\D)(\d{3,4})\s*p(?:\b|$)/i);
    if (qualityMatch) {
        const height = Number(qualityMatch[1]);
        if (height > 0 && height <= 4320) return height;
    }
    const dimensionsMatch = label.match(/(?:^|\D)(\d{3,4})\s*[x×]\s*(\d{3,4})(?:\D|$)/i);
    if (dimensionsMatch) {
        const height = Number(dimensionsMatch[2]);
        if (height > 0 && height <= 4320) return height;
    }
    if (/\b4k\b/i.test(label)) return 2160;
    if (/\b2k\b/i.test(label)) return 1440;
    return 0;
}

function hasKnownCodec(value) {
    const codec = String(value || '').trim().toLowerCase();
    return Boolean(codec) && !['unknown', 'none', 'null', 'n/a', 'not available'].includes(codec);
}

function auditGenDownloadFormats(formats) {
    const input = Array.isArray(formats) ? formats : [];
    const audit = {
        totalFormats: input.length,
        usableFormatCount: 0,
        usableVideoFormatCount: 0,
        usableAudioFormatCount: 0,
        unknownTypeCount: 0,
        missingUrlCount: 0,
        rejectedUrlCount: 0,
        missingLabelCount: 0,
        missingExtensionCount: 0,
        missingVideoDimensionsCount: 0,
        missingExactAndApproxSizeCount: 0,
        missingBitrateCount: 0,
        missingVideoCodecCount: 0,
        missingAudioCodecCount: 0,
        urlRejections: {}
    };
    input.forEach(format => {
        const kind = getGenDownloadFormatType(format);
        const url = inspectGenDownloadStreamUrl(format?.url);
        const label = [format?.label, format?.quality, format?.resolution, format?.format_note, format?.formatNote]
            .find(value => value != null && String(value).trim());
        const ext = String(format?.ext || format?.extension || '').trim();
        if (!label) audit.missingLabelCount++;
        if (!ext) audit.missingExtensionCount++;
        if (kind === 'video') {
            if (!positiveNumber(format, ['width', 'videoWidth', 'resolutionWidth', 'video_width', 'resolution_width'], 7680, true) ||
                !positiveNumber(format, ['height', 'videoHeight', 'resolutionHeight', 'video_height', 'resolution_height'], 4320, true)) {
                audit.missingVideoDimensionsCount++;
            }
            if (!positiveNumber(format, ['bitrateKbps', 'bitrate_kbps', 'tbr', 'vbr', 'bitrate_bps', 'bitrateBps', 'video_bitrate_bps', 'bitrate', 'bit_rate', 'videoBitrate', 'video_bitrate', 'bandwidth'])) {
                audit.missingBitrateCount++;
            }
            if (!hasKnownCodec(format?.vcodec || format?.videoCodec || format?.video_codec)) audit.missingVideoCodecCount++;
        }
        if (kind === 'audio' && !hasKnownCodec(format?.acodec || format?.audioCodec || format?.audio_codec)) audit.missingAudioCodecCount++;
        if (!positiveNumber(format, ['filesize', 'fileSize', 'file_size', 'filesizeBytes', 'filesize_bytes', 'file_size_bytes', 'size_bytes', 'sizeBytes', 'contentLength', 'content_length']) &&
            !positiveNumber(format, ['filesize_approx', 'filesizeApprox', 'approxFilesize', 'approx_size_bytes', 'approxSizeBytes', 'size_approx'])) {
            audit.missingExactAndApproxSizeCount++;
        }
        if (!format?.url) audit.missingUrlCount++;
        if (!url.allowed) {
            audit.rejectedUrlCount++;
            const reason = url.reason || 'unknown';
            const key = url.host ? url.host + ':' + reason : reason;
            audit.urlRejections[key] = (audit.urlRejections[key] || 0) + 1;
        }
        if (!kind) audit.unknownTypeCount++;
        if (kind && url.allowed) {
            audit.usableFormatCount++;
            if (kind === 'video') audit.usableVideoFormatCount++;
            if (kind === 'audio') audit.usableAudioFormatCount++;
        }
    });
    return audit;
}

module.exports = { auditGenDownloadFormats, getGenDownloadFormatHeight };
