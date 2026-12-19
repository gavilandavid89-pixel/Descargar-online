'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TIMEOUT_MS = 45000;
const HEALTH_TIMEOUT_MS = 15000;
const samples = [
  { platform: 'douyin', url: 'https://www.douyin.com/video/7672709256164634612' },
  { platform: 'douyin', url: 'https://v.douyin.com/oBBGqF4RD9k/' },
  { platform: 'spankbang', url: 'https://spankbang.com/8ynaa/video/' },
  { platform: 'spankbang', url: 'https://spankbang.com/a4yiy/video/' },
  { platform: 'spankbang', url: 'https://spankbang.com/5fils/video/' },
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
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = { nonJsonBody: raw.slice(0, 500) }; }
    return {
      ok: response.ok, status: response.status, headersAtMs, totalMs: Date.now() - started,
      contentType: response.headers.get('content-type'),
      server: response.headers.get('server'),
      payload
    };
  } catch (error) {
    return {
      ok: false, phase, totalMs: Date.now() - started,
      error: error.name === 'AbortError' ? 'timeout_' + timeoutMs + 'ms' : safeError(error.message)
    };
  } finally { clearTimeout(timer); }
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
(async () => {
  const report = {
    generatedAt: new Date().toISOString(),
    purpose: 'Determine whether GenDownload timeouts occur at API health, response headers, or response-body reading; no media is downloaded.',
    limits: { healthMs: HEALTH_TIMEOUT_MS, extractMs: TIMEOUT_MS },
    health: await request('https://gendownload.com/api/health', { method: 'GET', headers: { accept: 'application/json' } }, HEALTH_TIMEOUT_MS),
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
})().catch(error => { console.error(safeError(error.message)); process.exitCode = 1; });
