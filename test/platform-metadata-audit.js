'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { classifyPlatformSupport } = require('../platform-support-classifier');

const CASES = [
  ['x', 'https://x.com/i/broadcasts/1ZkKzeyrPbaxv'],
  ['xhamster', 'https://xhamster.com/videos/pmv-music-compilation-intense-a-cracker-xh0aBQP'], 
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=648719015?viewkey=648719015'],
  ['xvideos', 'https://www.xvideos.com/video.ucuvbkfda4e/a_beautiful_red-haired_stranger_was_refused_but_still_came_to_my_room_for_sex'],
  ['redgifs', 'https://www.redgifs.com/watch/squeakyhelplesswisent'],
  ['redtube', 'https://www.redtube.com/38864951'], 
  ['youporn', 'https://www.youporn.com/watch/16290308/tinderspecial-trailer1/'], 
  ['tube8', 'http://www.tube8.com/teen/kasia-music-video/229795/'], 
  ['spankbang', 'https://spankbang.com/56b3d/video/the+slut+maker+hmv'], 
  ['eporner', 'https://www.eporner.com/embed/5dQMHuySsfb/'], 
  ['tnaflix', 'https://www.tnaflix.com/teen-porn/Educational-xxx-video/video6538'],
  ['xnxx', 'https://www.xnxx.com/video-1czsl51a/example_video'], 
];

const OUT = process.env.PLATFORM_AUDIT_OUT || '/tmp/platform-metadata-audit.json';
const EXCLUSIONS_PATH = process.env.PLATFORM_AUDIT_EXCLUSIONS_PATH || require('node:path').join(__dirname, 'platform-audit-exclusions.json');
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

