'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
    enrichTikTokCreatorPage,
    getTikTokCreatorFromVideoUrl,
    isTikTokVideoUrl,
    mergeTikTokVideoIntoEntries,
    resolveTikTokVideoUrl
} = require('../transcription/tiktok_creator');

const page = () => ({
    creator: { title: 'old title', description: '', thumbnail: '', subscribers: null, platform: 'tiktok' },
    entries: [{ url: 'https://www.tiktok.com/@creator/video/123456789', title: '', views: null }]
});

const metadata = () => ({
    description: 'latest post',
    create_time: '2026-12-01T10:00:00+00:00',
    author: {
        unique_id: 'creator',
        nickname: 'Creator Name',
        verified: true,
        signature: 'Creator bio',
        avatar_url: 'https://p16.tiktokcdn.com/avatar.jpeg'
    },
    author_stats: { followers: 125000, following: 80, likes: 2400000, videos: 310 },
    stats: { plays: 75000 },
    video: { duration_seconds: 42, cover_url: 'https://p16.tiktokcdn.com/cover.jpeg' }
});

test('TikTok creator metadata recognizes canonical and supported short video URLs only', () => {
    assert.equal(isTikTokVideoUrl('https://www.tiktok.com/@creator/video/123456789'), true);
    assert.equal(isTikTokVideoUrl('https://vt.tiktok.com/ZSG1kJyxA/'), true);
    assert.equal(isTikTokVideoUrl('https://vm.tiktok.com/ZMabc123/'), true);
    assert.equal(isTikTokVideoUrl('https://example.com/@creator/video/123456789'), false);
    assert.equal(isTikTokVideoUrl('https://www.tiktok.com/@creator'), false);
    assert.equal(isTikTokVideoUrl('http://vt.tiktok.com/ZSG1kJyxA/'), false);
    assert.equal(isTikTokVideoUrl('https://vt.tiktok.com.evil.example/abc'), false);
});

test('short TikTok links resolve only to canonical TikTok video URLs', async () => {
    const calls = [];
    const fetch = async (url) => {
        calls.push(url);
        if (calls.length === 1) {
            return {
                status: 302,
                headers: { get: name => name.toLowerCase() === 'location' ? 'https://www.tiktok.com/@creator/video/123456789' : null },
                body: { cancel: async () => {} }
            };
        }
        return {
            status: 200,
            ok: true,
            url: 'https://www.tiktok.com/@creator/video/123456789',
            headers: { get: () => null },
            body: { cancel: async () => {} }
        };
    };
    const result = await resolveTikTokVideoUrl('https://vt.tiktok.com/ZSG1kJyxA/', { fetch });
    assert.equal(result, 'https://www.tiktok.com/@creator/video/123456789');
    assert.equal(calls.length, 2);
});

test('short-link redirects to other hosts are rejected', async () => {
    const fetch = async () => ({
        status: 302,
        headers: { get: () => 'https://example.com/redirect' },
        body: { cancel: async () => {} }
    });
    await assert.rejects(
        resolveTikTokVideoUrl('https://vt.tiktok.com/ZSG1kJyxA/', { fetch }),
        /outside TikTok/
    );
});

test('video URL identifies the author independently from the creator feed', async () => {
    const result = await getTikTokCreatorFromVideoUrl('https://vt.tiktok.com/ZSG1kJyxA/', {
        fetch: async () => ({ ok: false, status: 503 }),
        resolveVideoUrl: async () => 'https://www.tiktok.com/@creator/video/123456789',
        runExtractor: async (_url, outputPath) => fs.writeFile(outputPath, JSON.stringify(metadata()))
    });
    assert.equal(result.creator.title, 'Creator Name');
    assert.equal(result.creator.id, 'creator');
    assert.equal(result.creator.url, 'https://www.tiktok.com/@creator');
    assert.equal(result.creator.description, 'Creator bio');
    assert.equal(result.creator.subscribers, 125000);
    assert.equal(result.creator.following, 80);
    assert.equal(result.creator.likes, 2400000);
    assert.equal(result.creator.videos, 310);
    assert.equal(result.creator.verified, true);
    assert.equal(result.video.views, 75000);
    assert.equal(result.video.duration, 42);
});

test('TikTok oEmbed identifies the creator when native page metadata is blocked', async () => {
    let requestedUrl = '';
    const result = await getTikTokCreatorFromVideoUrl('https://vt.tiktok.com/ZSG1kJyxA/', {
        fetch: async url => {
            requestedUrl = url;
            return {
                ok: true,
                json: async () => ({
                    author_name: 'Creator Name',
                    author_url: 'https://www.tiktok.com/@creator',
                    title: 'Public video title',
                    thumbnail_url: 'https://p16.tiktokcdn.com/video-cover.jpeg'
                })
            };
        },
        resolveVideoUrl: async () => { throw new Error('native fallback must not run'); }
    });
    assert.match(requestedUrl, /^https:\/\/www\.tiktok\.com\/oembed\?/);
    assert.equal(result.creator.id, 'creator');
    assert.equal(result.creator.title, 'Creator Name');
    assert.equal(result.creator.url, 'https://www.tiktok.com/@creator');
    assert.equal(result.creator.platform, 'tiktok');
    assert.equal(result.creator.subscribers, null);
    assert.equal(result.video.title, 'Public video title');
});

