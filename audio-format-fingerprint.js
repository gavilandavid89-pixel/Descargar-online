'use strict';

const crypto = require('node:crypto');

function audioFormatFingerprint(value) {
    const canonicalize = item => {
        if (Array.isArray(item)) return '[' + item.map(canonicalize).join(',') + ']';
        if (item && typeof item === 'object') {
            return '{' + Object.keys(item)
                .filter(key => !['formatId', 'providerUrlExpiresAt', 'permissionExpiresAt'].includes(key))
                .sort()
                .map(key => JSON.stringify(key) + ':' + canonicalize(item[key]))
                .join(',') + '}';
        }
        const serialized = JSON.stringify(item);
        return serialized === undefined ? 'null' : serialized;
    };
    // A fixed-size digest keeps encrypted selection tokens small even when
    // provider metadata contains large signed URLs or nested extractor fields.
    return crypto.createHash('sha256').update(canonicalize(value), 'utf8').digest('hex');
}

module.exports = { audioFormatFingerprint };
