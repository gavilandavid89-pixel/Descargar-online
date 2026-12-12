'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com']);
const CANONICAL_VIDEO_PATH = /\/@[A-Za-z0-9._-]+\/video\/\d+/i;

function isAllowedTikTokHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return TIKTOK_HOSTS.has(host) || host.endsWith('.tiktok.com');
}

function isTikTokVideoUrl(value) {
    try {
        const url = new URL(String(value || ''));
        if (url.protocol !== 'https:' || !isAllowedTikTokHost(url.hostname)) return false;
        if (CANONICAL_VIDEO_PATH.test(url.pathname)) return true;
        const host = url.hostname.toLowerCase();
        return (host === 'vt.tiktok.com' || host === 'vm.tiktok.com') &&
            /^\/[A-Za-z0-9]+\/?$/.test(url.pathname);
    } catch {
        return false;
    }
}

async function resolveTikTokVideoUrl(sourceUrl, options = {}) {
    if (!isTikTokVideoUrl(sourceUrl)) throw new Error('TikTok video URL is invalid');
    const input = new URL(sourceUrl);
    if (CANONICAL_VIDEO_PATH.test(input.pathname)) return input.toString();

    const fetchImpl = options.fetch || globalThis.fetch;
    const timeoutMs = Math.max(1000, Math.min(30000, Number(options.resolveTimeoutMs) || 25000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let current = input.toString();
    try {
        for (let hop = 0; hop < 6; hop++) {
            const parsed = new URL(current);
            if (parsed.protocol !== 'https:' || !isAllowedTikTokHost(parsed.hostname)) {
                throw new Error('TikTok short link redirected outside TikTok');
            }
            const response = await fetchImpl(current, {
                method: 'GET',
                redirect: 'manual',
                signal: controller.signal,
                headers: {
                    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0.0.0 Safari/537.36',
                    accept: 'text/html,application/xhtml+xml'
                }
            });
            if ([301, 302, 303, 307, 308].includes(response.status)) {
                const location = response.headers.get('location');
                await response.body?.cancel().catch(() => {});
                if (!location || hop === 5) throw new Error('TikTok short link could not be resolved');
                current = new URL(location, current).toString();
                continue;
            }
            const finalUrl = new URL(response.url || current);
            await response.body?.cancel().catch(() => {});
            if (!response.ok || finalUrl.protocol !== 'https:' ||
                !isAllowedTikTokHost(finalUrl.hostname) ||
                !CANONICAL_VIDEO_PATH.test(finalUrl.pathname)) {
                throw new Error('TikTok did not resolve the short link to a public video');
            }
            return finalUrl.toString();
        }
    } finally {
        clearTimeout(timer);
    }
    throw new Error('TikTok short link could not be resolved');
}

function runMetadataExtractor(sourceUrl, outputPath, options = {}) {
    const python = options.pythonBinary || process.env.TIKTOK_TRANSCRIPT_PYTHON || '/opt/tiktok-transcript-venv/bin/python';
    const script = options.scriptPath || path.join(__dirname, 'tiktok_native.py');
    const timeoutMs = Math.max(1000, Math.min(90000, Number(options.timeoutMs) || 45000));
    return new Promise((resolve, reject) => {
        const child = spawn(python, [script, '--metadata', sourceUrl, outputPath], { stdio: ['ignore', 'ignore', 'pipe'] });
        let settled = false;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve();
        };
        let stderr = '';
        child.stderr.on('data', chunk => {
            if (stderr.length < 512) stderr += chunk.toString().slice(0, 512 - stderr.length);
        });
        child.once('error', () => finish(new Error('TikTok metadata process unavailable')));
        child.once('close', code => {
            if (code === 0) return finish();
            // tiktok_native.py emits only the exception class, never response bodies or signed URLs.
            const reason = stderr.trim().split(/\\r?\\n/)[0].replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80);
            finish(new Error(reason ? 'TikTok metadata extraction failed (' + reason + ')' : 'TikTok metadata extraction failed (exit ' + code + ')'));
        });
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish(new Error('TikTok metadata extraction timed out'));
        }, timeoutMs);
    });
}

