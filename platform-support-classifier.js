'use strict';

const crypto = require('node:crypto');

const DEFINITIVE_UNSUPPORTED = /(?:unsupported\s+(?:url|site|platform|website|extractor)|(?:site|platform|website)\s+(?:is\s+)?not\s+supported|no\s+(?:suitable\s+)?extractor\s+(?:for|found)|extractor\s+not\s+found)/i;

function providerFailureClass(result) {
    if (!result || typeof result !== 'object') return 'unknown';
    const metadata = result.metadata && typeof result.metadata === 'object' ? result.metadata : {};
    if (result.status === 'downloaded' || result.downloadStatus === 'downloaded') return 'supported';
    if (result.status === 'ok') {
        if (result.formatAudit && typeof result.formatAudit === 'object') {
            return Number(result.formatAudit.usableFormatCount || 0) > 0 ? 'supported' : 'unknown';
        }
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
        const host = url.hostname.toLowerCase().replace(/^www\./, '');
        const parts = url.pathname.split('/').filter(Boolean);
        let canonicalId = '';
        if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') {
            const id = url.searchParams.get('v') || parts.find((part, index) => ['shorts', 'embed', 'live'].includes(parts[index - 1])) || (host === 'youtu.be' ? parts[0] : '');
            if (id) { url.hostname = 'www.youtube.com'; url.pathname = '/video/' + id; canonicalId = id; }
        } else if (/(^|\.)x\.com$/.test(host) || /(^|\.)twitter\.com$/.test(host)) {
            const match = url.pathname.match(/\/status\/(\d+)/i) || url.pathname.match(/\/i\/videos\/(?:tweet\/)?(\d+)/i);
            if (match) { url.hostname = 'x.com'; canonicalId = match[1]; url.pathname = '/status/' + canonicalId; }
        } else if (/(^|\.)pornhub\.com$/.test(host)) {
            const id = url.searchParams.get('viewkey');
            if (id) { url.hostname = 'www.pornhub.com'; canonicalId = id; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)redgifs\.com$/.test(host)) {
            const id = parts[parts.length - 1];
            if (id) { url.hostname = 'www.redgifs.com'; canonicalId = id.toLowerCase(); url.pathname = '/watch/' + canonicalId; }
        } else if (/(^|\.)tiktok\.com$/.test(host)) {
            const match = url.pathname.match(/\/video\/(\d+)/i);
            if (match) { url.hostname = 'www.tiktok.com'; canonicalId = match[1]; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)instagram\.com$/.test(host)) {
            const match = url.pathname.match(/\/(?:reel|p|tv)\/([a-z0-9_-]+)/i);
            if (match) { url.hostname = 'www.instagram.com'; canonicalId = match[1].toLowerCase(); url.pathname = '/p/' + canonicalId; }
        } else if (/(^|\.)xvideos\.(?:com|es)$/.test(host)) {
            const match = url.pathname.match(/\/video\.?([a-z0-9]+)/i) || url.pathname.match(/\/video([0-9]+)/i);
            if (match) { url.hostname = 'www.xvideos.com'; canonicalId = match[1]; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)xhamster(?:\d+)?\.(?:com|one|desi)$/.test(host)) {
            if (parts[0] === 'movies' && parts[1]) canonicalId = parts[1];
            else if (parts[0] === 'videos' && parts[1]) canonicalId = parts[1].match(/-([a-z0-9]+)$/i)?.[1] || parts[1];
            if (canonicalId) { url.hostname = 'xhamster.com'; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)youporn\.com$/.test(host)) {
            const match = url.pathname.match(/\/watch\/(\d+)/i);
            if (match) { url.hostname = 'www.youporn.com'; canonicalId = match[1]; url.pathname = '/watch/' + canonicalId; }
        } else if (/(^|\.)redtube\.com(?:\.br)?$/.test(host)) {
            const match = url.pathname.match(/\/(\d+)(?:\/|$)/);
            if (match) { url.hostname = 'www.redtube.com'; canonicalId = match[1]; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)spankbang\.com$/.test(host)) {
            if (parts[0] && /^[a-z0-9]+$/i.test(parts[0])) {
                url.hostname = 'spankbang.com'; canonicalId = parts[0]; url.pathname = '/video/' + canonicalId;
            }
        } else if (/(^|\.)xnxx\d*\.com$/.test(host)) {
            const match = url.pathname.match(/\/video-?([a-z0-9]+)/i);
            if (match) { url.hostname = 'www.xnxx.com'; canonicalId = match[1]; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)tube8\.com$/.test(host)) {
            const id = parts[parts.length - 1];
            if (id && /^\d+$/.test(id)) { url.hostname = 'www.tube8.com'; canonicalId = id; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)tnaflix\.com$/.test(host)) {
            const match = url.pathname.match(/video(\d+)/i);
            if (match) { url.hostname = 'www.tnaflix.com'; canonicalId = match[1]; url.pathname = '/video/' + canonicalId; }
        } else if (/(^|\.)eporner\.com$/.test(host)) {
            const match = url.pathname.match(/\/video-([a-z0-9]+)/i);
            if (match) { url.hostname = 'www.eporner.com'; canonicalId = match[1]; url.pathname = '/video/' + canonicalId; }
        }
        if (canonicalId) {
            url.search = '';
            return url.toString();
        }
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

function classifyProviderSamples(results, provider) {
    const counts = { supported: 0, unsupported: 0, temporary_or_content_restricted: 0, unknown: 0 };
    for (const result of results) counts[result[provider]] = (counts[result[provider]] || 0) + 1;
    const status = counts.supported > 0 ? 'supported'
        : (results.length >= 2 && counts.unsupported === results.length ? 'unsupported' : 'inconclusive');
    return { status, testedDistinctLinks: results.length, counts };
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
    const results = [...byUrl.values()];
    const conclusive = results.filter(result =>
        result.ytDlp === 'unsupported' && result.genDownload === 'unsupported'
    ).length;
    const allDistinctLinksConclusive = results.length >= 2 && conclusive === results.length;
    const providerClassifications = {
        ytDlp: classifyProviderSamples(results, 'ytDlp'),
        genDownload: classifyProviderSamples(results, 'genDownload')
    };
    if (allDistinctLinksConclusive) {
        return {
            status: 'unsupported',
            providerClassifications,
            qualifyingDistinctLinks: conclusive,
            testedDistinctLinks: results.length,
            requiredDistinctLinks: 2,
            rule: 'every_tested_distinct_link_rejected_by_both_providers'
        };
    }
    if (results.some(result => result.ytDlp === 'supported' || result.genDownload === 'supported')) {
        return {
            status: 'supported', providerClassifications,
            qualifyingDistinctLinks: conclusive, testedDistinctLinks: results.length, requiredDistinctLinks: 2
        };
    }
    return {
        status: 'inconclusive',
        providerClassifications,
        qualifyingDistinctLinks: conclusive,
        requiredDistinctLinks: 2,
        testedDistinctLinks: results.length
    };
}

module.exports = { providerFailureClass, normalizeDistinctUrl, fingerprintDistinctUrl, classifyPlatformSupport };
