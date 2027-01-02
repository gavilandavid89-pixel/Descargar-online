'use strict';

function classifyMediaPrefix(value) {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || '');
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (text.startsWith('#EXTM3U') &&
        /#EXT-X-(?:STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE):/.test(text)) {
        return { kind: 'hls-manifest', marker: 'EXTM3U' };
    }
    if (/^(?:<!doctype\s+html|<html\b|<\?xml|\{\s*"(?:error|message|status)"\s*:)/i.test(text)) {
        return { kind: 'non-media-response', marker: 'text' };
    }
    if (buffer.length >= 8 && buffer.toString('ascii', 4, 8) === 'ftyp') {
        return { kind: 'iso-bmff', marker: 'ftyp' };
    }
    if (buffer.subarray(0, 4).toString('ascii') === 'RIFF') {
        return { kind: 'riff', marker: 'RIFF' };
    }
    if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
        return { kind: 'ogg', marker: 'OggS' };
    }
    if (buffer.subarray(0, 4).toString('ascii') === 'fLaC') {
        return { kind: 'flac', marker: 'fLaC' };
    }
    return { kind: 'unknown', marker: null };
}

module.exports = { classifyMediaPrefix };
