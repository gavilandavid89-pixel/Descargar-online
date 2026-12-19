'use strict';

function normalizedKey(key) {
    return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSensitiveKey(key) {
    const normalized = normalizedKey(key);
    return normalized.includes('header') ||
        normalized.includes('cookie') || normalized.includes('authorization') ||
        normalized.endsWith('token') || normalized.includes('signature') ||
        normalized.endsWith('password') || normalized.endsWith('apikey') ||
        normalized.endsWith('secret') || normalized.includes('license') ||
        normalized === 'key' || normalized.endsWith('privatekey') ||
        normalized.endsWith('accesskey');
}

function isUrlKey(key) {
    const normalized = normalizedKey(key);
    return normalized === 'url' || normalized.startsWith('url') || normalized.endsWith('url') ||
        normalized.endsWith('urls') || normalized === 'uri' || normalized.startsWith('uri') ||
        normalized.endsWith('uri') || normalized.includes('manifest');
}

function describeRedactedUrl(value) {
    try {
        const parsed = new URL(value);
        return { redacted: true, protocol: parsed.protocol, host: parsed.hostname.toLowerCase().replace(/\.$/, '') };
    } catch {
        return '[redacted-url]';
    }
}

function safeProviderUrl(value) {
    try {
        const parsed = new URL(value);
        const safePath = parsed.pathname.split('/').map(segment =>
            segment.length >= 32 && /^[a-z0-9_-]+$/i.test(segment) ? '[path-segment-redacted]' : segment
        ).join('/');
        return parsed.origin + safePath + (parsed.search ? '?[query-redacted]' : '');
    } catch {
        return '[redacted-url]';
    }
}

function redactDiagnosticText(value) {
    return String(value || '')
        .replace(/https?:\/\/[^\s"'<>]+/gi, match => {
            try {
                const parsed = new URL(match);
                return safeProviderUrl(match);
            } catch {
                return '[url-redacted]';
            }
        })
        .replace(/(cookie|authorization|token|signature|password|api[_-]?key|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
        .replace(/[\u0000-\u001f\u007f]/g, ' ');
}

function sanitizeMetadataRecord(value, key = '') {
    if (isSensitiveKey(key)) return '[redacted]';
    if (typeof value === 'string') {
        if (isUrlKey(key) || /^https?:\/\//i.test(value)) return describeRedactedUrl(value);
        return redactDiagnosticText(value);
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map(item => sanitizeMetadataRecord(item, key));
    if (value && typeof value === 'object') {
        const output = {};
        for (const [childKey, childValue] of Object.entries(value)) {
            output[childKey] = sanitizeMetadataRecord(childValue, childKey);
        }
        return output;
    }
    return String(value);
}

function sanitizeProviderRecord(value, key = '') {
    if (isSensitiveKey(key)) return '[redacted]';
    if (typeof value === 'string') {
        if (isUrlKey(key) || /^https?:\/\//i.test(value)) {
            return safeProviderUrl(value);
        }
        return redactDiagnosticText(value);
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map(item => sanitizeProviderRecord(item, key));
    if (value && typeof value === 'object') {
        const output = {};
        for (const [childKey, childValue] of Object.entries(value)) {
            output[childKey] = sanitizeProviderRecord(childValue, childKey);
        }
        return output;
    }
    return String(value);
}

module.exports = {
    isSensitiveKey,
    isUrlKey,
    redactDiagnosticText,
    safeProviderUrl,
    sanitizeMetadataRecord,
    sanitizeProviderRecord
};
