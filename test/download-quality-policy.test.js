'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getQualityHeight, getQualityCategory, getQualityLabel, isNullQualityVideoFormat, isUnverifiedAudioVideoFormat, isUnclassifiedQualityFormat, isAdvertisableVideoFormat, getSelectableVideoFormats, selectExactVideoFormat, selectQualityCategories, isFormatInQualityCategory } = require('../download-quality-policy');
const muxed = (formatId, height, extra = {}) => ({
    formatId, height, width: Math.round(height * 16 / 9),
    hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: height * 3, ...extra
});

test('only verified formats with video and embedded audio are advertisable', () => {
    assert.equal(isAdvertisableVideoFormat(muxed('muxed', 720)), true);
    assert.equal(isAdvertisableVideoFormat(muxed('silent', 720, { hasAudio: false, acodec: 'none' })), false);
    assert.equal(isAdvertisableVideoFormat(muxed('contradictory-audio', 720, { hasAudio: true, acodec: 'none' })), false);
    assert.equal(isAdvertisableVideoFormat(muxed('unknown-audio', 720, { hasAudio: null, acodec: null })), false);
    assert.equal(isAdvertisableVideoFormat(muxed('separate-audio', 720, { hasAudio: false, canCombineAudio: true })), false);
    assert.equal(isAdvertisableVideoFormat(muxed('unverified', 720, { qualityUnverified: true })), false);
    assert.equal(isAdvertisableVideoFormat(muxed('no-video', 720, { vcodec: 'none' })), false);
});
test('uses the short edge for portrait and landscape quality tiers', () => {
    assert.equal(getQualityHeight({ width: 720, height: 1280 }), 720);
    assert.equal(getQualityHeight({ width: 1920, height: 1080 }), 1080);
});
test('each label selects its highest verified resolution across the complete range', () => {
    const options = selectQualityCategories([
        muxed('standard-480', 480), muxed('standard-600', 600),
        muxed('hd-1080', 1080), muxed('hd-1260', 1260), muxed('2k-1440', 1440)
    ]);
    assert.equal(options.standard.formatId, 'standard-600');
    assert.equal(options.standard.expanded, false);
    assert.equal(options.hd.formatId, 'hd-1260');
    assert.equal(options.hd.expanded, false);
    assert.equal(options.twoK.formatId, '2k-1440');
});
test('full label ranges are used without hidden preferred subranges', () => {
    const options = selectQualityCategories([
        muxed('standard-600', 600), muxed('hd-1260', 1260), muxed('2k-1440', 1440)
    ]);
    assert.equal(options.standard.formatId, 'standard-600');
    assert.equal(options.standard.expanded, false);
    assert.equal(options.hd.formatId, 'hd-1260');
    assert.equal(options.hd.expanded, false);
    assert.equal(options.twoK.formatId, '2k-1440');
});
test('maps 700p into HD and higher muxed gaps into the nearest expanded tier', () => {
    const options = selectQualityCategories([
        muxed('below-standard', 120), muxed('gap-700', 700),
        muxed('too-low-for-hd', 600), muxed('2k', 1440)
    ]);
    assert.equal(options.standard.formatId, 'too-low-for-hd');
    assert.equal(options.standard.expanded, false);
    assert.equal(options.hd.formatId, 'gap-700');
    assert.equal(options.hd.expanded, false);
    assert.equal(options.twoK.formatId, '2k');
    const gap700 = selectQualityCategories([muxed('muxed-700', 700)]);
    assert.equal(gap700.hd.formatId, 'muxed-700');
    assert.equal(gap700.hd.expanded, false);
    const gap1300 = selectQualityCategories([muxed('muxed-1300', 1300)]);
    assert.equal(gap1300.hd.formatId, 'muxed-1300');
    assert.equal(gap1300.hd.expanded, false);
});
test('chooses the highest combined format inside each category', () => {
    const options = selectQualityCategories([
        muxed('standard-360', 360), muxed('standard-480', 480),
        muxed('hd-720', 720), muxed('hd-1080', 1080)
    ]);
    assert.equal(options.standard.formatId, 'standard-480');
    assert.equal(options.hd.formatId, 'hd-1080');
});
test('one format is never assigned to two options', () => {
    const options = selectQualityCategories([muxed('only-600', 600)]);
    assert.deepEqual(Object.values(options).map(format => format.formatId), ['only-600']);
});
test('a selected exact format remains valid even if a newer extraction changes the winner', () => {
    const previouslySelected = muxed('hd-main-1080', 1080);
    const newlyAvailableWinner = muxed('hd-better-1260', 1260);
    const categories = selectQualityCategories([previouslySelected, newlyAvailableWinner]);
    assert.equal(categories.hd.formatId, 'hd-better-1260');
    assert.equal(isFormatInQualityCategory(previouslySelected, 'hd'), true);
    assert.equal(isFormatInQualityCategory(previouslySelected, 'standard'), false);
    assert.equal(isFormatInQualityCategory(previouslySelected, 'twoK'), false);
    assert.equal(
        selectExactVideoFormat([previouslySelected, newlyAvailableWinner], 1080, 'hd-main-1080').formatId,
        'hd-main-1080'
    );
});

