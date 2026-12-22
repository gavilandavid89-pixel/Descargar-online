'use strict';

const fs = require('node:fs');
const dns = require('node:dns/promises');
const net = require('node:net');
const { isAllowedGenDownloadStreamUrl } = require('../gendownload-policy');

const SOURCE_URL = 'https://youtube.com/shorts/XGDsI4Ky1Xg';
const OUT = process.env.GENDOWNLOAD_DIRECT_AUDIT_OUT || '/tmp/gendownload-direct-audit.json';
const EXTRACTION_TIMEOUT_MS = 90000;
const TRANSFER_TIMEOUT_MS = 90000;
const MAX_BYTES = 50 * 1024 * 1024;

function safeError(error) {
  return String(error?.message || error || 'unknown_error')
    .replace(/https?:\/\/[^\s'"<>]+/gi, '[url-redacted]')
    .replace(/(token|signature|authorization|cookie)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, 500);
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    return true;
  }
  if (family === 6) {
    const value = address.toLowerCase();
    if (value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd') ||
        /^fe[89ab]/.test(value) || value.startsWith('fec') || value.startsWith('ff') ||
        value.startsWith('2001:db8')) return false;
    if (value.startsWith('::ffff:')) {
      const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
      return mapped ? isPublicAddress(mapped[1]) : false;
    }
    return true;
  }
  return false;
}

async function assertSafeProviderUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('invalid_provider_url'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      !isAllowedGenDownloadStreamUrl(parsed.toString())) {
    throw new Error('provider_url_not_allowlisted');
  }
  const records = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => !isPublicAddress(record.address))) {
    throw new Error('provider_host_not_public');
  }
  return parsed;
}

async function fetchWithValidatedRedirects(value, options = {}) {
  let current = value;
  for (let redirects = 0; redirects <= 4; redirects++) {
    await assertSafeProviderUrl(current);
    const response = await fetch(current, { ...options, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { response, url: current };
    }
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!location || redirects === 4) throw new Error('provider_redirect_limit');
    current = new URL(location, current).toString();
  }
  throw new Error('provider_redirect_limit');
}

function selectVideoFormat(payload) {
  const formats = Array.isArray(payload?.formats) ? payload.formats : [];
  const candidates = formats.map((format, index) => {
    const match = String(format?.label || '').match(/(?:^|\D)(\d{3,4})\s*p(?:\b|$)/i);
    return { format, index, height: match ? Number(match[1]) : 0 };
  }).filter(item => item.format?.type === 'video' && /^https:\/\//i.test(String(item.format.url || '')));
  candidates.sort((a, b) => b.height - a.height || a.index - b.index);
  return candidates[0] || null;
}

async function main() {
  const startedAt = Date.now();
  const report = {
    generatedAt: new Date().toISOString(),
    purpose: 'One isolated GenDownload signed-link browser-navigation probe. The signed URL and query token are never recorded.',
    source: 'youtube_public_short',
    extraction: null,
    transfer: null
  };

  const extractionController = new AbortController();
  const extractionTimer = setTimeout(() => extractionController.abort(), EXTRACTION_TIMEOUT_MS);
  let payload;
  try {
    const response = await fetch('https://gendownload.com/api/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url: SOURCE_URL }),
      redirect: 'error',
      signal: extractionController.signal
    });
    const raw = await response.text();
    if (!response.ok) {
      report.extraction = { status: 'http_error', httpStatus: response.status, elapsedMs: Date.now() - startedAt };
      report.transfer = { status: 'not_run', reason: 'extraction_failed' };
      fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      return;
    }
    payload = JSON.parse(raw);
    const selected = selectVideoFormat(payload);
    if (!selected) {
      report.extraction = { status: 'ok', formats: Array.isArray(payload?.formats) ? payload.formats.length : 0 };
      report.transfer = { status: 'not_run', reason: 'no_https_video_format' };
      fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      return;
    }
    const target = await assertSafeProviderUrl(selected.format.url);
    report.extraction = {
      status: 'ok',
      elapsedMs: Date.now() - startedAt,
      formatCount: payload.formats.length,
      selectedLabel: String(selected.format.label || '').slice(0, 40),
      selectedExt: String(selected.format.ext || '').slice(0, 12),
      providerHost: target.hostname,
      endpointType: target.pathname === '/api/stream' ? 'sequential_stream_endpoint' : 'provider_cdn_or_other'
    };

    const transferStartedAt = Date.now();
    const transferController = new AbortController();
    const transferTimer = setTimeout(() => transferController.abort(), TRANSFER_TIMEOUT_MS);
    try {
      const opened = await fetchWithValidatedRedirects(target.toString(), {
        method: 'GET',
        signal: transferController.signal,
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,video/mp4,*/*;q=0.8',
          'accept-language': 'es-AR,es;q=0.9,en;q=0.8',
          'sec-fetch-dest': 'document',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-site': 'cross-site',
          'upgrade-insecure-requests': '1',
          'referer': 'https://descargar-online.onrender.com/'
        }
      });
      const response = opened.response;
      const finalUrl = new URL(opened.url);
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const disposition = String(response.headers.get('content-disposition') || '').toLowerCase();
      const contentLength = Number(response.headers.get('content-length') || 0) || null;
      if (!response.ok) {
        report.transfer = {
          status: 'failed',
          httpStatus: response.status,
          finalHost: finalUrl.hostname,
          contentType: contentType.slice(0, 100),
          elapsedMs: Date.now() - transferStartedAt
        };
      } else {
        const reader = response.body?.getReader();
        if (!reader) throw new Error('provider_response_without_body');
        let bytes = 0;
        let firstByteMs = null;
        let tooLarge = false;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (firstByteMs === null) firstByteMs = Date.now() - transferStartedAt;
            bytes += chunk.value?.byteLength || 0;
            if (bytes > MAX_BYTES) {
              tooLarge = true;
              await reader.cancel();
              break;
            }
          }
        } finally {
          try { reader.releaseLock(); } catch {}
        }
        const mimeLooksLikeMedia = /^(video\/|application\/octet-stream|application\/mp4)/.test(contentType);
        report.transfer = {
          status: !tooLarge && bytes >= 1024 && mimeLooksLikeMedia ? 'passed' : 'invalid_response',
          httpStatus: response.status,
          finalHost: finalUrl.hostname,
          contentType: contentType.slice(0, 100),
          attachment: disposition.includes('attachment'),
          contentLength,
          bytesRead: bytes,
          firstByteMs,
          elapsedMs: Date.now() - transferStartedAt,
          limitExceeded: tooLarge
        };
      }
    } catch (error) {
      report.transfer = {
        status: 'failed',
        error: safeError(error),
        elapsedMs: Date.now() - transferStartedAt
      };
    } finally {
      clearTimeout(transferTimer);
    }
  } catch (error) {
    report.extraction = {
      status: 'failed',
      error: safeError(error),
      elapsedMs: Date.now() - startedAt
    };
    report.transfer = { status: 'not_run', reason: 'extraction_failed' };
  } finally {
    clearTimeout(extractionTimer);
  }

  report.totalElapsedMs = Date.now() - startedAt;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

main().catch(error => {
  console.error(safeError(error));
  process.exitCode = 1;
});
