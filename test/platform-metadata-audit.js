'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { classifyExtractionFailure, isExplicitlyRestrictedAvailability, shouldSkipProviderFallback } = require('../extraction-errors');

const CASES = [
  ['x', 'https://x.com/shimbosakura3/status/2129574262478692621'],
  ['douyin', 'https://v.douyin.com/na_Yz2IVnwI/'],
  ['douyin', 'https://v.douyin.com/oBBGqF4RD9k/'],
  ['reddit', 'https://www.reddit.com/r/interestingasfuck/comments/1tvnsdo/a_lion_stalks_a_man_outside_a_mud_cabin_that/'],
  ['reddit', 'https://www.reddit.com/r/interestingasfuck/comments/1xcdcfb/guy_shows_how_nothing_is_real_now/'],
  ['xhamster', 'https://xhamster.com/videos/pmv-music-compilation-intense-a-cracker-xh0aBQP'],
  ['xhamster', 'https://xhamster.com/videos/milk-a-thon-3-xhWG3gA'],
  ['xhamster', 'https://xhamster.com/videos/milk-a-thon-9-xhophYg'], 
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=648719015'],
  ['xvideos', 'https://www.xvideos.com/video.ucuvbkfda4e/a_beautiful_red-haired_stranger_was_refused_but_still_came_to_my_room_for_sex'],
  ['redgifs', 'https://www.redgifs.com/watch/squeakyhelplesswisent'],
  ['redtube', 'https://www.redtube.com/38864951'], 
  ['youporn', 'https://www.youporn.com/watch/16290308/tinderspecial-trailer1/'],
  ['youporn', 'https://www.youporn.com/watch/13241189/a-practical-bitcoin-tutorial/'], 
  ['tube8', 'https://www.tube8.fr/porn-video/257916991/'],
  ['tube8', 'https://www.tube8.com/porn-video/74834001/'], 
  ['spankbang', 'https://spankbang.com/8ynaa/video/'],
  ['spankbang', 'https://spankbang.com/a4yiy/video/'],
  ['spankbang', 'https://spankbang.com/5fils/video/'], 
  ['eporner', 'https://www.eporner.com/embed/5dQMHuySsfb/'],
  ['eporner', 'https://www.eporner.com/video-5dQMHuySsfb/licking-my-girlfriends-pussy-and-clit-to-a-real-orgasm'], 
  ['tnaflix', 'https://www.tnaflix.com/teen-porn/Educational-xxx-video/video6538'],
  ['xnxx', 'https://www.xnxx.com/video-1czsl51a/example_video'], 
];

const OUT = process.env.PLATFORM_AUDIT_OUT || '/tmp/platform-metadata-audit.json';
const MAX_PROVIDER_BYTES = 16 * 1024 * 1024;
const SENSITIVE_KEY = /(^|_)(url|urls|manifest|headers|cookie|cookies|token|authorization|signature|secret|password|license|key)(_|$)/i;
function describeRedactedUrl(value) {
  try {
    const parsed = new URL(value);
    return { redacted: true, protocol: parsed.protocol, host: parsed.hostname.toLowerCase().replace(/\.$/, '') };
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
  if (typeof value === 'string') return redactDiagnosticText(value);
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
    onlyYtDlp: [...a].filter(path => !b.has(path)),
    onlyGenDownload: [...b].filter(path => !a.has(path)),
    common: [...a].filter(path => b.has(path)).length,
    onlyYtDlpCount: [...a].filter(path => !b.has(path)).length,
    onlyGenDownloadCount: [...b].filter(path => !a.has(path)).length
  };
}

function toolVersion(command, args) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 10000);
    child.stdout.on('data', chunk => { if (output.length < 4096) output += chunk.toString(); });
    child.stderr.on('data', chunk => { if (output.length < 4096) output += chunk.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve(code === 0 ? output.split(/\r?\n/)[0].trim().slice(0, 160) || null : null);
    });
  });
}

function runYtDlp(url) {
  return new Promise(resolve => {
    const child = spawn(process.env.YTDLP_BINARY || 'yt-dlp', [
      '--no-warnings', '--no-playlist', '--no-write-comments', '--skip-download', '--dump-single-json',
      '--js-runtimes', 'deno', '--socket-timeout', '15', '--extractor-retries', '2',
      '--retries', '0', '--fragment-retries', '0', '--', url
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(30000, Number(process.env.YTDLP_METADATA_TIMEOUT_MS) || 180000));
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
  const timeoutMs = Math.max(30000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 300000);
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
    try { payload = JSON.parse(raw); } catch { payload = { nonJsonBody: raw }; }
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
    .replace(/https?:\/\/[^\s'"<>]+/gi, match => {
      try {
        const parsed = new URL(match);
        return parsed.origin + parsed.pathname + (parsed.search ? '?[query-redacted]' : '');
      } catch {
        return '[url-redacted]';
      }
    })
    .replace(/(cookie|authorization|token|signature|password|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
}

function cleanInputUrl(value) {
  const parsed = new URL(value);
  return parsed.origin + parsed.pathname;
}

(async () => {
  const [ytDlpVersion, denoVersion] = await Promise.all([
    toolVersion(process.env.YTDLP_BINARY || 'yt-dlp', ['--version']),
    toolVersion(process.env.DENO_BINARY || 'deno', ['--version'])
  ]);
  const report = {
    schemaVersion: 1,
    environment: { os: process.platform, arch: process.arch, node: process.version, ytDlpVersion, denoVersion },
    generatedAt: new Date().toISOString(),
    purpose: 'Metadata-only comparison. No media files are downloaded.',
    redaction: 'All returned metadata fields and array entries are retained. Media URLs are reduced to protocol and host; credential-like fields and diagnostic URL query strings are redacted. Null, absent, empty strings, empty arrays and zero values are audited separately.',
    completeness: 'The report stores the complete parsed metadata payload subject only to a 16 MiB per-provider safety limit; it does not truncate object depth, field count, array length or string values.',
    genDownloadTimeoutMs: Math.max(30000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 300000),
    total: CASES.length,
    results: []
  };
  for (const [platform, url] of CASES) {
    console.log('Auditing', platform);
    const ytDlp = await runYtDlp(url);
    const primaryFailure = classifyExtractionFailure(platform, ytDlp.error || '');
    const availabilityBlocked = isExplicitlyRestrictedAvailability(ytDlp.metadata?.availability);
    const skipGenDownload = shouldSkipProviderFallback(primaryFailure) || availabilityBlocked;
    const genDownload = skipGenDownload
      ? {status: 'not_attempted', reason: primaryFailure?.code || 'NON_PUBLIC_CONTENT', metadata: null}
      : await runGenDownload(url);
    if (ytDlp.metadata) ytDlp.fieldAudit = inspectFields(ytDlp.metadata);
    if (genDownload.metadata) genDownload.fieldAudit = inspectFields(genDownload.metadata);
    report.results.push({
      platform,
      inputUrl: cleanInputUrl(url),
      fieldPresenceComparison: compareFieldPresence(ytDlp.fieldAudit, genDownload.fieldAudit),
      ytDlp,
      primaryFailureCode: primaryFailure?.code || (availabilityBlocked ? 'NON_PUBLIC_CONTENT' : null),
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
