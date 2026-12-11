'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function isTikTokVideoUrl(value) {
    try {
        const url = new URL(String(value || ''));
        const host = url.hostname.toLowerCase().replace(/^www\\./, '');
        return url.protocol === 'https:' &&
            (host === 'tiktok.com' || host.endsWith('.tiktok.com')) &&
            /\\/@[A-Za-z0-9._-]+\\/video\\/\\d+/i.test(url.pathname);
    } catch {
        return false;
    }
}

function runMetadataExtractor(sourceUrl, outputPath, options = {}) {
    const python = options.pythonBinary || process.env.TIKTOK_TRANSCRIPT_PYTHON || '/opt/tiktok-transcript-venv/bin/python';
    const script = options.scriptPath || path.join(__dirname, 'tiktok_native.py');
    const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 25000));
    return new Promise((resolve, reject) => {
        const child = spawn(python, [script, '--metadata', sourceUrl, outputPath], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        let settled = false;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve();
        };
        child.stderr.on('data', chunk => { if (stderr.length < 2048) stderr += chunk.toString().slice(0, 2048 - stderr.length); });
        child.once('error', () => finish(new Error('TikTok metadata process unavailable')));
        child.once('close', code => code === 0 ? finish() : finish(new Error('TikTok metadata extraction failed')));
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish(new Error('TikTok metadata extraction timed out'));
        }, timeoutMs);
    });
}

async function enrichTikTokCreatorPage(data, options = {}) {
    if (!data || !data.creator || !Array.isArray(data.entries) || !data.entries.length) return data;
    const first = data.entries[0];
    if (!isTikTokVideoUrl(first.url)) return data;
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-creator-'));
    const outputPath = path.join(directory, 'metadata.json');
    try {
        await (options.runExtractor || runMetadataExtractor)(first.url, outputPath, options);
        const raw = JSON.parse(await fs.readFile(outputPath, 'utf8'));
        const author = raw.author || {};
        const authorStats = raw.author_stats || {};
        const stats = raw.stats || {};
        const video = raw.video || {};
        const creator = {
            ...data.creator,
            title: author.nickname || data.creator.title,
            id: author.unique_id || data.creator.id,
            description: author.signature || data.creator.description,
            thumbnail: author.avatar_url || data.creator.thumbnail,
            subscribers: positiveNumber(authorStats.followers) || data.creator.subscribers,
            following: positiveNumber(authorStats.following),
            likes: positiveNumber(authorStats.likes),
            videos: positiveNumber(authorStats.videos),
            verified: author.verified === true
        };
        const entries = data.entries.slice();
        entries[0] = {
            ...first,
            title: first.title || raw.description || first.title,
            views: positiveNumber(stats.plays) || first.views,
            publishedAt: raw.create_time || first.publishedAt,
            duration: positiveNumber(video.duration_seconds) || first.duration,
            thumbnail: video.cover_url || first.thumbnail
        };
        return { ...data, creator, entries, source: data.source || 'yt-dlp-flat-playlist+tiktok-native-profile' };
    } catch {
        // Creator feed remains usable if TikTok's public video metadata is unavailable.
        return data;
    } finally {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
}

module.exports = { enrichTikTokCreatorPage, isTikTokVideoUrl };
