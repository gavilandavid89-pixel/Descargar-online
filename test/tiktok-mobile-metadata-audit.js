'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');

const OUT = process.env.TIKTOK_MOBILE_AUDIT_OUT || '/tmp/tiktok-mobile-audit.json';
const urls = String(process.env.TIKTOK_AUDIT_URLS || '').split(/[\\n;,]+/).map(s => s.trim()).filter(Boolean);
const appInfo = String(process.env.TIKTOK_YTDLP_APP_INFO || '').trim();
const MAX_BYTES = 16 * 1024 * 1024;
const SENSITIVE = /(^|_)(url|urls|manifest|headers|cookie|cookies|token|authorization|signature|secret|password|license|key|iid|device_id|app_info)(_|$)/i;

function safeUrl(value) {
  try {
    const u = new URL(value);
    return { redacted: true, protocol: u.protocol, host: u.hostname.toLowerCase().replace(/\\.$/, '') };
  } catch { return '[redacted]'; }
}

function sanitize(value, key = '') {
  if (/(^|_)(url|urls|manifest)(_|$)/i.test(key) && typeof value === 'string') return safeUrl(value);
  if (SENSITIVE.test(key)) return '[redacted]';
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value
    .replace(/https?:\\/\\/[^\\s'"<>]+/gi, safeUrl)
    .replace(/(cookie|authorization|token|signature|password|api[_-]?key|iid|device_id|app_info)\\s*[:=]\\s*[^\\s,;]+/gi, '$1=[redacted]');
  if (Array.isArray(value)) return value.map(v => sanitize(v));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitize(v, k);
    return out;
  }
  return String(value);
}

function fieldAudit(value, path = 'root', result = { present: [], nulls: [], emptyStrings: [], emptyArrays: [] }) {
  result.present.push(path);
  if (value === null) result.nulls.push(path);
  else if (value === '') result.emptyStrings.push(path);
  else if (Array.isArray(value)) {
    if (!value.length) result.emptyArrays.push(path);
    value.forEach((v, i) => fieldAudit(v, path + '[' + i + ']', result));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) fieldAudit(v, path + '.' + k, result);
  }
  return result;
}

function runYtDlp(url, mode) {
  return new Promise(resolve => {
    const args = ['--no-warnings', '--no-playlist', '--skip-download', '--dump-single-json',
      '--socket-timeout', '30', '--extractor-retries', '0', '--retries', '0', '--fragment-retries', '0'];
    if (mode === 'mobile') args.push('--extractor-args', 'tiktok:app_info=' + appInfo);
    args.push('--', url);
    const child = spawn(process.env.YTDLP_BINARY || 'yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(30000, Number(process.env.YTDLP_METADATA_TIMEOUT_MS) || 180000));
    child.stdout.on('data', c => { if (stdout.length < MAX_BYTES) stdout += c.toString(); });
    child.stderr.on('data', c => { if (stderr.length < 65536) stderr += c.toString(); });
    child.on('error', e => { clearTimeout(timer); resolve({ status: 'error', error: e.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ status: 'error', exitCode: code, error: sanitize(stderr.slice(-10000)) });
      try {
        if (Buffer.byteLength(stdout) >= MAX_BYTES) throw new Error('metadata exceeded 16 MiB safety limit');
        const parsed = JSON.parse(stdout);
        const formats = Array.isArray(parsed.formats) ? parsed.formats : [];
        resolve({
          status: 'ok', extractor: parsed.extractor || null, extractorKey: parsed.extractor_key || null,
          title: parsed.title || null, duration: parsed.duration ?? null,
          formatCount: formats.length,
          formats: formats.map(f => ({
            formatId: f.format_id || null, ext: f.ext || null, width: f.width || null, height: f.height || null,
            hasVideo: Boolean(f.vcodec && f.vcodec !== 'none'), hasAudio: Boolean(f.acodec && f.acodec !== 'none'),
            vcodec: f.vcodec || null, acodec: f.acodec || null, protocol: f.protocol || null
          })),
          fieldAudit: fieldAudit(sanitize(parsed))
        });
      } catch (e) { resolve({ status: 'error', exitCode: code, error: e.message }); }
    });
  });
}

async function runGenDownload(url) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(30000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 180000));
  try {
    const response = await fetch('https://gendownload.com/api/extract', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url }), redirect: 'error', signal: controller.signal
    });
    const raw = await response.text();
    if (Buffer.byteLength(raw) > MAX_BYTES) return { status: 'error', httpStatus: response.status, error: 'response exceeded 16 MiB' };
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = { nonJsonBody: raw }; }
    return { status: response.ok ? 'ok' : 'http_error', httpStatus: response.status,
      elapsedMs: Date.now() - started, fieldAudit: fieldAudit(sanitize(payload)), metadata: sanitize(payload) };
  } catch (e) {
    return { status: 'error', elapsedMs: Date.now() - started, error: e.name === 'AbortError' ? 'timeout' : sanitize(e.message) };
  } finally { clearTimeout(timer); }
}

(async () => {
  if (!urls.length) throw new Error('Set TIKTOK_AUDIT_URLS to one or more publicly accessible TikTok URLs.');
  if (!appInfo) throw new Error('Set TIKTOK_YTDLP_APP_INFO to an authorized genuine TikTok app install ID/app_info. Mobile mode is not run with fabricated identifiers.');
  const report = {
    schemaVersion: 1, generatedAt: new Date().toISOString(),
    purpose: 'Read-only metadata/format comparison for public, authorized TikTok posts. No media downloads.',
    modes: ['yt-dlp web/default', 'yt-dlp mobile (authorized app_info)', 'GenDownload'],
    redaction: 'Credentials, app install identifiers, device identifiers and signed media URLs are redacted. Format metadata is retained.',
    results: []
  };
  for (const url of urls) {
    const parsed = new URL(url);
    if (!/(^|\\.)tiktok\\.com$/i.test(parsed.hostname)) throw new Error('Only TikTok URLs are accepted.');
    console.log('Comparing one public TikTok post (URL redacted)');
    const web = await runYtDlp(url, 'web');
    const mobile = await runYtDlp(url, 'mobile');
    const gen = await runGenDownload(url);
    report.results.push({ input: safeUrl(url), ytDlpWeb: web, ytDlpMobile: mobile, genDownload: gen });
  }
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log('Audit summary:', JSON.stringify(report.results.map(r => ({
    input: r.input, web: r.ytDlpWeb.status, webFormats: r.ytDlpWeb.formatCount ?? null,
    mobile: r.ytDlpMobile.status, mobileFormats: r.ytDlpMobile.formatCount ?? null,
    genDownload: r.genDownload.status, genDownloadHttp: r.genDownload.httpStatus ?? null
  }))));
  console.log('Redacted report:', OUT);
})().catch(e => { console.error(e.message); process.exitCode = 1; });
