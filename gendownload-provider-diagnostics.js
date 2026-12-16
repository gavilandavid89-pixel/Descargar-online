'use strict';

const SENSITIVE_FIELD = /(?:^|_)(?:url|uri|cookie|cookies|headers?|authorization|token|signature|secret|password|filepath|filename)(?:$|_)/i;

function isSensitiveField(key) {
    const normalized = String(key).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    if (normalized === 'url_key') return false;
    return SENSITIVE_FIELD.test(normalized);
}

function sanitizeGenDownloadValue(value, key = '') {
    // Preserve explicit nulls, including null values under sensitive field names.
    if (value === null) return null;
    if (isSensitiveField(key)) return '[REDACTED]';
    if (value === undefined || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'string') {
        return value.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[URL REDACTED]');
    }
    if (Array.isArray(value)) return value.map(item => sanitizeGenDownloadValue(item));
    if (typeof value === 'object') {
        const result = {};
        for (const [childKey, childValue] of Object.entries(value)) {
            result[childKey] = sanitizeGenDownloadValue(childValue, childKey);
        }
        return result;
    }
    return String(value);
}

function buildGenDownloadProviderSnapshot(payload) {
    const source = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const rawFormats = Array.isArray(source.formats) ? source.formats : [];
    const metadata = {};
    for (const [key, value] of Object.entries(source)) {
        if (key !== 'formats' || !Array.isArray(value)) metadata[key] = sanitizeGenDownloadValue(value, key);
    }
    return {
        topLevelKeys: Object.keys(source),
        metadata,
        formatCount: rawFormats.length,
        formats: rawFormats.map((format, providerIndex) => ({
            providerIndex,
            fields: sanitizeGenDownloadValue(format)
        })),
        omittedFormats: 0
    };
}

module.exports = { sanitizeGenDownloadValue, buildGenDownloadProviderSnapshot };
