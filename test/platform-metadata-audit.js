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
const MAX_TEXT = 3000;
const SENSITIVE_KEY = /(^|_)(url|urls|manifest|headers|cookie|cookies|token|authorization|signature|secret|password|license|key)(_|$)/i;
const ALLOWED_MEDIA_HOSTS = [
  'gendownload.com', 'fbcdn.net', 'cdninstagram.com', 'tiktokcdn.com',
  'tiktokcdn-us.com', 'byteoversea.com', 'ibytedtos.com',
  'bytefcdn-oversea.com', 'tiktokv.com', 'googlevideo.com'
];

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

function sanitize(value, key = '', depth = 0) {
  if (/(^|_)(url|urls|manifest)(_|$)/i.test(key) && typeof value === 'string') {
    return describeRedactedUrl(value);
  }
  if (SENSITIVE_KEY.test(key)) return '[redacted]';
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + '…[truncated]' : value;
  if (depth >= 8) return '[max-depth]';
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitize(item, '', depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value).slice(0, 250)) {
      out[childKey] = sanitize(childValue, childKey, depth + 1);
    }
    return out;
  }
  return String(value);
}

function inspectFields(value, path = 'root', audit = { present: [], nulls: [], emptyStrings: [], emptyArrays: [], zeros: [] }, depth = 0) {
  if (audit.present.length >= 1500 || depth > 8) return audit;
  audit.present.push(path);
  if (value === null) audit.nulls.push(path);
  else if (value === '') audit.emptyStrings.push(path);
  else if (value === 0) audit.zeros.push(path);
  else if (Array.isArray(value)) {
    if (value.length === 0) audit.emptyArrays.push(path);
    value.slice(0, 100).forEach((item, index) => inspectFields(item, path + '[' + index + ']', audit, depth + 1));
  } else if (value && typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value).slice(0, 250)) {
      inspectFields(childValue, path + '.' + childKey, audit, depth + 1);
    }
  }
  return audit;
}

function compareFieldPresence(left, right) {
  const a = new Set(left?.present || []);
  const b = new Set(right?.present || []);
  return {
    onlyYtDlp: [...a].filter(path => !b.has(path)).slice(0, 500),
    onlyGenDownload: [...b].filter(path => !a.has(path)).slice(0, 500),
    common: [...a].filter(path => b.has(path)).length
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
      if (code !== 0) return resolve({ status: 'error', exitCode: code, error: stderr.slice(-6000), metadata: null });
      try {
        const parsed = JSON.parse(stdout);
        resolve({
          status: 'ok', exitCode: 0,
          extractor: parsed.extractor || null,
          extractorKey: parsed.extractor_key || null,
          metadata: sanitize(parsed)
        });
      } catch (error) {
        resolve({ status: 'error', exitCode: code, error: 'JSON parse: ' + error.message, stdout: stdout.slice(0, 2000), metadata: null });
      }
    });
  });
}

async function runGenDownload(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch('https://gendownload.com/api/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url }),
      redirect: 'error',
      signal: controller.signal
    });
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = { nonJsonBody: raw.slice(0, 2000) }; }
    return {
      status: response.ok ? 'ok' : 'http_error',
      httpStatus: response.status,
      metadata: sanitize(payload)
    };
  } catch (error) {
    return { status: 'error', error: error.name === 'AbortError' ? 'timeout_25s' : error.message, metadata: null };
  } finally {
    clearTimeout(timer);
  }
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
    redaction: 'Media URLs, request headers, cookies, tokens, signatures and credentials are redacted; null, absent and empty metadata remain distinguishable.',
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
