'use strict';

const MAX_PROVIDER_ERROR_BYTES = 4096;

function sanitizeProviderError(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    return value
        .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
        .replace(/(?:token|key|secret|cookie|authorization|password|credential|api.?key)\s*[:=]\s*[^\s,;]+/gi, '[redacted-credential]')
        .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [redacted]')
        .replace(/[?&][^\s"'<>]+/g, '?[redacted-query]')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300) || null;
}

function getProviderErrorFields(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { providerCode: null, providerError: sanitizeProviderError(String(payload || '')) };
    }
    const code = [payload.code, payload.error_code, payload.errorCode, payload.status]
        .find(value => typeof value === 'string' && value.trim());
    const candidates = [payload.error, payload.message, payload.detail, payload.reason,
        payload.description, payload.errors?.[0]?.message];
    const message = candidates.find(value => typeof value === 'string' && value.trim());
    return {
        providerCode: typeof code === 'string' ? code.replace(/[^a-z0-9_.-]/gi, '').slice(0, 80) || null : null,
        providerError: sanitizeProviderError(message || '')
    };
}

async function readProviderErrorSummary(response, maxBytes = MAX_PROVIDER_ERROR_BYTES) {
    const limit = Math.max(256, Math.min(MAX_PROVIDER_ERROR_BYTES, Number(maxBytes) || MAX_PROVIDER_ERROR_BYTES));
    if (!response?.body) return { bodyBytes: 0, bodyTruncated: false, providerCode: null, providerError: null };
    const reader = response.body.getReader();
    const chunks = [];
    let bodyBytes = 0;
    let bodyTruncated = false;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const remaining = limit - bodyBytes;
            if (value.byteLength > remaining) {
                if (remaining > 0) chunks.push(Buffer.from(value.subarray(0, remaining)));
                bodyBytes += Math.min(value.byteLength, remaining);
                bodyTruncated = true;
                await reader.cancel().catch(() => {});
                break;
            }
            chunks.push(Buffer.from(value));
            bodyBytes += value.byteLength;
            if (bodyBytes >= limit) {
                bodyTruncated = true;
                await reader.cancel().catch(() => {});
                break;
            }
        }
    } finally {
        reader.releaseLock();
    }
    const raw = Buffer.concat(chunks, bodyBytes).toString('utf8');
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = raw; }
    const fields = getProviderErrorFields(payload);
    return { bodyBytes, bodyTruncated, ...fields };
}

module.exports = { sanitizeProviderError, getProviderErrorFields, readProviderErrorSummary };
