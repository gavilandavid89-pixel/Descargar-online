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

test('source transcription is independent from provider audio-format availability', () => {
    const fs = require('node:fs');
    const server = fs.readFileSync(require.resolve('../server'), 'utf8');
    const workflow = fs.readFileSync(require.resolve('../.github/workflows/long-video-transcription.yml'), 'utf8');
    assert.match(server, /function toPublicTranscriptionSource\(sourceUrl\)/);
    assert.match(server, /publicTranscriptionSourceTokens/);
    assert.match(server, /independentSource\s*\?\s*'bestaudio\/best'/);
    assert.match(server, /transcriptionSource: toPublicTranscriptionSource\(url\)/);
    assert.match(server, /app\.post\('\/api\/transcription\/source-token'/);
    assert.match(server, /return res\.json\(source\)/);
    assert.match(workflow, /\/api\/transcription\/source-token/);
    assert.match(workflow, /\.formatId \/\/ empty/);
    assert.match(workflow, /transcription-source\.json/);
    assert.doesNotMatch(workflow, /formats\.json/);
});

test('missing format IDs are rejected', () => {
    assert.throws(() => getTranscriptionFormatSelector(''), /selección de audio/);
    assert.throws(() => getTranscriptionFormatSelector(null), /selección de audio/);
});
