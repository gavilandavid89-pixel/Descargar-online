'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULT_MAX_BYTES, readResponseTextLimited } = require('../bounded-response');

const TIMEOUT_MS = 45000;
const HEALTH_TIMEOUT_MS = 15000;
const samples = [
  { platform: 'douyin', url: 'https://www.douyin.com/video/7672709256164634612' },
  { platform: 'douyin', url: 'https://v.douyin.com/oBBGqF4RD9k/' },
  { platform: 'spankbang', url: 'https://spankbang.com/8ynaa/video/' },
  { platform: 'spankbang', url: 'https://spankbang.com/a4yiy/video/' },
  { platform: 'spankbang', url: 'https://spankbang.com/5fils/video/' },
  { platform: 'reddit', url: 'https://www.reddit.com/r/interestingasfuck/comments/1tvnsdo/a_lion_stalks_a_man_outside_a_mud_cabin_that/' },
  { platform: 'xhamster', url: 'https://xhamster.com/videos/milk-a-thon-3-xhWG3gA' },
  { platform: 'youporn', url: 'https://www.youporn.com/watch/16290308/tinderspecial-trailer1/' },
  { platform: 'eporner', url: 'https://www.eporner.com/embed/5dQMHuySsfb/' },
  { platform: 'tnaflix', url: 'https://www.tnaflix.com/teen-porn/Educational-xxx-video/video6538' },
  { platform: 'tube8_known_broken', url: 'https://www.tube8.fr/porn-video/257916991/' },
  { platform: 'tiktok_control', url: 'https://tiktok.com/@tiktok/video/6718335390845095173' }
];

function safeUrl(value) {
  try { const u = new URL(value); return u.origin + u.pathname; } catch { return '[invalid-url]'; }
}
function safeError(value) {
  return String(value || '').replace(/https?:\/\/[^\s'"<>]+/gi, raw => {
    try { const u = new URL(raw); return u.origin + u.pathname + (u.search ? '?[redacted]' : ''); } catch { return '[url-redacted]'; }
  }).replace(/(cookie|authorization|token|signature|password|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
}
async function request(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  let phase = 'waiting_for_headers';
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, redirect: 'error' });
    const headersAtMs = Date.now() - started;
    phase = 'reading_body';
    const body = await readResponseTextLimited(response, DEFAULT_MAX_BYTES);
    if (body.truncated) {
      return { ok: false, status: response.status, phase, headersAtMs, totalMs: Date.now() - started, contentType: response.headers.get('content-type'), server: response.headers.get('server'), bodyBytes: body.bytes, bodyTruncated: true, error: 'response_body_exceeded_16MiB' };
    }
    let payload;
    try { payload = JSON.parse(body.text); } catch { payload = { nonJsonBody: body.text.slice(0, 500) }; }
    return {
      ok: response.ok, status: response.status, headersAtMs, totalMs: Date.now() - started,
      contentType: response.headers.get('content-type'),
      server: response.headers.get('server'),
      bodyBytes: body.bytes,
      bodyTruncated: body.truncated,
      payload
    };
  } catch (error) {
    return {
      ok: false, phase, totalMs: Date.now() - started,
      error: error.name === 'AbortError' ? 'timeout_' + timeoutMs + 'ms' : safeError(error.message)
    };
  } finally { clearTimeout(timer); }
}
function summarizeHealth(payload) {
  if (!payload || typeof payload !== 'object') return { payloadType: typeof payload };
  const allowedCounters = new Set(['running', 'waiting', 'pending', 'queued', 'depth', 'active', 'size', 'total', 'count', 'healthy', 'available', 'inUse', 'in_use', 'failed', 'dead']);
  const safeEnum = value => typeof value === 'string' && /^(ok|healthy|ready|degraded|unavailable|disabled|enabled|running|idle|busy)$/i.test(value) ? value : undefined;
  const safeObject = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (!allowedCounters.has(key)) continue;
      if (typeof item === 'number' && Number.isFinite(item)) result[key] = item;
      else if (typeof item === 'boolean') result[key] = item;
      else if (safeEnum(item)) result[key] = safeEnum(item);
    }
    const status = safeEnum(value.status);
    if (status) result.status = status;
    return Object.keys(result).length ? result : null;
  };
  const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const queue = safeObject(payload.queue || data.queue);
  const pool = safeObject(payload.proxyPool || payload.proxy_pool || payload.pool || data.proxyPool || data.proxy_pool || data.pool);
  return {
    ok: typeof payload.ok === 'boolean' ? payload.ok : null,
    status: safeEnum(payload.status) || null,
    queue,
    proxyPool: pool,
    diagnosticFieldsPresent: Object.keys(payload).filter(key => /queue|pool|proxy|status|ok/i.test(key)).slice(0, 12)
  };
}
function summarizePayload(payload) {
  if (!payload || typeof payload !== 'object') return { payloadType: typeof payload };
  const formats = Array.isArray(payload.formats) ? payload.formats : [];
  return {
    title: typeof payload.title === 'string' ? payload.title.slice(0, 160) : null,
    source: typeof payload.source === 'string' ? payload.source.slice(0, 80) : null,
    duration: Number.isFinite(Number(payload.duration)) ? Number(payload.duration) : null,
    formatCount: formats.length,
    videoFormatCount: formats.filter(x => String(x?.type || '').toLowerCase() === 'video').length,
    audioFormatCount: formats.filter(x => String(x?.type || '').toLowerCase() === 'audio').length,
    formatLabels: formats.slice(0, 12).map(x => String(x?.label || '').slice(0, 50))
  };
}
async function main() {
  const healthResponse = await request('https://gendownload.com/api/health', { method: 'GET', headers: { accept: 'application/json' } }, HEALTH_TIMEOUT_MS);
  const report = {
    generatedAt: new Date().toISOString(),
    purpose: 'Determine whether GenDownload timeouts occur at API health, response headers, or response-body reading; no media is downloaded.',
    limits: { healthMs: HEALTH_TIMEOUT_MS, extractMs: TIMEOUT_MS },
    health: {
      ok: healthResponse.ok,
      status: healthResponse.status ?? null,
      phase: healthResponse.phase || null,
      headersAtMs: healthResponse.headersAtMs ?? null,
      totalMs: healthResponse.totalMs,
      contentType: healthResponse.contentType || null,
      server: healthResponse.server || null,
      error: healthResponse.error || null,
      result: healthResponse.payload ? summarizeHealth(healthResponse.payload) : null
    },
    samples: []
  };
  for (const sample of samples) {
    const result = await request('https://gendownload.com/api/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url: sample.url })
    }, TIMEOUT_MS);
    report.samples.push({
      platform: sample.platform,
      inputUrl: safeUrl(sample.url),
      ok: result.ok,
      status: result.status ?? null,
      phase: result.phase || null,
      headersAtMs: result.headersAtMs ?? null,
      totalMs: result.totalMs,
      contentType: result.contentType || null,
      server: result.server || null,
      error: result.error || null,
      result: result.payload ? summarizePayload(result.payload) : null
    });
    console.log(sample.platform + ': ' + (result.status || result.error || 'unknown') + ' (' + result.totalMs + 'ms)');
  }
  const out = process.env.GENDOWNLOAD_PROBE_OUT || path.join(os.tmpdir(), 'gendownload-connectivity-probe.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log('Sanitized diagnostics:', out);
}

if (require.main === module) {
  main().catch(error => { console.error(safeError(error.message)); process.exitCode = 1; });
}

module.exports = { summarizeHealth, summarizePayload };