test('exact category membership includes expanded muxed ranges without overlap', () => {
    assert.equal(isFormatInQualityCategory(muxed('gap-700', 700), 'standard'), false);
    assert.equal(isFormatInQualityCategory(muxed('gap-700', 700), 'hd'), true);
    assert.equal(isFormatInQualityCategory(muxed('gap-1300', 1300), 'hd'), true);
    assert.equal(isFormatInQualityCategory(muxed('gap-1300', 1300), 'twoK'), false);
    assert.equal(isFormatInQualityCategory(muxed('2k-1440', 1440), 'twoK'), true);
});

test('platform tie-breaks respect provider behavior without changing the resolution tier', () => {
    const tiktok = selectQualityCategories([
        muxed('tt-provider-first', 720, { providerIndex: 2, bitrateKbps: 9000 }),
        muxed('tt-provider-later', 720, { providerIndex: 7, bitrateKbps: 1000 })
    ], undefined, 'tiktok');
    assert.equal(tiktok.hd.formatId, 'tt-provider-first');

    const facebook = selectQualityCategories([
        muxed('fb-first', 1080, { providerIndex: 1, bitrateKbps: 9000 }),
        muxed('fb-provider-later', 1080, { providerIndex: 6, bitrateKbps: 1000 })
    ], undefined, 'facebook');
    assert.equal(facebook.hd.formatId, 'fb-first');

    const instagram = selectQualityCategories([
        muxed('ig-lower-video-rate', 1080, { providerIndex: 8, videoBitrateKbps: 1200 }),
        muxed('ig-higher-video-rate', 1080, { providerIndex: 2, videoBitrateKbps: 3200 })
    ], undefined, 'instagram');
    assert.equal(instagram.hd.formatId, 'ig-higher-video-rate');
});

test('all configured platform tie-break rules are applied only within the same resolution', () => {
    const providerOrderPlatforms = ['tiktok', 'youtube', 'facebook', 'x', 'xhamster', 'pornhub', 'xvideos', 'redgifs', 'adult_extra'];
    for (const platform of providerOrderPlatforms) {
        const options = selectQualityCategories([
            muxed(platform + '-first', 1080, { providerIndex: 1, bitrateKbps: 1000 }),
            muxed(platform + '-later', 1080, { providerIndex: 2, bitrateKbps: 9000 })
        ], undefined, platform);
        assert.equal(options.hd.formatId, platform + '-first', platform);
    }
    for (const platform of ['douyin', 'reddit', 'generic', 'unknown-platform']) {
        const options = selectQualityCategories([
            muxed(platform + '-low', 1080, { providerIndex: 1, bitrateKbps: 1000 }),
            muxed(platform + '-high', 1080, { providerIndex: 2, bitrateKbps: 9000 })
        ], undefined, platform);
        assert.equal(options.hd.formatId, platform + '-high', platform);
    }
    const higherResolution = selectQualityCategories([
        muxed('provider-first-lower', 720, { providerIndex: 1, bitrateKbps: 9000 }),
        muxed('provider-later-higher', 1080, { providerIndex: 2, bitrateKbps: 1000 })
    ], undefined, 'tiktok');
    assert.equal(higherResolution.hd.formatId, 'provider-later-higher');
});

