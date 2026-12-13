'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeAlternativeVideoFormats } = require('../format-provider-merge');
test('keeps provider formats independent and labels alternative yt-dlp choices', () => {
    const provider = [{ formatId: 'gendownload-1', width: 1080, height: 1920, fps: 30, ext: 'mp4', vcodec: 'h264', acodec: 'aac' }];
    const alternatives = [
        { formatId: '137', width: 1080, height: 1920, fps: 30, ext: 'mp4', vcodec: 'av1', acodec: '', hasAudio: false },
        { formatId: '399', width: 1080, height: 1920, fps: 60, ext: 'mp4', vcodec: 'av1', acodec: '', hasAudio: false }
    ];
    const merged = mergeAlternativeVideoFormats(provider, alternatives);
    assert.equal(merged.length, 3);
    assert.equal(merged[0].formatId, 'gendownload-1');
    assert.equal(merged[0].sourceLabel, undefined);
    assert.equal(merged[1].sourceLabel, 'yt-dlp');
    assert.equal(merged[2].fps, 60);
});
test('removes only exact technical duplicates, not variants at the same resolution', () => {
    const primary = [{ formatId: 'gendownload-1', width: 1920, height: 1080, fps: 30, ext: 'mp4', vcodec: 'h264', acodec: 'aac' }];
    const alternatives = [
        { formatId: '137', width: 1920, height: 1080, fps: 30, ext: 'mp4', vcodec: 'h264', acodec: 'aac' },
        { formatId: '299', width: 1920, height: 1080, fps: 60, ext: 'mp4', vcodec: 'h264', acodec: '' }
    ];
    const merged = mergeAlternativeVideoFormats(primary, alternatives);
    assert.equal(merged.length, 2);
    assert.equal(merged[1].formatId, '299');
});
test('does not mutate provider arrays and tolerates missing alternatives', () => {
    const primary = [{ formatId: 'a', height: 720 }];
    const merged = mergeAlternativeVideoFormats(primary, null);
    assert.notEqual(merged, primary);
    assert.deepEqual(primary, [{ formatId: 'a', height: 720 }]);
    assert.deepEqual(merged, primary);
});
