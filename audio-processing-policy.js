'use strict';

function getMp3ProcessingMode(sourceProbe, sourceExtension) {
    if (!sourceProbe || sourceProbe.audio !== true) {
        throw new TypeError('Se necesita una pista de audio validada para elegir el procesamiento MP3.');
    }
    if (String(sourceProbe.audioCodec || '').toLowerCase() !== 'mp3') return 'transcode';
    const extension = String(sourceExtension || '').toLowerCase();
    const formats = String(sourceProbe.formatName || '').toLowerCase().split(',').map(value => value.trim());
    if (extension === '.mp3' && formats.includes('mp3')) return 'passthrough';
    return 'stream-copy';
}

module.exports = { getMp3ProcessingMode };