test('provider-order tie-break also applies to exact format selection', () => {
    const formats = [
        muxed('provider-first', 1080, { providerIndex: 1, bitrateKbps: 8000 }),
        muxed('provider-last', 1080, { providerIndex: 5, bitrateKbps: 1000 })
    ];
    assert.equal(selectExactVideoFormat(formats, 1080, '', 'tiktok').formatId, 'provider-first');
});

test('exact selection rejects separate tracks and never silently downgrades', () => {
    const formats = [
        muxed('muxed-720', 720),
        muxed('silent-1080', 1080, { hasAudio: false, acodec: 'none' })
    ];
    assert.equal(selectExactVideoFormat(formats, 720, 'muxed-720').formatId, 'muxed-720');
    assert.throws(() => selectExactVideoFormat(formats, 1080, 'silent-1080'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE');
    assert.throws(() => selectExactVideoFormat(formats, 1080),
        error => error.code === 'EXACT_QUALITY_UNAVAILABLE');
});

test('expands HD through 1439p and includes 4K in the Ultra category', () => {
    const expanded = selectQualityCategories([muxed('gap-1300', 1300)]);
    assert.equal(expanded.hd.formatId, 'gap-1300');
    assert.equal(expanded.hd.expanded, false);
    assert.equal(expanded.twoK, undefined);
    const ultra = selectQualityCategories([muxed('1440', 1440), muxed('2160', 2160), muxed('4320', 4320)]);
    assert.equal(ultra.twoK.formatId, '4320');
    assert.equal(ultra.twoK.qualityHeight, 4320);
});

test('does not expose a lower option while a higher candidate in that category is unresolved', () => {
    const lower = muxed('standard-360', 360);
    const unresolvedHigher = {
        formatId: 'gendownload-7', height: 0, providerReportedHeight: 480,
        qualityUnverified: true, hasAudio: null
    };
    const blocked = selectQualityCategories([lower], [lower, unresolvedHigher]);
    assert.equal(blocked.standard, undefined);

    const unresolvedLower = {
        ...unresolvedHigher, formatId: 'gendownload-8', providerReportedHeight: 240
    };
    const allowed = selectQualityCategories([lower], [lower, unresolvedLower]);
    assert.equal(allowed.standard.formatId, 'standard-360');
});

test('does not publish a winner while an unresolved format could beat it', () => {
    const winner = muxed('standard-600', 600);
    const unresolvedHigher = {
        formatId: 'gendownload-9', height: 0, providerReportedHeight: 650,
        qualityUnverified: true, hasAudio: null
    };
    const options = selectQualityCategories([winner], [winner, unresolvedHigher]);
    assert.equal(options.standard, undefined);
});

test('a known video-only higher format does not block a lower combined format', () => {
    const combined = muxed('standard-360', 360);
    const silent = muxed('silent-480', 480, { hasAudio: false, acodec: 'none' });
    const options = selectQualityCategories([combined], [combined, silent]);
    assert.equal(options.standard.formatId, 'standard-360');
});


test('uses separate audio/video tracks only as a global last resort', () => {
    const splitStandard = muxed('split-standard-480', 480, {
        hasAudio: false, acodec: 'none', canCombineAudio: true
    });
    const splitHd = muxed('split-hd-1080', 1080, {
        hasAudio: false, acodec: 'none', canCombineAudio: true
    });
    const onlyStandard = selectQualityCategories([splitStandard]);
    assert.equal(selectExactVideoFormat([splitStandard], 480, 'split-standard-480').formatId, 'split-standard-480');
    assert.deepEqual(Object.keys(onlyStandard), ['standard']);
    assert.equal(onlyStandard.standard.formatId, 'split-standard-480');

    const onlyHd = selectQualityCategories([splitHd]);
    assert.deepEqual(Object.keys(onlyHd), ['hd']);
    assert.equal(onlyHd.hd.formatId, 'split-hd-1080');

    const muxedStandard = muxed('muxed-standard-480', 480);
    const noMergeWhenAnyMuxedExists = selectQualityCategories([muxedStandard, splitHd]);
    assert.deepEqual(Object.keys(noMergeWhenAnyMuxedExists), ['standard']);
    assert.equal(noMergeWhenAnyMuxedExists.standard.formatId, 'muxed-standard-480');
    assert.throws(() => selectExactVideoFormat([muxedStandard, splitHd], 1080, 'split-hd-1080'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE');
});

test('a muxed 700p file fills HD instead of triggering a split-track merge', () => {
    const outsideAllLabels = muxed('muxed-700', 700);
    const splitStandard = muxed('split-standard-480', 480, {
        hasAudio: false, acodec: 'none', canCombineAudio: true
    });
    assert.deepEqual(getSelectableVideoFormats([outsideAllLabels, splitStandard]).map(item => item.formatId), ['muxed-700']);
    const options = selectQualityCategories([outsideAllLabels, splitStandard]);
    assert.equal(options.hd.formatId, 'muxed-700');
    assert.equal(options.hd.expanded, false);
});

test('last-resort merge requires an explicitly available separate audio track', () => {
    const silent = muxed('silent-720', 720, {
        hasAudio: false, acodec: 'none', canCombineAudio: false
    });
    const unknown = muxed('unknown-audio-720', 720, {
        hasAudio: null, acodec: null, canCombineAudio: true
    });
    assert.deepEqual(selectQualityCategories([silent, unknown]), {});
    assert.throws(() => selectExactVideoFormat([silent, unknown], 720, 'silent-720'),
        error => error.code === 'SELECTED_FORMAT_UNAVAILABLE');
});


test('a single reported dimension is enough to classify quality without inventing the missing side', () => {
    assert.equal(getQualityHeight({ width: 720, height: 0 }), 0);
    assert.equal(getQualityHeight({ width: 0, height: 480 }), 480);
    assert.equal(getQualityHeight({ width: 720, height: 1280 }), 720);
    assert.equal(getQualityCategory({ width: 720, height: 0 }), 'standard');
});

test('text-only SD, HD, Full HD, 2K and 4K labels reuse existing category keys', () => {
    const sd = { formatId: 'sd', qualityUnverified: true, quality: 'SD', hasAudio: true, vcodec: 'h264', acodec: 'aac' };
    const hd = { formatId: 'hd', qualityUnverified: true, quality: 'HD', hasAudio: true, vcodec: 'h264', acodec: 'aac' };
    const fullHd = { formatId: 'fhd', qualityUnverified: true, quality: 'Full HD', hasAudio: true, vcodec: 'h264', acodec: 'aac' };
    const twoK = { formatId: '2k', qualityUnverified: true, quality: '2K', hasAudio: true, vcodec: 'h264', acodec: 'aac' };
    const fourK = { formatId: '4k', qualityUnverified: true, quality: '4K', hasAudio: true, vcodec: 'h264', acodec: 'aac' };
    assert.equal(getQualityCategory(sd), 'standard');
    assert.equal(getQualityCategory(hd), 'hd');
    assert.equal(getQualityCategory(fullHd), 'hd');
    assert.equal(getQualityCategory(twoK), 'twoK');
    assert.equal(getQualityCategory(fourK), 'twoK');
    const options = selectQualityCategories([sd, hd, fullHd, twoK, fourK]);
    assert.equal(options.standard.formatId, 'sd');
    assert.equal(options.hd.formatId, 'fhd');
    assert.equal(options.hd.qualityLabel, 'Full HD');
    assert.equal(options.twoK.formatId, '4k');
    assert.equal(options.twoK.qualityLabel, '4K');
    assert.equal(Object.keys(options).filter(key => key === 'hd').length, 1);
});

test('NULL is selectable only when video is linked but all quality metadata is absent', () => {
    const unknown = {
        formatId: 'gendownload-99', type: 'video', height: 0, width: 0,
        quality: '0p', bitrateKbps: 0, hasAudio: null, qualityUnverified: true
    };
    assert.equal(isNullQualityVideoFormat(unknown), true);
    const ytDlpUnknown = {
        formatId: 'yt-null-18', ext: 'mp4', videoEvidenceVerified: true,
        vcodec: 'unknown', hasAudio: null
    };
    assert.equal(isNullQualityVideoFormat(ytDlpUnknown), true);
    assert.ok(getSelectableVideoFormats([ytDlpUnknown]).some(format => format.formatId === 'yt-null-18'));
    const options = selectQualityCategories([unknown]);
    assert.equal(options.null.formatId, 'gendownload-99');
    assert.equal(options.null.qualityLabel, 'NULL');
    assert.equal(isFormatInQualityCategory(unknown, 'null', [unknown]), true);
    assert.equal(selectExactVideoFormat([unknown], 0, 'gendownload-99').formatId, 'gendownload-99');
    assert.equal(isNullQualityVideoFormat({ ...unknown, width: 720 }), false);
    assert.equal(isNullQualityVideoFormat({ ...unknown, bitrateKbps: 450 }), false);
    assert.equal(isNullQualityVideoFormat({ ...unknown, quality: 'HD' }), false);
    assert.equal(isNullQualityVideoFormat({ ...unknown, hasAudio: false, acodec: 'none' }), false);
    assert.equal(isNullQualityVideoFormat({ ...unknown, canCombineAudio: true }), false);
    const unknownAudio = {
        formatId: 'gendownload-100', quality: 'Full HD', qualityUnverified: true,
        hasAudio: null, canCombineAudio: false, vcodec: 'h264'
    };
    assert.equal(isUnverifiedAudioVideoFormat(unknownAudio), true);
    assert.ok(getSelectableVideoFormats([unknownAudio]).some(format => format.formatId === 'gendownload-100'));
});

test('muxed unknown-quality formats are not blocked by an unrelated separate audio track', () => {
    const standard = muxed('standard-576', 576);
    const hd = muxed('hd-720', 720);
    const download = {
        formatId: 'download', width: 0, height: 0,
        videoEvidenceVerified: true, vcodec: 'h264', acodec: 'aac',
        hasAudio: true, canCombineAudio: true
    };
    const formats = [standard, hd, download];
    assert.equal(isAdvertisableVideoFormat(download), false);
    assert.equal(isUnclassifiedQualityFormat(download), true);
    assert.ok(getSelectableVideoFormats(formats).some(format => format.formatId === 'download'));
    const options = selectQualityCategories(formats, formats);
    assert.equal(options.standard.formatId, 'standard-576');
    assert.equal(options.hd.formatId, 'hd-720');
    assert.equal(options.unverified.formatId, 'download');

    const splitOnly = {
        ...download, formatId: 'split-only', hasAudio: false, acodec: 'none'
    };
    assert.equal(isUnclassifiedQualityFormat(splitOnly), false);
    assert.equal(getSelectableVideoFormats([splitOnly]).some(format => format.formatId === 'split-only'), false);
});
test('partial quality metadata is unverified, not NULL', () => {
    const bitrateOnly = {
        formatId: 'yt-bitrate-only', videoEvidenceVerified: true, vcodec: 'h264',
        hasAudio: true, bitrateKbps: 650, height: 0, width: 0
    };
    assert.equal(isNullQualityVideoFormat(bitrateOnly), false);
    assert.equal(isUnclassifiedQualityFormat(bitrateOnly), true);
    const options = selectQualityCategories([bitrateOnly]);
    assert.equal(options.unverified.formatId, 'yt-bitrate-only');
    assert.equal(options.unverified.qualityLabel, 'Calidad no verificada');
    assert.equal(isFormatInQualityCategory(bitrateOnly, 'unverified', [bitrateOnly]), true);
});

test('real dimensions outrank contradictory textual quality labels', () => {
    const contradictory = { formatId: 'real-hd', width: 1920, height: 1080, quality: 'SD', hasAudio: true, vcodec: 'h264', acodec: 'aac' };
    assert.equal(getQualityCategory(contradictory), 'hd');
    assert.equal(getQualityLabel(contradictory), 'Full HD');
});

test('single dimensions produce honest SD HD Full HD 2K and 4K labels', () => {
    assert.equal(getQualityLabel({ width: 640, height: 480 }), 'SD');
    assert.equal(getQualityLabel({ width: 1280, height: 720 }), 'HD');
    assert.equal(getQualityLabel({ width: 1920, height: 1080 }), 'Full HD');
    assert.equal(getQualityLabel({ width: 2560, height: 1440 }), '2K');
    assert.equal(getQualityLabel({ width: 3840, height: 2160 }), '4K');
    assert.equal(getQualityLabel({ width: 1280, height: 0 }), 'HD');
    assert.equal(getQualityLabel({ width: 1920, height: 0 }), 'Full HD');
    assert.equal(getQualityLabel({ width: 2560, height: 0 }), '2K');
    assert.equal(getQualityLabel({ width: 3840, height: 0 }), '4K');
    assert.equal(getQualityLabel({ width: 720, height: 0 }), 'SD');
    assert.equal(getQualityLabel({ width: 1080, height: 0 }), 'HD');
    assert.equal(getQualityCategory({ width: 1080, height: 0 }), 'hd');
    assert.equal(getQualityLabel({ width: 100, height: 0 }), 'Calidad no verificada');
    assert.equal(getQualityLabel({ quality: '480p' }), 'SD');
    assert.equal(getQualityLabel({ quality: '720p' }), 'HD');
    assert.equal(getQualityLabel({ quality: '1080p' }), 'Full HD');
    assert.equal(getQualityLabel({ quality: '1440p' }), '2K');
    assert.equal(getQualityLabel({ quality: '2160p' }), '4K');
});

test('numeric text-only resolution labels are ordered by their actual declared tier', () => {
    const options = selectQualityCategories([
        { formatId: 'hd-720p', quality: '720p', qualityUnverified: true, hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: 9000 },
        { formatId: 'fullhd-1080p', quality: '1080p', qualityUnverified: true, hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: 1000 },
        { formatId: '2k-1440p', quality: '1440p', qualityUnverified: true, hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: 9000 },
        { formatId: '4k-2160p', quality: '2160p', qualityUnverified: true, hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: 1000 }
    ]);
    assert.equal(options.hd.formatId, 'fullhd-1080p');
    assert.equal(options.hd.qualityLabel, 'Full HD');
    assert.equal(options.twoK.formatId, '4k-2160p');
    assert.equal(options.twoK.qualityLabel, '4K');
});

test('numeric and dimension-only labels map consistently to Standard, HD and Ultra categories', () => {
    const samples = [
        ['144p', 'standard', 'SD'],
        ['540p', 'standard', 'SD'],
        ['960p', 'hd', 'HD'],
        ['1080p', 'hd', 'Full HD'],
        ['1280x720', 'hd', 'HD'],
        ['1440p', 'twoK', '2K'],
        ['2160p', 'twoK', '4K'],
        ['1080p60', 'hd', 'Full HD']
    ];
    for (const [quality, category, label] of samples) {
        const format = { formatId: quality, quality, hasAudio: true, vcodec: 'h264', acodec: 'aac' };
        assert.equal(getQualityCategory(format), category, quality);
        assert.equal(getQualityLabel(format), label, quality);
    }
});

test('format_note participates in quality sorting when the primary label is uninformative', () => {
    const options = selectQualityCategories([
        { formatId: '720p-low', quality: '720p', hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: 9000 },
        { formatId: '1080p-note', quality: 'unknown', format_note: '1080p', hasAudio: true, vcodec: 'h264', acodec: 'aac', bitrateKbps: 1000 }
    ]);
    assert.equal(options.hd.formatId, '1080p-note');
    assert.equal(options.hd.qualityLabel, 'Full HD');
});

test('unknown-audio Instagram formats do not block a known split-track quality', () => {
    const splitVideo = {
        formatId: 'ig-dash-video-360',
        width: 360, height: 640,
        videoEvidenceVerified: true,
        vcodec: 'avc1.4d001e', acodec: 'none',
        hasAudio: false, canCombineAudio: true
    };
    const unknownAudio = {
        formatId: 'ig-direct-unknown-audio',
        width: 0, height: 0,
        videoEvidenceVerified: true,
        vcodec: 'unknown', acodec: '',
        hasAudio: null, canCombineAudio: false,
        bitrateKbps: 650, qualityUnverified: true
    };
    const formats = [unknownAudio, splitVideo];
    const options = selectQualityCategories(formats, formats, 'instagram');
    assert.equal(options.standard.formatId, 'ig-dash-video-360');
    assert.equal(options.unverified.formatId, 'ig-direct-unknown-audio');
    assert.equal(isUnclassifiedQualityFormat(unknownAudio), true);
});
