'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_SUBTITLE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_SUBTITLE_FILES = 20;

function parseSubtitleText(input) {
    const lines = String(input || '').replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n');
    const output = [];
    let previous = '';
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || /^WEBVTT(?:\s|$)/i.test(line) || /^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(line)) continue;
        if (/^\d+$/.test(line) || /^(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->/.test(line)) continue;
        const text = line
            .replace(/<\/?(?:c(?:\.[^>]*)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?|i|b|u|ruby|rt|font(?:\s+[^>]*)?)>/gi, ' ')
            .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}>/g, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
            .replace(/\s+/g, ' ').trim();
        if (!text || text === previous) continue;
        output.push(text);
        previous = text;
    }
    return output.join('\n').trim();
}

async function tryExtractSubtitles(options = {}) {
    const sourceUrl = String(options.sourceUrl || '');
    let parsed;
    try { parsed = new URL(sourceUrl); } catch { return null; }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;

    const binary = options.binary || process.env.YTDLP_BINARY || '/usr/local/bin/yt-dlp';
    const outputDirectory = options.outputDirectory;
    if (!outputDirectory || typeof options.runProcess !== 'function') return null;
    await fs.mkdir(outputDirectory, { recursive: true });
    const outputTemplate = path.join(outputDirectory, 'captions.%(language)s.%(ext)s');
    const args = [
        '--no-warnings', '--no-playlist', '--skip-download',
        '--write-subs', '--write-auto-subs', '--sub-langs', 'all',
        '--sub-format', 'vtt/srt/best',
        '--no-progress', '--no-part', '--no-overwrites',
        '--no-write-thumbnail', '--no-write-info-json', '--no-write-description',
        '--no-write-comments', '--socket-timeout', '5',
        '--retries', '0', '--fragment-retries', '0', '--extractor-retries', '0',
        '--output', outputTemplate, '--', sourceUrl
    ];

    try {
        await options.runProcess(
            binary,
            args,
            () => {},
            Math.max(3000, Math.min(30000, Number(options.timeoutMs) || 15000)),
            options.onActivity || (() => {})
        );
    } catch {
        // Caption lookup is an optimization, never a reason to fail transcription.
        return null;
    }

    let names;
    try { names = await fs.readdir(outputDirectory); } catch { return null; }
    const candidates = names
        .filter(name => /^captions\..+\.(?:vtt|srt)$/i.test(name))
        .slice(0, MAX_SUBTITLE_FILES);
    // Prefer author-provided captions when auto-generated tracks carry "-orig".
    candidates.sort((a, b) => Number(/-orig\./i.test(a)) - Number(/-orig\./i.test(b)) || a.localeCompare(b));

    for (const name of candidates) {
        const filePath = path.join(outputDirectory, name);
        try {
            const stat = await fs.stat(filePath);
            if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SUBTITLE_FILE_BYTES) continue;
            const text = parseSubtitleText(await fs.readFile(filePath, 'utf8'));
            if (!text) continue;
            const match = /^captions\.(.+)\.(?:vtt|srt)$/i.exec(name);
            return {
                text,
                language: match ? match[1] : null,
                kind: /-orig\./i.test(name) ? 'automatic' : 'provided',
                bytes: stat.size,
                filename: name,
                provider: 'yt-dlp'
            };
        } catch {
            // Ignore partial or unreadable tracks and try the next one.
        }
    }
    // TikTok native captions are the secondary source when yt-dlp has no track.
    if (parsed.hostname === 'tiktok.com' || parsed.hostname.endsWith('.tiktok.com')) {
        return tryExtractTikTokNativeSubtitles({
            ...options,
            sourceUrl,
            outputDirectory,
            onActivity: options.onTikTokActivity || options.onActivity,
            timeoutMs: options.tiktokTimeoutMs
        });
    }
    return null;
}

async function tryExtractTikTokNativeSubtitles(options = {}) {
    const sourceUrl = String(options.sourceUrl || '');
    let parsed;
    try { parsed = new URL(sourceUrl); } catch { return null; }
    const host = parsed.hostname.toLowerCase();
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        !(host === 'tiktok.com' || host.endsWith('.tiktok.com'))) return null;
    const videoPath = /\/@[^/]+\/video\/\d+/.test(parsed.pathname) || parsed.pathname.startsWith('/t/');
    if (!videoPath) return null;

    const outputDirectory = options.outputDirectory;
    if (!outputDirectory || typeof options.runProcess !== 'function') return null;
    const python = options.pythonBinary || process.env.TIKTOK_TRANSCRIPT_PYTHON || '/opt/tiktok-transcript-venv/bin/python';
    const script = options.scriptPath || path.join(__dirname, 'tiktok_native.py');
    const outputPath = path.join(outputDirectory, 'tiktok-native-result.json');
    const timeoutMs = Math.max(5000, Math.min(60000, Number(options.timeoutMs) || 30000));
    try {
        await options.runProcess(python, [script, sourceUrl, outputPath], () => {}, timeoutMs, options.onActivity || (() => {}));
        const stat = await fs.stat(outputPath);
        if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SUBTITLE_FILE_BYTES) return null;
        const result = JSON.parse(await fs.readFile(outputPath, 'utf8'));
        const text = String(result.transcript || '').trim();
        if (!text || Buffer.byteLength(text, 'utf8') > MAX_SUBTITLE_FILE_BYTES) return null;
        return {
            text,
            language: typeof result.transcript_lang === 'string' ? result.transcript_lang : null,
            kind: 'native',
            bytes: Buffer.byteLength(text, 'utf8'),
            filename: 'tiktok-native-result.json',
            provider: 'tiktok-native'
        };
    } catch {
        // Blocks, schema changes, timeouts and missing tracks fall through to Whisper.
        return null;
    } finally {
        await fs.unlink(outputPath).catch(() => {});
    }
}

module.exports = { parseSubtitleText, tryExtractSubtitles, tryExtractTikTokNativeSubtitles };