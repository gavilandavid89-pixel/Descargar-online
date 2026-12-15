'use strict';

const SENSITIVE_FIELD = /(?:^|_)(?:url|uri|cookie|cookies|headers?|authorization|token|signature|secret|password|filepath|filename)(?:$|_)/i;

function isSensitiveDiagnosticField(key) {
    const normalized = String(key).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    // These fields identify a public webpage, not a signed media/transport URL.
    // UrlKey is an opaque quality/codec/bitrate descriptor, not a media URL.
    if (['url_key', 'webpage_url_domain', 'webpage_url_basename'].includes(normalized)) return false;
    return SENSITIVE_FIELD.test(normalized);
}

function sanitizeYtDlpDiagnosticValue(value, key = '') {
    // Null is real provider data, not a secret; preserve it even on sensitive keys.
    if (value === null) return null;
    if (isSensitiveDiagnosticField(key)) return '[REDACTED]';
    if (value === undefined || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'string') {
        return value.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[URL REDACTED]');
    }
    if (Array.isArray(value)) {
        return value.map(item => sanitizeYtDlpDiagnosticValue(item, ''));
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value), result = {};
        for (const [childKey, childValue] of entries) {
            result[childKey] = sanitizeYtDlpDiagnosticValue(childValue, childKey);
        }
        return result;
    }
    return String(value);
}

function buildYtDlpProviderSnapshot(output) {
    const source = output && typeof output === 'object' ? output : {};
    const rawFormats = Array.isArray(source.formats) ? source.formats : [];
    const metadata = {};
    for (const [key, value] of Object.entries(source)) {
        if (key !== 'formats' || !Array.isArray(value)) metadata[key] = sanitizeYtDlpDiagnosticValue(value, key);
    }
    return {
        topLevelKeys: Object.keys(source),
        metadata,
        formatCount: rawFormats.length,
        formats: rawFormats.map((format, providerIndex) => ({
            providerIndex, fields: sanitizeYtDlpDiagnosticValue(format)
        })),
        omittedFormats: 0
    };
}

module.exports = { sanitizeYtDlpDiagnosticValue, buildYtDlpProviderSnapshot };