test('TikTok short links retry oEmbed with the resolved canonical video URL', async () => {
    const requested = [];
    const result = await getTikTokCreatorFromVideoUrl('https://vt.tiktok.com/ZSG1kJyxA/', {
        fetch: async url => {
            requested.push(new URL(url).searchParams.get('url'));
            if (requested.length === 1) return { ok: false, status: 400 };
            return {
                ok: true,
                json: async () => ({
                    author_name: 'Resolved Creator',
                    author_url: 'https://www.tiktok.com/@resolved_creator',
                    title: 'Resolved public video'
                })
            };
        },
        resolveVideoUrl: async () => 'https://www.tiktok.com/@resolved_creator/video/123456789',
        runExtractor: async () => { throw new Error('native extractor must not run'); }
    });
    assert.deepEqual(requested, [
        'https://vt.tiktok.com/ZSG1kJyxA/',
        'https://www.tiktok.com/@resolved_creator/video/123456789'
    ]);
    assert.equal(result.creator.id, 'resolved_creator');
    assert.equal(result.creator.url, 'https://www.tiktok.com/@resolved_creator');
});

test('native TikTok metadata keeps sec_uid internal for the profile-feed fallback', async () => {
    const raw = metadata();
    raw.author.sec_uid = 'MS4wLjABAAAA_test_sec_uid_123456';
    const result = await getTikTokCreatorFromVideoUrl('https://vt.tiktok.com/ZSGFawrxh/', {
        forceNative: true,
        fetch: async () => { throw new Error('forceNative must not call oEmbed'); },
        resolveVideoUrl: async () => 'https://www.tiktok.com/@creator/video/123456789',
        runExtractor: async (_url, outputPath) => fs.writeFile(outputPath, JSON.stringify(raw))
    });
    assert.equal(result.creator.id, 'creator');
    assert.equal(result.internal.channelId, raw.author.sec_uid);
    assert.equal(result.creator.channelId, undefined);
    assert.equal(result.creator.sec_uid, undefined);
});

test('creator page is enriched with author profile and audience statistics', async () => {
    const result = await enrichTikTokCreatorPage(page(), {
        resolveVideoUrl: async url => url,
        runExtractor: async (_url, outputPath) => fs.writeFile(outputPath, JSON.stringify(metadata()))
    });
    assert.equal(result.creator.title, 'Creator Name');
    assert.equal(result.creator.id, 'creator');
    assert.equal(result.creator.description, 'Creator bio');
    assert.equal(result.creator.subscribers, 125000);
    assert.equal(result.creator.following, 80);
    assert.equal(result.creator.likes, 2400000);
    assert.equal(result.creator.videos, 310);
    assert.equal(result.creator.verified, true);
    assert.equal(result.entries[0].views, 75000);
    assert.equal(result.entries[0].duration, 42);
    assert.equal(result.entries[0].thumbnail, 'https://p16.tiktokcdn.com/cover.jpeg');
});

test('video metadata updates only the matching creator feed entry, not the first entry', () => {
    const entries = [
        { url: 'https://www.tiktok.com/@creator/video/111111111', title: 'First post', views: 10 },
        { url: 'https://www.tiktok.com/@creator/video/123456789?is_from_webapp=1', title: 'Target post', views: 20 }
    ];
    const result = mergeTikTokVideoIntoEntries(entries, {
        url: 'https://www.tiktok.com/@creator/video/123456789',
        title: 'Target metadata',
        views: 75000,
        publishedAt: '2026-12-01T10:00:00+00:00',
        duration: 42,
        thumbnail: 'https://p16.tiktokcdn.com/cover.jpeg'
    });
    assert.equal(result[0].title, 'First post');
    assert.equal(result[0].views, 10);
    assert.equal(result[1].title, 'Target metadata');
    assert.equal(result[1].views, 75000);
    assert.equal(result[1].duration, 42);
    assert.equal(result[1].url, entries[1].url);
});

test('video metadata does not modify any feed entry when the video is absent', () => {
    const entries = [
        { url: 'https://www.tiktok.com/@creator/video/111111111', title: 'First post', views: 10 },
        { url: 'https://www.tiktok.com/@creator/video/222222222', title: 'Second post', views: 20 }
    ];
    const result = mergeTikTokVideoIntoEntries(entries, {
        url: 'https://www.tiktok.com/@creator/video/123456789',
        title: 'Input video',
        views: 75000
    });
    assert.strictEqual(result, entries);
});

test('profile enrichment failure preserves the existing creator feed', async () => {
    const data = page();
    const result = await enrichTikTokCreatorPage(data, {
        resolveVideoUrl: async url => url,
        runExtractor: async () => { throw new Error('TikTok unavailable'); }
    });
    assert.deepEqual(result, data);
});

test('non-TikTok or missing feed data does not invoke the metadata extractor', async () => {
    let called = false;
    const data = page();
    data.entries[0].url = 'https://example.com/video/123';
    const result = await enrichTikTokCreatorPage(data, { runExtractor: async () => { called = true; } });
    assert.equal(result, data);
    assert.equal(called, false);
});

test('TikTok creator UI keeps the source video URL for creator lookup and retries', async () => {
    const frontend = await fs.readFile(path.join(__dirname, '..', 'public', 'creator-feed.js'), 'utf8');
    assert.match(frontend, /const creatorLookupUrl = data\.platform === 'tiktok'\s*\?\s*fallbackUrl/);
    assert.match(frontend, /url: state\.platform === 'tiktok' && state\.sourceUrl \? state\.sourceUrl : state\.url/);
    assert.match(frontend, /if \(state\.platform !== 'tiktok' && data\.creator && data\.creator\.url\)/);
});

test('media analysis UI does not abort TikTok extraction after a short wait', async () => {
    const frontend = await fs.readFile(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(frontend, /setTimeout\(\(\) => controller\.abort\(\), 150000\)/);
});
