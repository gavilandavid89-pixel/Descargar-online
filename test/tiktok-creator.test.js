'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { enrichTikTokCreatorPage, isTikTokVideoUrl } = require('../transcription/tiktok_creator');

const page = () => ({
    creator: { title: 'old title', description: '', thumbnail: '', subscribers: null, platform: 'tiktok' },
    entries: [{ url: 'https://www.tiktok.com/@creator/video/123456789', title: '', views: null }]
});

test('TikTok creator metadata accepts only canonical public video URLs', () => {
    assert.equal(isTikTokVideoUrl('https://www.tiktok.com/@creator/video/123456789'), true);
    assert.equal(isTikTokVideoUrl('https://example.com/@creator/video/123456789'), false);
    assert.equal(isTikTokVideoUrl('https://www.tiktok.com/@creator'), false);
    assert.equal(isTikTokVideoUrl('http://www.tiktok.com/@creator/video/123456789'), false);
});

test('creator page is enriched with author profile and audience statistics', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tiktok-creator-test-'));
    try {
        const data = page();
        const result = await enrichTikTokCreatorPage(data, {
            runExtractor: async (_url, outputPath) => fs.writeFile(outputPath, JSON.stringify({
                description: 'latest post',
                create_time: '2026-12-01T10:00:00+00:00',
                author: { unique_id: 'creator', nickname: 'Creator Name', verified: true, signature: 'Creator bio', avatar_url: 'https://p16.tiktokcdn.com/avatar.jpeg' },
                author_stats: { followers: 125000, following: 80, likes: 2400000, videos: 310 },
                stats: { plays: 75000 },
                video: { duration_seconds: 42, cover_url: 'https://p16.tiktokcdn.com/cover.jpeg' }
            }))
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
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('profile enrichment failure preserves the existing creator feed', async () => {
    const data = page();
    const result = await enrichTikTokCreatorPage(data, {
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

// CI regression coverage for TikTok creator metadata enrichment.