function runOEmbedExtractor(sourceUrl, outputPath, options = {}) {
    const python = options.pythonBinary || process.env.TIKTOK_TRANSCRIPT_PYTHON || '/opt/tiktok-transcript-venv/bin/python';
    const script = options.scriptPath || path.join(__dirname, 'tiktok_native.py');
    const timeoutMs = Math.max(1000, Math.min(45000, Number(options.oembedTimeoutMs) || 30000));
    return new Promise((resolve, reject) => {
        const child = spawn(python, [script, '--oembed', sourceUrl, outputPath], { stdio: ['ignore', 'ignore', 'pipe'] });
        let settled = false;
        let stderr = '';
        const finish = error => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve();
        };
        child.stderr.on('data', chunk => {
            if (stderr.length < 256) stderr += chunk.toString().slice(0, 256 - stderr.length);
        });
        child.once('error', () => finish(new Error('TikTok oEmbed process unavailable')));
        child.once('close', code => {
            if (code === 0) return finish();
            const reason = stderr.trim().split(/\r?\n/)[0].replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60);
            finish(new Error(reason ? 'TikTok oEmbed failed (' + reason + ')' : 'TikTok oEmbed failed (exit ' + code + ')'));
        });
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish(new Error('TikTok oEmbed timed out'));
        }, timeoutMs);
    });
}

function creatorFromMetadata(raw, fallback = {}) {
    const author = raw.author || {};
    const authorStats = raw.author_stats || {};
    const handle = String(author.unique_id || fallback.id || '').replace(/^@/, '');
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(handle)) {
        throw new Error('TikTok video did not expose a valid public creator handle');
    }
    return {
        ...fallback,
        id: handle,
        url: 'https://www.tiktok.com/@' + encodeURIComponent(handle),
        title: author.nickname || fallback.title || handle,
        description: author.signature || fallback.description || '',
        thumbnail: author.avatar_url || fallback.thumbnail || '',
        subscribers: positiveNumber(authorStats.followers) || fallback.subscribers || null,
        following: positiveNumber(authorStats.following),
        likes: positiveNumber(authorStats.likes),
        videos: positiveNumber(authorStats.videos),
        verified: author.verified === true,
        platform: 'tiktok'
    };
}

function internalFromMetadata(raw) {
    const secUid = String(raw?.author?.sec_uid || raw?.author?.secUid || '').trim();
    return /^[A-Za-z0-9._-]{8,256}$/.test(secUid) ? { channelId: secUid } : {};
}

async function readVideoMetadata(sourceUrl, options = {}) {
    const canonicalUrl = await (options.resolveVideoUrl || resolveTikTokVideoUrl)(sourceUrl, options);
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-creator-'));
    const outputPath = path.join(directory, 'metadata.json');
    try {
        await (options.runExtractor || runMetadataExtractor)(canonicalUrl, outputPath, options);
        const raw = JSON.parse(await fs.readFile(outputPath, 'utf8'));
        return { raw, canonicalUrl };
    } finally {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

async function getTikTokCreatorFromOEmbed(sourceUrl, options = {}) {
    let payload;
    if (options.fetch) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(30000, Number(options.oembedTimeoutMs) || 25000)));
        try {
            const endpoint = new URL('https://www.tiktok.com/oembed');
            endpoint.searchParams.set('url', sourceUrl);
            const response = await options.fetch(endpoint.toString(), {
                method: 'GET',
                redirect: 'follow',
                signal: controller.signal,
                headers: { accept: 'application/json' }
            });
            if (!response.ok) throw new Error('TikTok oEmbed request failed (HTTP ' + response.status + ')');
            payload = await response.json();
        } finally {
            clearTimeout(timer);
        }
    } else {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-oembed-'));
        const outputPath = path.join(directory, 'oembed.json');
        try {
            await (options.runOEmbedExtractor || runOEmbedExtractor)(sourceUrl, outputPath, options);
            payload = JSON.parse(await fs.readFile(outputPath, 'utf8'));
        } finally {
            await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
        }
    }
    const authorUrl = new URL(String(payload.author_url || ''));
    const handleMatch = authorUrl.pathname.match(/^\/@([A-Za-z0-9._-]{1,64})\/?$/);
    if (authorUrl.protocol !== 'https:' || !isAllowedTikTokHost(authorUrl.hostname) || !handleMatch) {
        throw new Error('TikTok oEmbed returned an invalid author profile');
    }
    const handle = handleMatch[1];
    return {
        creator: {
            id: handle,
            url: 'https://www.tiktok.com/@' + encodeURIComponent(handle),
            title: String(payload.author_name || handle).slice(0, 200),
            description: '',
            thumbnail: '',
            subscribers: null,
            platform: 'tiktok'
        },
        video: {
            url: sourceUrl,
            title: String(payload.title || 'Vídeo de TikTok').slice(0, 300),
            views: 0,
            publishedAt: '',
            duration: 0,
            thumbnail: ''
        }
    };
}
async function getTikTokCreatorFromVideoUrl(sourceUrl, options = {}) {
    // oEmbed resuelve la autoría pública sin depender de la página HTML interna.
    // Si el feed falla, forceNative permite recuperar sec_uid para el extractor
    // tiktokuser:<sec_uid>; ese identificador nunca forma parte del perfil público.
    let oembedError;
    let canonicalUrl = '';
    if (options.forceNative !== true) {
        try {
            return await getTikTokCreatorFromOEmbed(sourceUrl, options);
        } catch (error) {
            oembedError = error;
        }
        try {
            canonicalUrl = await (options.resolveVideoUrl || resolveTikTokVideoUrl)(sourceUrl, options);
            return await getTikTokCreatorFromOEmbed(canonicalUrl, options);
        } catch (error) {
            oembedError = error;
        }
    }

    try {
        const resolvedUrl = canonicalUrl || await (options.resolveVideoUrl || resolveTikTokVideoUrl)(sourceUrl, options);
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-creator-'));
        const outputPath = path.join(directory, 'metadata.json');
        try {
            await (options.runExtractor || runMetadataExtractor)(resolvedUrl, outputPath, options);
            const raw = JSON.parse(await fs.readFile(outputPath, 'utf8'));
            return {
                creator: creatorFromMetadata(raw),
                internal: internalFromMetadata(raw),
                video: {
                    url: resolvedUrl,
                    title: String(raw.description || 'Vídeo de TikTok').slice(0, 300),
                    views: positiveNumber(raw.stats?.plays) || 0,
                    publishedAt: raw.create_time || '',
                    duration: positiveNumber(raw.video?.duration_seconds) || 0,
                    thumbnail: raw.video?.cover_url || ''
                }
            };
        } finally {
            await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
        }
    } catch (nativeError) {
        const error = new Error('TikTok no permitió identificar al autor con las fuentes públicas disponibles.');
        error.code = 'TIKTOK_AUTHOR_UNAVAILABLE';
        error.cause = nativeError || oembedError;
        throw error;
    }
}