function runYtDlp(url) {
  return new Promise(resolve => {
    const child = spawn(process.env.YTDLP_BINARY || 'yt-dlp', [
      '--no-warnings', '--no-playlist', '--skip-download', '--dump-single-json',
      '--socket-timeout', '30', '--extractor-retries', '0', '--retries', '0', '--fragment-retries', '0', '--', url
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
  const exclusions = JSON.parse(fs.readFileSync(EXCLUSIONS_PATH, 'utf8'));
  const excludedPlatforms = new Set(Array.isArray(exclusions.unsupportedPlatforms) ? exclusions.unsupportedPlatforms : []);
  let extraUrls = {};
  try {
    extraUrls = JSON.parse(process.env.PLATFORM_AUDIT_EXTRA_URLS_JSON || '{}');
    if (!extraUrls || typeof extraUrls !== 'object' || Array.isArray(extraUrls)) extraUrls = {};
  } catch {
    throw new Error('PLATFORM_AUDIT_EXTRA_URLS_JSON debe ser un objeto JSON por plataforma.');
  }

  const grouped = new Map();
  for (const [platform, url] of CASES) {
    if (!grouped.has(platform)) grouped.set(platform, []);
    grouped.get(platform).push(url);
  }
  for (const [platform, values] of Object.entries(extraUrls)) {
    if (!grouped.has(platform)) grouped.set(platform, []);
    const additions = Array.isArray(values) ? values : [values];
    grouped.get(platform).push(...additions.filter(value => typeof value === 'string' && value.trim()));
  }

  const report = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    purpose: 'Metadata-only provider comparison. No media files are downloaded.',
    supportRule: 'A platform is unsupported only after two distinct public links are explicitly rejected as unsupported by both yt-dlp and GenDownload. Temporary, access-restricted, deleted-content and ambiguous failures are inconclusive.',
    redaction: 'All returned metadata fields and array entries are retained. Media URLs are reduced to protocol and host; credential-like fields and diagnostic URL query strings are redacted. Null, absent, empty strings, empty arrays and zero values are audited separately.',
    completeness: 'The report stores the complete parsed metadata payload subject only to a 16 MiB per-provider safety limit; it does not truncate object depth, field count, array length or string values.',
    genDownloadTimeoutMs: Math.max(30000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 300000),
    excludedPlatforms: [...excludedPlatforms],
    total: grouped.size,
    results: []
  };

  for (const [platform, inputUrls] of grouped) {
    if (excludedPlatforms.has(platform)) {
      console.log('Skipping previously confirmed unsupported platform:', platform);
      report.results.push({
        platform, status: 'skipped_unsupported',
        supportClassification: { status: 'unsupported', reason: 'confirmed_in_exclusion_registry' },
        samples: []
      });
      continue;
    }

    const seen = new Set();
    const urls = inputUrls.filter(value => {
      try {
        const parsed = new URL(value);
        const identity = parsed.toString();
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
      } catch { return false; }
    }).slice(0, 4);

    console.log('Auditing', platform, 'with', urls.length, 'distinct link(s)');
    const samples = [];
    for (let index = 0; index < urls.length; index++) {
      const url = urls[index];
      const ytDlp = await runYtDlp(url);
      const genDownload = await runGenDownload(url);
      if (ytDlp.metadata) ytDlp.fieldAudit = inspectFields(ytDlp.metadata);
      if (genDownload.metadata) genDownload.fieldAudit = inspectFields(genDownload.metadata);
      const urlFingerprint = crypto.createHash('sha256').update(new URL(url).toString()).digest('hex');
      samples.push({
        sample: index + 1,
        inputUrl: cleanInputUrl(url),
        urlFingerprint,
        fieldPresenceComparison: compareFieldPresence(ytDlp.fieldAudit, genDownload.fieldAudit),
        ytDlp,
        genDownload
      });
    }

    const supportClassification = classifyPlatformSupport(samples);
    report.results.push({
      platform,
      status: supportClassification.status,
      supportClassification,
      samples,
      // Preserve first-sample fields for consumers of the previous report schema.
      inputUrl: samples[0]?.inputUrl || null,
      fieldPresenceComparison: samples[0]?.fieldPresenceComparison || null,
      ytDlp: samples[0]?.ytDlp || null,
      genDownload: samples[0]?.genDownload || null
    });
  }

  const newlyUnsupportedPlatforms = report.results
    .filter(item => item.supportClassification?.status === 'unsupported')
    .map(item => item.platform)
    .filter(platform => !excludedPlatforms.has(platform));
  const updatedUnsupportedPlatforms = [...new Set([...excludedPlatforms, ...newlyUnsupportedPlatforms])].sort();
  report.newlyExcludedPlatforms = newlyUnsupportedPlatforms;
  if (newlyUnsupportedPlatforms.length) {
    exclusions.unsupportedPlatforms = updatedUnsupportedPlatforms;
    exclusions.updatedAt = new Date().toISOString();
    fs.writeFileSync(EXCLUSIONS_PATH, JSON.stringify(exclusions, null, 2) + '\\n');
    console.log('Added confirmed unsupported platforms to the exclusion registry:', newlyUnsupportedPlatforms.join(', '));
  }

  const newlyUnsupportedPlatforms = report.results
    .filter(item => item.supportClassification?.status === 'unsupported')
    .map(item => item.platform)
    .filter(platform => !excludedPlatforms.has(platform));
  const updatedUnsupportedPlatforms = [...new Set([...excludedPlatforms, ...newlyUnsupportedPlatforms])].sort();
  report.newlyExcludedPlatforms = newlyUnsupportedPlatforms;
  if (newlyUnsupportedPlatforms.length) {
    exclusions.unsupportedPlatforms = updatedUnsupportedPlatforms;
    exclusions.updatedAt = new Date().toISOString();
    fs.writeFileSync(EXCLUSIONS_PATH, JSON.stringify(exclusions, null, 2) + '\\n');
    console.log('Added confirmed unsupported platforms to the exclusion registry:', newlyUnsupportedPlatforms.join(', '));
  }

  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  const summary = report.results.map(item => {
    if (item.status === 'skipped_unsupported') return item.platform + ': SKIPPED (confirmed unsupported)';
    const details = (item.samples || []).map(sample =>
      'yt-dlp=' + sample.ytDlp.status +
      (sample.ytDlp.extractor ? '(' + sample.ytDlp.extractor + ')' : '') +
      ', GenDownload=' + sample.genDownload.status +
      (sample.genDownload.httpStatus ? '(' + sample.genDownload.httpStatus + ')' : '')
    ).join(' | ');
    return item.platform + ': ' + item.status.toUpperCase() +
      ' (' + (item.supportClassification?.qualifyingDistinctLinks || 0) + '/2 confirmed links)' +
      (details ? ' — ' + details : '');
  });
  console.log(summary.join('\n'));
  console.log('Full redacted metadata report:', OUT);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
