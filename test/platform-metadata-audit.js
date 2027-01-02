'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { classifyPlatformSupport, fingerprintDistinctUrl } = require('../platform-support-classifier');
const { auditGenDownloadFormats } = require('../gendownload-format-audit');

const CASES = [
  ['x', 'https://x.com/i/broadcasts/1ZkKzeyrPbaxv'],
  ['xhamster', 'https://xhamster.com/videos/femaleagent-shy-beauty-takes-the-bait-1509445'],
  ['xhamster', 'https://xhamster.com/videos/britney-spears-sexy-booty-2221348'],
  ['xhamster', 'http://xhamster.com/movies/5667973/.html'],
  ['xhamster', 'https://xhamster.com/movies/2272726/amber_slayed_by_the_knight.html'],
  ['xhamster', 'https://it.xhamster.com/movies/7263980/la_mia_vicina.html'],
  ['xhamster', 'https://pt.xhamster.com/videos/euro-pedal-pumping-7937821'],
  ['xhamster', 'https://de.xhamster.com/videos/skinny-girl-fucks-herself-hard-in-the-forest-xhnBJZx'],
  ['xhamster', 'https://xhamster20.desi/videos/my-verification-video-scottishmistress23-11937369'],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=648719015'],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=1331683002'],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=ph5af5fef7c2aa7'],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=ph601dc30bae19a'],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=ph557bbb6676d2d'],
  ['xvideos', 'https://www.xvideos.com/video.ucuvbkfda4e/a_beautiful_red-haired_stranger_was_refused_but_still_came_to_my_room_for_sex'],
  ['xvideos', 'https://www.xvideos.com/video65982001/what_s_her_name'],
  ['xvideos', 'https://www.xvideos.com/video4588838/biker_takes_his_girl'],
  ['redgifs', 'https://www.redgifs.com/watch/squeakyhelplesswisent'],
  ['redtube', 'https://www.redtube.com/38864951'],
  ['redtube', 'http://it.redtube.com/66418'],
  ['redtube', 'https://www.redtube.com.br/103224331'],
  ['youporn', 'https://www.youporn.com/watch/505835/sex-ed-is-it-safe-to-masturbate-daily/'],
  ['youporn', 'https://www.youporn.com/watch/561726/big-tits-awesome-brunette-on-amazing-webcam-show/'],
  ['youporn', 'https://www.youporn.com/watch/13922959/femdom-principal/'],
  ['youporn', 'https://www.youporn.com/watch/16290308/tinderspecial-trailer1/'],
  ['spankbang', 'https://spankbang.com/56b3d/video/the+slut+maker+hmv'],
  ['spankbang', 'http://spankbang.com/1vt0/video/solvane+gangbang'],
  ['spankbang', 'http://spankbang.com/lklg/video/sex+with+anyone+wedding+edition+2'],
  ['spankbang', 'http://m.spankbang.com/1o2de/video/can+t+remember+her+name'],
  ['spankbang', 'https://spankbang.com/1vwqx/video/jade+kush+solo+4k'],
  ['eporner', 'https://www.eporner.com/embed/5dQMHuySsfb/'],
  ['eporner', 'https://www.eporner.com/video-FJsA19J3Y3H/one-of-the-greats/'],
  ['tnaflix', 'https://www.tnaflix.com/porn-stars/Carmella-Decesare-striptease/video553878'],
  ['tnaflix', 'https://www.tnaflix.com/amateur-porn/bunzHD-Ms.Donk/video358632'],
  ['tube8', ''],
  ['xnxx', 'http://www.xnxx.com/video-55awb78/skyrim_test_video'],
  ['xnxx', 'http://video.xnxx.com/video1135332/lida_naked_funny_actress_5_']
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

function inspectFields(value, path = 'root', audit = {
  present: [], nulls: [], emptyStrings: [], emptyArrays: [], emptyObjects: [], zeros: [], falseValues: [], types: []
}) {
  audit.present.push(path);
  audit.types.push({ path, type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value });
  if (value === null) audit.nulls.push(path);
  else if (value === '') audit.emptyStrings.push(path);
  else if (value === 0) audit.zeros.push(path);
  else if (value === false) audit.falseValues.push(path);
  else if (Array.isArray(value)) {
    if (value.length === 0) audit.emptyArrays.push(path);
    value.forEach((item, index) => inspectFields(item, path + '[' + index + ']', audit));
  } else if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) audit.emptyObjects.push(path);
    for (const [childKey, childValue] of entries) {
      inspectFields(childValue, path + '.' + childKey, audit);
    }
  }
  return audit;
}

function compareFieldPresence(left, right) {
  const a = new Set(left?.present || []);
  const b = new Set(right?.present || []);
  const leftTypes = new Map((left?.types || []).map(item => [item.path, item.type]));
  const rightTypes = new Map((right?.types || []).map(item => [item.path, item.type]));
  const shared = [...a].filter(path => b.has(path));
  const onlyState = (field, side, otherSide) => {
    const own = new Set(side?.[field] || []);
    const other = new Set(otherSide?.[field] || []);
    return [...own].filter(path => !other.has(path));
  };
  return {
    onlyYtDlp: [...a].filter(path => !b.has(path)),
    onlyGenDownload: [...b].filter(path => !a.has(path)),
    common: shared.length,
    onlyYtDlpCount: [...a].filter(path => !b.has(path)).length,
    onlyGenDownloadCount: [...b].filter(path => !a.has(path)).length,
    typeDifferences: shared.filter(path => leftTypes.get(path) !== rightTypes.get(path))
      .map(path => ({ path, ytDlpType: leftTypes.get(path), genDownloadType: rightTypes.get(path) })),
    valueStateDifferences: Object.fromEntries([
      'nulls', 'emptyStrings', 'emptyArrays', 'emptyObjects', 'zeros', 'falseValues'
    ].map(field => [field, {
      onlyYtDlp: onlyState(field, left, right),
      onlyGenDownload: onlyState(field, right, left)
    }]))
  };
}