function mergeTikTokVideoIntoEntries(entries, video) {
    if (!Array.isArray(entries) || !video?.url) return entries;
    let target;
    try {
        const parsed = new URL(video.url);
        if (!isTikTokVideoUrl(video.url)) return entries;
        target = parsed.hostname.toLowerCase() + parsed.pathname.replace(/\/+$/, '');
    } catch {
        return entries;
    }
    const index = entries.findIndex(entry => {
        try {
            if (!isTikTokVideoUrl(entry?.url)) return false;
            const parsed = new URL(entry.url);
            return parsed.hostname.toLowerCase() + parsed.pathname.replace(/\/+$/, '') === target;
        } catch {
            return false;
        }
    });
    if (index < 0) return entries;
    const next = entries.slice();
    const current = next[index];
    next[index] = {
        ...current,
        title: video.title && video.title !== 'Vídeo de TikTok' ? video.title : current.title,
        views: positiveNumber(video.views) || current.views,
        publishedAt: video.publishedAt || current.publishedAt,
        duration: positiveNumber(video.duration) || current.duration,
        thumbnail: video.thumbnail || current.thumbnail,
        url: current.url
    };
    return next;
}

async function enrichTikTokCreatorPage(data, options = {}) {
    if (!data || !data.creator || !Array.isArray(data.entries) || !data.entries.length) return data;
    const first = data.entries[0];
    if (!isTikTokVideoUrl(first.url)) return data;
    try {
        const { raw } = await readVideoMetadata(first.url, options);
        const creator = creatorFromMetadata(raw, data.creator);
        const entries = data.entries.slice();
        entries[0] = {
            ...first,
            title: first.title || raw.description || first.title,
            views: positiveNumber(raw.stats?.plays) || first.views,
            publishedAt: raw.create_time || first.publishedAt,
            duration: positiveNumber(raw.video?.duration_seconds) || first.duration,
            thumbnail: raw.video?.cover_url || first.thumbnail
        };
        return { ...data, creator, entries, source: data.source || 'yt-dlp-flat-playlist+tiktok-native-profile' };
    } catch {
        // Creator feed remains usable if TikTok's public video metadata is unavailable.
        return data;
    }
}

function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
}

module.exports = {
    enrichTikTokCreatorPage,
    getTikTokCreatorFromVideoUrl,
    isTikTokVideoUrl,
    mergeTikTokVideoIntoEntries,
    resolveTikTokVideoUrl
};
