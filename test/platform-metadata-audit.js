'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');

const CASES = [
  ['x', 'https://twitter.com/i/videos/tweet/705235433198714880'],
  ['douyin', 'https://www.douyin.com/video/6961737553342991651'],
  ['reddit', 'https://www.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/'],
  ['xhamster', 'https://xhamster.com/videos/femaleagent-shy-beauty-takes-the-bait-1509445'],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=ph5af5fef7c2aa7'],
  ['xvideos', 'https://www.xvideos.com/video65982001/what_s_her_name'],
  ['redgifs', 'https://www.redgifs.com/watch/squeakyhelplesswisent'],
  ['redtube', 'https://www.redtube.com/38864951'],
  ['youporn', 'https://www.youporn.com/watch/505835/sex-ed-is-it-safe-to-masturbate-daily/'],
  ['tube8', 'https://www.tube8.com/teen/kasia-music-video/229795/'],
  ['spankbang', 'https://spankbang.com/56b3d/video/the+slut+maker+hmv'],
  ['eporner', 'https://www.eporner.com/hd-porn/95008/Infamous-Tiffany-Teen-Strip-Tease-Video/'],
  ['tnaflix', 'https://www.tnaflix.com/teen-porn/Educational-xxx-video/video6538'],
  ['xnxx', 'https://www.xnxx.com/video-55awb78/skyrim_test_video'],
  ['generic', 'https://vimeo.com/56015672']
];

const OUT = process.env.PLATFORM_AUDIT_OUT || '/tmp/platform-metadata-audit.json';
const MAX_PROVIDER_BYTES = 16 * 1024 * 1024;
const SENSITIVE_KEY = /(^|_)(url|urls|manifest|headers|cookie|cookies|token|authorization|signature|secret|password|license|key)(_|$)/i;
function describeRedactedUrl(value) {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const hostAllowed = ALLOWED_MEDIA_HOSTS.some(domain => host === domain || host.endsWith('.' + domain));
    const signedGenDownload = ['gendownload.com', 'dl.gendownload.com'].includes(host) &&
      parsed.pathname === '/api/stream' && Boolean(parsed.searchParams.get('t')) &&
      /^\d+$/.test(parsed.searchParams.get('i') || '');
    return {
      redacted: true,
      protocol: parsed.protocol,
      host,
      allowedByCurrentPolicy: parsed.protocol === 'https:' && hostAllowed &&
        (!host.endsWith('gendownload.com') || signedGenDownload)
    };
  } catch {
    return '[redacted]';
  }
}

function sanitize(value, key = '') {
  if (/(^|_)(url|urls|manifest)(_|$)/i.test(key) && typeof value === 'string') {
    return describeRedactedUrl(value);
  }
  if (SENSITIVE_KEY.test(key)) return '[redacted]';
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(item => sanitize(item, ''));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = sanitize(childValue, childKey);
    }
    return out;
  }
  return String(value);
}

function inspectFields(value, path = 'root', audit = { present: [], nulls: [], emptyStrings: [], emptyArrays: [], zeros: [], types: [] }) {
  audit.present.push(path);
  audit.types.push({ path, type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value });
  if (value === null) audit.nulls.push(path);
  else if (value === '') audit.emptyStrings.push(path);
  else if (value === 0) audit.zeros.push(path);
  else if (Array.isArray(value)) {
    if (value.length === 0) audit.emptyArrays.push(path);
    value.forEach((item, index) => inspectFields(item, path + '[' + index + ']', audit));
  } else if (value && typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value)) {
      inspectFields(childValue, path + '.' + childKey, audit);
    }
  }
  return audit;
}

function compareFieldPresence(left, right) {
  const a = new Set(left?.present || []);
  const b = new Set(right?.present || []);
  return {
    onlyYtDlp: [...a].filter(path => !b.has(path)).slice(0, 500),
    onlyGenDownload: [...b].filter(path => !a.has(path)),
    common: [...a].filter(path => b.has(path)).length,
    onlyYtDlpCount: [...a].filter(path => !b.has(path)).length,
    onlyGenDownloadCount: [...b].filter(path => !a.has(path)).length
  };
}

