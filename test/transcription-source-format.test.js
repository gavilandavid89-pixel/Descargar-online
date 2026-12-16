'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getTranscriptionFormatSelector } = require('../transcription/source-format');

test('provider-generated audio IDs are resolved independently by yt-dlp', () => {
    for (const id of ['gendownload-audio-0', 'cobalt-direct-audio-1', 'tiktok-direct-audio-2']) {
        assert.equal(getTranscriptionFormatSelector(id), 'bestaudio/best');
    }
});

test('native yt-dlp audio format IDs remain selected exactly', () => {
    for (const id of ['140', '251', '251-2', 'audio_only']) {
        assert.equal(getTranscriptionFormatSelector(id), id);
    }
});

test('missing format IDs are rejected', () => {
    assert.throws(() => getTranscriptionFormatSelector(''), /selección de audio/);
    assert.throws(() => getTranscriptionFormatSelector(null), /selección de audio/);
});
