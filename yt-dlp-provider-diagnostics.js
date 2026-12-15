'use strict';

const SENSITIVE_FIELD = /(?:^|_)(?:url|uri|cookie|cookies|headers?|authorization|token|signature|secret|password|filepath|filename)(?:$|_)/i;

function isSensitiveDiagnosticField(key) {
    const normalized = String(key).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    // UrlKey is an opaque quality/codec/bitrate descriptor, not a media URL.
    if (normalized === 'url_key') return false;
    return SENSITIVE_FIELD.test(normalized);
}

function sanitizeYtDlpDiagnosticValue(value, key = '', depth = 0) {
    if (isSensitiveDiagnosticField(key)) return '[REDACTED]';
    if (depth > 5) return '[MAX_DEPTH]';
    if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'string') {
        if (/^https?:\/\//i.test(value)) return '[URL REDACTED]';
        return value.length > 500 ? value.slice(0, 500) + '…[TRUNCATED]' : value;
    }
    if (Array.isArray(value)) {
        const result = value.slice(0, 30).map(item => sanitizeYtDlpDiagnosticValue(item, '', depth + 1));
        if (value.length > result.length) result.push('[+' + (value.length - result.length) + ' more]');
        return result;
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value), result = {};
        for (const [childKey, childValue] of entries.slice(0, 100)) {
            result[childKey] = sanitizeYtDlpDiagnosticValue(childValue, childKey, depth + 1);
        }
        if (entries.length > 100) result.__truncatedKeys = entries.length - 100;
        return result;
    }
    return String(value);
}

function buildYtDlpProviderSnapshot(output) {
    const source = output && typeof output === 'object' ? output : {};
    const rawFormats = Array.isArray(source.formats) ? source.formats : [];
    const metadata = {};
    for (const [key, value] of Object.entries(source)) {
        if (key !== 'formats') metadata[key] = sanitizeYtDlpDiagnosticValue(value, key);
    }
    return {
        topLevelKeys: Object.keys(source),
        metadata,
        formatCount: rawFormats.length,
        formats: rawFormats.slice(0, 120).map((format, providerIndex) => ({
            providerIndex, fields: sanitizeYtDlpDiagnosticValue(format)
        })),
        omittedFormats: Math.max(0, rawFormats.length - 120)
    };
}

module.exports = { sanitizeYtDlpDiagnosticValue, buildYtDlpProviderSnapshot };
