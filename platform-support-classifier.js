'use strict';

const crypto = require('node:crypto');

const DEFINITIVE_UNSUPPORTED = /(?:unsupported\s+(?:url|site|platform|website|extractor)|(?:site|platform|website)\s+(?:is\s+)?not\s+supported|no\s+(?:suitable\s+)?extractor\s+(?:for|found)|extractor\s+not\s+found)/i;

function providerFailureClass(result) {
    if (!result || typeof result !== 'object') return 'unknown';
    const metadata = result.metadata && typeof result.metadata === 'object' ? result.metadata : {};
    if (result.status === 'downloaded' || result.downloadStatus === 'downloaded') return 'supported';
    if (result.status === 'ok') {
        return Array.isArray(metadata.formats) && metadata.formats.length > 0 ? 'supported' : 'unknown';
    }
    const providerResponse = result.providerResponse && typeof result.providerResponse === 'object'
        ? result.providerResponse : {};
    const detail = [
        result.error, result.message, result.code, result.extractionStatus, result.downloadStatus,
        metadata.error, metadata.message, metadata.detail, metadata.code, metadata.status, metadata.nonJsonBody,
        providerResponse.error, providerResponse.message, providerResponse.detail, providerResponse.code
    ].filter(Boolean).join(' ').slice(0, 12000);
    const status = Number(result.httpStatus || result.statusCode || providerResponse.httpStatus || 0);
    if (result.status === 'blocked' || result.status === 'timeout' || result.blocked === true ||
        [401, 403, 404, 408, 425, 429, 500, 502, 503, 504].includes(status) ||
        /timeout|timed out|rate.?limit|forbidden|unauthori[sz]ed|login required|private|not available|temporar|network|econn|reset by peer/i.test(detail)) {
        return 'temporary_or_content_restricted';
    }
    if (DEFINITIVE_UNSUPPORTED.test(detail)) return 'unsupported';
    return 'unknown';
}

function normalizeDistinctUrl(value) {
    try {
        const url = new URL(String(value || ''));
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) {
            const normalized = key.toLowerCase();
            if (normalized.startsWith('utm_') || [
                'fbclid', 'gclid', 'dclid', 'mc_cid', 'mc_eid', 'ref_src',
                'feature', 'si', 'share_app_id', 'share_link_id',
                'timestamp', 'sender_device', 'sender_web_id', 'web_id',
                'is_from_webapp', 'is_copy_url', 'app_name', 'app_version'
            ].includes(normalized)) url.searchParams.delete(key);
        }
        url.searchParams.sort();
        return url.toString();
    } catch {
        return '';
    }
}

function fingerprintDistinctUrl(value) {
    const normalized = normalizeDistinctUrl(value);
    return normalized ? crypto.createHash('sha256').update(normalized).digest('hex') : '';
}

function classifyPlatformSupport(samples) {
    const byUrl = new Map();
    for (const sample of Array.isArray(samples) ? samples : []) {
        const url = String(sample?.urlFingerprint || '') || normalizeDistinctUrl(sample?.inputUrl || sample?.url);
        if (!url || byUrl.has(url)) continue;
        byUrl.set(url, {
            ytDlp: providerFailureClass(sample.ytDlp),
            genDownload: providerFailureClass(sample.genDownload)
        });
    }
    const conclusive = [...byUrl.values()].filter(result =>
        result.ytDlp === 'unsupported' && result.genDownload === 'unsupported'
    ).length;
    const allDistinctLinksConclusive = byUrl.size >= 2 && conclusive === byUrl.size;
    if (allDistinctLinksConclusive) {
        return {
            status: 'unsupported',
            qualifyingDistinctLinks: conclusive,
            testedDistinctLinks: byUrl.size,
            requiredDistinctLinks: 2,
            rule: 'every_tested_distinct_link_rejected_by_both_providers'
        };
    }
    if ([...byUrl.values()].some(result => result.ytDlp === 'supported' || result.genDownload === 'supported')) {
        return { status: 'supported', qualifyingDistinctLinks: conclusive, requiredDistinctLinks: 2 };
    }
    return {
        status: 'inconclusive',
        qualifyingDistinctLinks: conclusive,
        requiredDistinctLinks: 2,
        testedDistinctLinks: byUrl.size
    };
}

module.exports = { providerFailureClass, normalizeDistinctUrl, fingerprintDistinctUrl, classifyPlatformSupport };