function runYtDlp(url) {
  return new Promise(resolve => {
    const child = spawn(process.env.YTDLP_BINARY || 'yt-dlp', [
      '--no-warnings', '--no-playlist', '--skip-download', '--dump-single-json',
      '--socket-timeout', '12', '--extractor-retries', '1', '--', url
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 35000);
    child.stdout.on('data', chunk => { if (stdout.length < 8 * 1024 * 1024) stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { if (stderr.length < 64 * 1024) stderr += chunk.toString(); });
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ status: 'error', error: error.message, metadata: null });
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ status: 'error', exitCode: code, error: redactDiagnosticText(stderr.slice(-12000)), metadata: null });
      try {
        if (stdout.length >= MAX_PROVIDER_BYTES) throw new Error('yt-dlp JSON exceeded the 16 MiB audit safety limit');
        const parsed = JSON.parse(stdout);
        resolve({
          status: 'ok', exitCode: 0,
          extractor: parsed.extractor || null,
          extractorKey: parsed.extractor_key || null,
          metadata: sanitize(parsed)
        });
      } catch (error) {
        resolve({ status: 'error', exitCode: code, error: 'JSON parse: ' + error.message, metadata: null });
      }
    });
  });
}

async function runGenDownload(url) {
  const controller = new AbortController();
  const timeoutMs = Math.max(10000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 60000);
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch('https://gendownload.com/api/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url }),
      redirect: 'error',
      signal: controller.signal
    });
    const raw = await response.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_PROVIDER_BYTES) {
      return { status: 'error', httpStatus: response.status, elapsedMs: Date.now() - startedAt, error: 'GenDownload response exceeded the 16 MiB audit safety limit', metadata: null };
    }
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = { nonJsonBody: raw.slice(0, 2000) }; }
    return {
      status: response.ok ? 'ok' : 'http_error',
      httpStatus: response.status,
      elapsedMs: Date.now() - startedAt,
      metadata: sanitize(payload)
    };
  } catch (error) {
    return { status: 'error', elapsedMs: Date.now() - startedAt, error: error.name === 'AbortError' ? `timeout_${timeoutMs}ms` : redactDiagnosticText(error.message), metadata: null };
  } finally {
    clearTimeout(timer);
  }
}

function redactDiagnosticText(value) {
  return String(value || '')
    .replace(/https?:\\/\\/[^\\s'\"<>]+/gi, match => {
      try { const parsed = new URL(match); return parsed.origin + parsed.pathname + (parsed.search ? '?[query-redacted]' : ''); }
      catch { return '[url-redacted]'; }
    })
    .replace(/(cookie|authorization|token|signature|password|api[_-]?key)\\s*[:=]\\s*[^\\s,;]+/gi, '$1=[redacted]');
}

function cleanInputUrl(value) {
  const parsed = new URL(value);
  return parsed.origin + parsed.pathname;
}

(async () => {
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    purpose: 'Metadata-only comparison. No media files are downloaded.',
    redaction: 'All returned metadata fields and array entries are retained. Media URLs are reduced to protocol and host; credential-like fields and diagnostic URL query strings are redacted. Null, absent, empty strings, empty arrays and zero values are audited separately.',
    completeness: 'The report stores the complete parsed metadata payload subject only to a 16 MiB per-provider safety limit; it does not truncate object depth, field count, array length or string values.',
    genDownloadTimeoutMs: Math.max(10000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 60000),
    total: CASES.length,
    results: []
  };
  for (const [platform, url] of CASES) {
    console.log('Auditing', platform);
    const ytDlp = await runYtDlp(url);
    const genDownload = await runGenDownload(url);
    if (ytDlp.metadata) ytDlp.fieldAudit = inspectFields(ytDlp.metadata);
    if (genDownload.metadata) genDownload.fieldAudit = inspectFields(genDownload.metadata);
    report.results.push({
      platform,
      inputUrl: cleanInputUrl(url),
      fieldPresenceComparison: compareFieldPresence(ytDlp.fieldAudit, genDownload.fieldAudit),
      ytDlp,
      genDownload
    });
  }
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  const summary = report.results.map(item =>
    item.platform + ': yt-dlp=' + item.ytDlp.status + (item.ytDlp.extractor ? '(' + item.ytDlp.extractor + ')' : '') +
    ', GenDownload=' + item.genDownload.status + (item.genDownload.httpStatus ? '(' + item.genDownload.httpStatus + ')' : '')
  );
  console.log(summary.join('\n'));
  console.log('Full redacted metadata report:', OUT);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
