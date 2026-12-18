'use strict';

const MIN_TEMP_DOWNLOAD_PERMISSION_TTL_MS = 5 * 60 * 1000;

function normalizeExpiryTimestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        if (value >= 1e12) return Math.trunc(value);
        if (value >= 1e9) return Math.trunc(value * 1000);
        return null;
    }
    if (typeof value !== 'string' || !value.trim()) return null;
    const text = value.trim();
    if (/^\d{10,13}$/.test(text)) {
        const numeric = Number(text);
        return numeric >= 1e12 ? numeric : numeric * 1000;
    }
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// Solo se consideran campos de caducidad explícitos del proveedor.
// No se inspeccionan query strings arbitrarias ni se exponen URLs firmadas.
function getProviderUrlExpiresAt(metadata) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const keys = [
        'urlExpiresAt', 'url_expires_at',
        'expiresAt', 'expires_at',
        'expirationTime', 'expiration_time',
        'expiryTime', 'expiry_time',
        'urlExpire', 'url_expire', 'expire'
    ];
    for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(metadata, key)) continue;
        const timestamp = normalizeExpiryTimestamp(metadata[key]);
        if (timestamp !== null) return timestamp;
    }
    return null;
}

function getTemporaryPermissionExpiresAt(now, requestedTtlMs) {
    const currentTime = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const requested = Number(requestedTtlMs);
    const ttl = Number.isFinite(requested) && requested > 0 ? requested : 0;
    return currentTime + Math.max(MIN_TEMP_DOWNLOAD_PERMISSION_TTL_MS, ttl);
}

module.exports = {
    MIN_TEMP_DOWNLOAD_PERMISSION_TTL_MS,
    normalizeExpiryTimestamp,
    getProviderUrlExpiresAt,
    getTemporaryPermissionExpiresAt
};
