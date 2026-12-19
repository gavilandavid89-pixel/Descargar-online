'use strict';

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

async function readResponseTextLimited(response, maxBytes = DEFAULT_MAX_BYTES) {
    const limit = Math.max(256, Math.min(DEFAULT_MAX_BYTES, Number(maxBytes) || DEFAULT_MAX_BYTES));
    const reader = response?.body?.getReader?.();
    if (!reader) {
        const text = typeof response?.text === 'function' ? await response.text() : '';
        const buffer = Buffer.from(text, 'utf8');
        return {
            text: buffer.subarray(0, limit).toString('utf8'),
            bytes: Math.min(buffer.byteLength, limit),
            truncated: buffer.byteLength > limit
        };
    }

    const chunks = [];
    let bytes = 0;
    let truncated = false;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const remaining = limit - bytes;
            if (value.byteLength > remaining) {
                if (remaining > 0) chunks.push(Buffer.from(value.subarray(0, remaining)));
                bytes += Math.min(value.byteLength, remaining);
                truncated = true;
                await reader.cancel().catch(() => {});
                break;
            }
            chunks.push(Buffer.from(value));
            bytes += value.byteLength;
        }
    } finally {
        reader.releaseLock();
    }
    return { text: Buffer.concat(chunks, bytes).toString('utf8'), bytes, truncated };
}

module.exports = { DEFAULT_MAX_BYTES, readResponseTextLimited };
