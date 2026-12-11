'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { tryExtractSubtitles, tryExtractTikTokNativeSubtitles } = require('../transcription/subtitles');

test('TikTok native captions are only requested for public video URLs', async () => {
    let called = false;
    const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-native-test-'));
    try {
        const result = await tryExtractTikTokNativeSubtitles({
            sourceUrl: 'https://example.com/@creator/video/123456789',
            outputDirectory,
            runProcess: async () => { called = true; }
        });
        assert.equal(result, null);
        assert.equal(called, false);
    } finally {
        await fs.rm(outputDirectory, { recursive: true, force: true });
    }
});

test('TikTok native captions return normalized text and language from the upstream extractor', async () => {
    const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-native-test-'));
    try {
        const runProcess = async (_binary, args) => {
            await fs.writeFile(args[2], JSON.stringify({ transcript: 'First line\\nSecond line', transcript_lang: 'eng-US' }));
            return { stdout: '', stderr: '' };
        };
        const result = await tryExtractTikTokNativeSubtitles({
            sourceUrl: 'https://www.tiktok.com/@creator/video/123456789',
            outputDirectory,
            pythonBinary: 'python-test',
            runProcess
        });
        assert.equal(result.text, 'First line\\nSecond line');
        assert.equal(result.language, 'eng-US');
        assert.equal(result.provider, 'tiktok-native');
        assert.equal(result.kind, 'native');
        assert.equal((await fs.readdir(outputDirectory)).length, 0, 'temporary JSON must be removed');
    } finally {
        await fs.rm(outputDirectory, { recursive: true, force: true });
    }
});

test('TikTok native caption extraction runs after yt-dlp misses', async () => {
    const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-native-test-'));
    const calls = [];
    try {
        const result = await tryExtractSubtitles({
            sourceUrl: 'https://www.tiktok.com/@creator/video/123456789',
            outputDirectory,
            binary: 'yt-dlp-test',
            pythonBinary: 'python-test',
            runProcess: async (binary, args) => {
                calls.push(binary);
                if (binary === 'yt-dlp-test') throw new Error('no subtitle track');
                await fs.writeFile(args[2], JSON.stringify({ transcript: 'Recovered from TikTok captions', transcript_lang: 'en' }));
                return { stdout: '', stderr: '' };
            }
        });
        assert.deepEqual(calls, ['yt-dlp-test', 'python-test']);
        assert.equal(result.provider, 'tiktok-native');
        assert.equal(result.text, 'Recovered from TikTok captions');
    } finally {
        await fs.rm(outputDirectory, { recursive: true, force: true });
    }
});

test('missing TikTok captions cleanly return null for the Whisper fallback', async () => {
    const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-native-test-'));
    try {
        const result = await tryExtractTikTokNativeSubtitles({
            sourceUrl: 'https://www.tiktok.com/@creator/video/123456789',
            outputDirectory,
            runProcess: async (_binary, args) => {
                await fs.writeFile(args[2], JSON.stringify({ transcript: null, transcript_lang: null }));
                return { stdout: '', stderr: '' };
            }
        });
        assert.equal(result, null);
    } finally {
        await fs.rm(outputDirectory, { recursive: true, force: true });
    }
});
