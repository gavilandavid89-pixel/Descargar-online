'use strict';

function getYoutubeFallbackCriteria(selected = {}) {
    const width = Number(selected.width || selected.providerReportedWidth || 0);
    const height = Number(selected.height || selected.providerReportedHeight || 0);
    const quality = String(selected.quality || '');
    const tierMatch = /\b(\d{3,4})p(?:\d{1,3}(?:fps)?)?\b/i.exec(quality);
    const tier = tierMatch ? Number(tierMatch[1]) : (/\b4k\b/i.test(quality) ? 2160 : (/\b2k\b/i.test(quality) ? 1440 : 0));
    const value = width > 0 && height > 0
        ? Math.min(width, height)
        : (width > 0 ? width : (height > 0 ? height : tier));
    return { width, height, tier, value };
}

function matchesYoutubeFallbackFormat(selected, candidate) {
    const expected = getYoutubeFallbackCriteria(selected);
    const width = Number(candidate?.width || 0);
    const height = Number(candidate?.height || 0);
    if (!Number.isInteger(width) || width < 1 || width > 7680 ||
        !Number.isInteger(height) || height < 1 || height > 7680 || width * height > 7680 * 4320) return false;

    if (expected.width > 0 && expected.height > 0) {
        return width === expected.width && height === expected.height;
    }
    if (expected.width > 0) {
        // W only represents the YouTube primary axis when the candidate is vertical.
        return width === expected.width && width < height;
    }
    if (expected.height > 0) {
        // H only represents the YouTube primary axis when the candidate is horizontal or square.
        return height === expected.height && height <= width;
    }
    if (expected.tier > 0) {
        return Math.min(width, height) === expected.tier;
    }
    return false;
}

function selectYoutubeFallbackFormat(selected, candidates = []) {
    let matching = candidates.filter(candidate => matchesYoutubeFallbackFormat(selected, candidate));
    if (selected?.hasAudio === true) matching = matching.filter(candidate => candidate.hasAudio === true);
    else if (selected?.hasAudio === false) matching = matching.filter(candidate => candidate.hasAudio === false);

    matching.sort((a, b) =>
        Number(b.videoBitrateKbps || b.bitrateKbps || 0) - Number(a.videoBitrateKbps || a.bitrateKbps || 0) ||
        Number(b.fps || 0) - Number(a.fps || 0) ||
        Number(b.filesize || 0) - Number(a.filesize || 0)
    );
    if (!matching.length) return null;

    const chosen = { ...matching[0] };
    if (selected?.hasAudio === false) {
        chosen.canCombineAudio = selected.canCombineAudio === true && chosen.canCombineAudio === true;
    }
    return chosen;
}

module.exports = { getYoutubeFallbackCriteria, matchesYoutubeFallbackFormat, selectYoutubeFallbackFormat };