function runYtDlp(url) {
  return new Promise(resolve => {
    const child = spawn(process.env.YTDLP_BINARY || 'yt-dlp', [
      '--no-warnings', '--no-playlist', '--skip-download', '--dump-single-json',
      '--js-runtimes', 'deno', '--socket-timeout', '15',
      '--extractor-retries', '2', '--retries', '1', '--fragment-retries', '1', '--', url
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stdoutBytes = 0;
    let stdoutOverflow = false;
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(30000, Number(process.env.YTDLP_METADATA_TIMEOUT_MS) || 180000));
    child.stdout.on('data', chunk => {
      if (stdoutBytes + chunk.length > MAX_PROVIDER_BYTES) {
        stdoutOverflow = true;
        child.kill('SIGKILL');
        return;
      }
      stdoutBytes += chunk.length;
      stdout += chunk.toString();
    });
    child.stderr.on('data', chunk => { if (stderr.length < 64 * 1024) stderr += chunk.toString(); });
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ status: 'error', error: error.message, metadata: null });
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (stdoutOverflow) return resolve({ status: 'error', exitCode: code, error: 'yt-dlp JSON exceeded the 16 MiB audit safety limit', metadata: null });
      if (code !== 0) return resolve({ status: 'error', exitCode: code, error: redactDiagnosticText(stderr.slice(-12000)), metadata: null });
      try {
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

async function readLimitedBody(response, maxBytes) {
  const declaredSize = Number(response.headers.get('content-length') || 0);
  if (declaredSize > maxBytes) throw new Error('GenDownload response exceeded the 16 MiB audit safety limit');
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let received = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      const chunk = Buffer.from(item.value || []);
      received += chunk.length;
      if (received > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('GenDownload response exceeded the 16 MiB audit safety limit');
      }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, received).toString('utf8');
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
    const raw = await readLimitedBody(response, MAX_PROVIDER_BYTES);
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = { nonJsonBody: raw }; }
    return {
      status: response.ok ? 'ok' : 'http_error',
      httpStatus: response.status,
      elapsedMs: Date.now() - startedAt,
      formatAudit: auditGenDownloadFormats(payload && Array.isArray(payload.formats) ? payload.formats : []),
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
        return parsed.origin + '/[path-redacted]' + (parsed.search ? '?[query-redacted]' : '');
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
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    purpose: 'Metadata-only provider comparison. No media files are downloaded.',
    supportRule: 'A platform is unsupported only after two distinct public links are explicitly rejected as unsupported by both yt-dlp and GenDownload. Temporary, access-restricted, deleted-content and ambiguous failures are inconclusive.',
    redaction: 'All returned metadata fields and array entries are retained. Media URLs are reduced to protocol and host; credential-like fields and diagnostic URL query strings are redacted. Null, absent, empty strings, empty arrays, empty objects, false and zero values plus type mismatches are audited separately.',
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
        const identity = fingerprintDistinctUrl(parsed.toString());
        if (!identity || seen.has(identity)) return false;
        seen.add(identity);
        return true;
      } catch { return false; }
    });

    console.log('Auditing', platform, 'with', urls.length, 'distinct link(s)');
    const samples = [];
    for (let index = 0; index < urls.length; index++) {
      const url = urls[index];
      const ytDlp = await runYtDlp(url);
      const genDownload = await runGenDownload(url);
      if (ytDlp.metadata) ytDlp.fieldAudit = inspectFields(ytDlp.metadata);
      if (genDownload.metadata) genDownload.fieldAudit = inspectFields(genDownload.metadata);
      const urlFingerprint = fingerprintDistinctUrl(url);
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
    fs.writeFileSync(EXCLUSIONS_PATH, JSON.stringify(exclusions, null, 2) + '\n');
    console.log('Added confirmed unsupported platforms to the exclusion registry:', newlyUnsupportedPlatforms.join(', '));
  }

  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  const summary = report.results.map(item => {
    if (item.status === 'skipped_unsupported') return item.platform + ': SKIPPED (confirmed unsupported)';
    const details = (item.samples || []).map(sample =>
      'yt-dlp=' + sample.ytDlp.status +
      (sample.ytDlp.extractor ? '(' + sample.ytDlp.extractor + ')' : '') +
      ', GenDownload=' + sample.genDownload.status +
      (sample.genDownload.httpStatus ? '(' + sample.genDownload.httpStatus + ')' : '') +
      (sample.genDownload.formatAudit
        ? '(usable=' + sample.genDownload.formatAudit.usableFormatCount + '/' + sample.genDownload.formatAudit.totalFormats +
          ', rejectedUrls=' + sample.genDownload.formatAudit.rejectedUrlCount +
          ', unknownType=' + sample.genDownload.formatAudit.unknownTypeCount + ')'
        : '')
    ).join(' | ');
    const providers = item.supportClassification?.providerClassifications || {};
    return item.platform + ': ' + item.status.toUpperCase() +
      ' [yt-dlp=' + (providers.ytDlp?.status || 'unknown') +
      ', GenDownload=' + (providers.genDownload?.status || 'unknown') + ']' +
      ' (' + (item.supportClassification?.qualifyingDistinctLinks || 0) + '/' +
      (item.supportClassification?.testedDistinctLinks || 0) + ' links explicitly rejected by both providers; minimum 2 and all must reject)' +
      (details ? ' — ' + details : '');
  });
  console.log(summary.join('\n'));
  console.log('Full redacted metadata report:', OUT);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
