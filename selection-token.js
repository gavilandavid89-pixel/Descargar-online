'use strict';

const crypto = require('node:crypto');

function deriveKey(secret) {
    const value = String(secret || '');
    if (Buffer.byteLength(value) < 32) throw new Error('Selection token secret must contain at least 32 bytes.');
    return crypto.createHash('sha256')
        .update('mediagrab-selection-token:v1\\0', 'utf8')
        .update(value, 'utf8')
        .digest();
}

function createSelectionToken(payload, secret) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('Selection token payload must be an object.');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv.toString('base64url'), encrypted.toString('base64url'), tag.toString('base64url')].join('.');
}

function readSelectionToken(token, secret, expectedType, now = Date.now()) {
    try {
        const value = String(token || '');
        if (value.length > 4096) return null;
        const parts = value.split('.');
        if (parts.length !== 4 || parts[0] !== 'v1' || !parts.slice(1).every(part => /^[A-Za-z0-9_-]+$/.test(part))) return null;
        const iv = Buffer.from(parts[1], 'base64url');
        const encrypted = Buffer.from(parts[2], 'base64url');
        const tag = Buffer.from(parts[3], 'base64url');
        if (iv.length !== 12 || !encrypted.length || encrypted.length > 3072 || tag.length !== 16) return null;
        const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), iv);
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
        const payload = JSON.parse(plaintext);
        if (!payload || payload.type !== expectedType || !Number.isFinite(Number(payload.expiresAt)) || Number(payload.expiresAt) <= now) return null;
        if (typeof payload.sourceUrl !== 'string' || !payload.sourceUrl || payload.sourceUrl.length > 2048) return null;
        if (typeof payload.formatId !== 'string' || !payload.formatId || payload.formatId.length > 200) return null;
        if (expectedType === 'audio' && (typeof payload.fingerprint !== 'string' || payload.fingerprint.length > 2048)) return null;
        return payload;
    } catch {
        return null;
    }
}

module.exports = { createSelectionToken, readSelectionToken };
