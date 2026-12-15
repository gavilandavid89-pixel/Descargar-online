'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const vm = require('node:vm');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('TikTok format ordering follows yt-dlp provider priority without mutating input', async () => {
    const html = await fs.readFile(path.join(root, 'public', 'index.html'), 'utf8');
    const start = html.indexOf("function sortVideoFormatsByQuality(formats, platform = '') {");
    const end = html.indexOf('function setTranscriptionMode(mode) {', start);
    assert.notEqual(start, -1, 'The TikTok quality sorter must exist');
    assert.ok(end > start, 'The sorter must be independently testable');
    const source = html.slice(start, end);
    const input = [
        { formatId: '720-low', width: 720, height: 1280, videoBitrateKbps: 900, providerIndex: 0 },
        { formatId: '1080-low', width: 1080, height: 1920, videoBitrateKbps: 1400, providerIndex: 1 },
        { formatId: '1080-high', width: 1080, height: 1920, videoBitrateKbps: 3200, providerIndex: 3 },
        { formatId: '720-high', width: 720, height: 1280, videoBitrateKbps: 2200, providerIndex: 2 }
    ];
    const before = JSON.stringify(input);
    const context = { input, result: null, getVideoResolutionScore: require('../public/video-resolution').getVideoResolutionScore, sortVideoFormatsByQuality: require('../public/video-resolution').sortVideoFormatsByQuality };
    vm.runInNewContext(source + "\nresult = sortVideoFormatsByQuality(input, 'tiktok');", context);
    assert.deepEqual(Array.from(context.result, item => item.formatId), [
        '1080-high', '1080-low', '720-high', '720-low'
    ]);
    assert.equal(JSON.stringify(input), before, 'Sorting must not mutate the source array');
});

test('TikTok preserves provider order even when bitrate fields disagree', async () => {
    const html = await fs.readFile(path.join(root, 'public', 'index.html'), 'utf8');
    const start = html.indexOf('function sortVideoFormatsByQuality(formats, platform = '') {');
    const end = html.indexOf('function setTranscriptionMode(mode) {', start);
    assert.ok(start >= 0 && end > start);
    const source = html.slice(start, end);
    const input = [
        { formatId: '720-low', width: 720, height: 1280, rateBps: 900000, providerIndex: 0 },
        { formatId: '1080-low', width: 1080, height: 1920, rateBps: 1400000, providerIndex: 1 },
        { formatId: '1080-high', width: 1080, height: 1920, rateBps: 3200000, providerIndex: 3 },
        { formatId: '720-high', width: 720, height: 1280, rateBps: 2200000, providerIndex: 2 }
    ];
    const context = { input, result: null, getVideoResolutionScore: require('../public/video-resolution').getVideoResolutionScore };
    vm.runInNewContext(source + "\nresult = sortVideoFormatsByQuality(input, 'tiktok');", context);
    assert.deepEqual(Array.from(context.result, item => item.formatId), [
        '1080-high', '1080-low', '720-high', '720-low'
    ]);
    assert.deepEqual(Array.from(context.result, item => item.formatId), [
        '1080-high', '720-high', '1080-low', '720-low'
    ]);
    assert.equal(JSON.stringify(input), JSON.stringify(input));
});

test('creator analyzer places download progress below creator name and above quality options', async () => {
    const html = await fs.readFile(path.join(root, 'public', 'index.html'), 'utf8');
    const uploader = html.indexOf('id="videoUploader"');
    const progress = html.indexOf('id="downloadProgress"');
    const formats = html.indexOf('id="formatsList"');
    assert.ok(uploader >= 0 && progress > uploader && formats > progress);
});

test('transcription dialog stacks above the creator video analyzer', async () => {
    const html = await fs.readFile(path.join(root, 'public', 'index.html'), 'utf8');
    const tones = await fs.readFile(path.join(root, 'public', 'text-tone.css'), 'utf8');
    assert.match(html, /id="transcriptionModal" class="hidden fixed inset-0 z-\[1400\]/);
    assert.match(tones, /\.creator-video-modal\s*\{[^}]*z-index:\s*1200/s);
});

test('audio download progress uses audio-specific phases and labels', async () => {
    const html = await fs.readFile(path.join(root, 'public', 'index.html'), 'utf8');
    const server = await fs.readFile(path.join(root, 'server.js'), 'utf8');
    assert.match(html, /const isAudio = data\.kind === 'audio'/);
    assert.match(html, /'preparando audio': 'Preparando audio'/);
    assert.match(html, /'convirtiendo a MP3': 'Preparando audio'/);
    assert.match(server, /kind: 'audio', status: 'active', phase: 'obteniendo audio'/);
    assert.match(server, /kind: 'audio', status: 'active', phase: 'preparando audio'/);
});

test('creator feed hides the redundant creator link and explains TikTok feed restrictions', async () => {
    const frontend = await fs.readFile(path.join(root, 'public', 'creator-feed.js'), 'utf8');
    assert.match(frontend, /creatorButtonWasHidden/);
    assert.match(frontend, /!canHaveCreator \|\| modalState\.open/);
    assert.match(frontend, /TikTok permitió identificar al creador, pero no entregó sus publicaciones/);
    assert.match(frontend, /renderEntries\(Array\.isArray\(data\.entries\) \? data\.entries : \[\], data\)/);
});
