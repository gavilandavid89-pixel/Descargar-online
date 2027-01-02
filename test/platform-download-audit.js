'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { classifyPlatformSupport, fingerprintDistinctUrl } = require('../platform-support-classifier');
const { getGenDownloadFormatType, inspectGenDownloadStreamUrl } = require('../gendownload-policy');
const { auditGenDownloadFormats, getGenDownloadFormatHeight } = require('../gendownload-format-audit');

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
  ['xnxx', 'http://www.xnxx.com/video-55awb78/skyrim_test_video'],
  ['xnxx', 'http://video.xnxx.com/video1135332/lida_naked_funny_actress_5_']
];

const PLATFORM_AUDIT_CASE = String(process.env.PLATFORM_AUDIT_CASE || '').toLowerCase();
const EXCLUSIONS_PATH = process.env.PLATFORM_AUDIT_EXCLUSIONS_PATH || path.join(__dirname, 'platform-audit-exclusions.json');
const OUT = process.env.PLATFORM_DOWNLOAD_AUDIT_OUT || '/tmp/platform-download-audit-' + (process.env.PLATFORM_AUDIT_CASE || 'all') + '.json';
const GEN_TIMEOUT = Math.max(30000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 300000);
const YTDLP_TIMEOUT = Math.max(30000, Number(process.env.YTDLP_DOWNLOAD_TIMEOUT_MS) || 180000);
const GEN_MEDIA_TIMEOUT = Math.max(30000, Number(process.env.GEN_DOWNLOAD_MEDIA_TIMEOUT_MS) || 180000);
const CLIP_SECONDS = Math.max(1, Math.min(10, Number(process.env.PLATFORM_TEST_CLIP_SECONDS) || 5));

function safeUrl(value) {
  try { const u = new URL(value); return u.origin + u.pathname; }
  catch { return '[invalid-url]'; }
}
function redact(value) {
  return String(value || '')
    .replace(/https?:\/\/[^\s'"<>]+/gi, match => {
      try { const u = new URL(match); return u.origin + '/[path-redacted]' + (u.search ? '?[query-redacted]' : ''); }
      catch { return '[url-redacted]'; }
    })
    .replace(/(cookie|authorization|token|signature|password|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
}
function sanitizeRecord(value, key = '') {
  if (/(^|_)(cookie|cookies|authorization|token|signature|password|api[_-]?key|secret)(_|$)/i.test(key)) return '[redacted]';
  if (typeof value === 'string') {
    if (/(^|_)(url|uri|manifest)(_|$)/i.test(key)) {
      try { const u = new URL(value); return u.origin + '/[path-redacted]' + (u.search ? '?[query-redacted]' : ''); } catch {}
    }
    return redact(value);
  }
  if (Array.isArray(value)) return value.map(item => sanitizeRecord(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) out[childKey] = sanitizeRecord(childValue, childKey);
    return out;
  }
  return value;
}
function spawnBounded(command, args, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < 16 * 1024 * 1024) stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { if (stderr.length < 4 * 1024 * 1024) stderr += chunk.toString(); });
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ code: null, timedOut, error: redact(error.message), stderr: redact(stderr), stdout });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, timedOut, stderr: redact(stderr), stdout });
    });
  });
}
async function verifyVideo(file) {
  let stat;
  try { stat = await fs.promises.stat(file); }
  catch { return { ok: false, error: 'output_file_missing' }; }
  const probe = await spawnBounded(process.env.FFPROBE_BINARY || 'ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height',
    '-of', 'json', file
  ], 20000);
  if (probe.code !== 0) return { ok: false, bytes: stat.size, error: probe.stderr || 'ffprobe_failed' };
  try {
    const parsed = JSON.parse(probe.stdout);
    const video = (parsed.streams || []).find(stream => stream.codec_type === 'video');
    if (!video) return { ok: false, bytes: stat.size, error: 'no_video_stream' };
    return {
      ok: true, bytes: stat.size,
      durationSeconds: Number(parsed.format && parsed.format.duration || 0) || null,
      width: Number(video.width || 0) || null,
      height: Number(video.height || 0) || null
    };
  } catch { return { ok: false, bytes: stat.size, error: 'ffprobe_json_invalid' }; }
}
function isRateOrAccessBlock(value) {
  return /\b(HTTP Error 403|HTTP Error 429|status code 403|status code 429|Too Many Requests|Forbidden)\b/i.test(String(value || ''));
}
async function tryYtDlp(url, dir) {
  const output = path.join(dir, '%(id)s.%(ext)s');
  const result = await spawnBounded(process.env.YTDLP_BINARY || 'yt-dlp', [
    '--no-warnings', '--no-playlist', '--retries', '1', '--fragment-retries', '1',
    '--extractor-retries', '2', '--js-runtimes', 'deno', '--socket-timeout', '15',
    '--download-sections', '*0-' + CLIP_SECONDS,
    // Prefer a single muxed file; only combine separate tracks when no muxed
    // format is available. Cutting uses stream copy without forced keyframes.
    '-f', 'best/bestvideo+bestaudio', '--no-part', '--write-info-json',
    '-o', output, '--', url
  ], YTDLP_TIMEOUT);
  const files = (await fs.promises.readdir(dir)).filter(name => /\.(mp4|mkv|webm|mov)$/i.test(name));
  if (result.code === 0 && files.length) {
    const mediaPath = path.join(dir, files[0]);
    let metadata = null;
    try { metadata = sanitizeRecord(JSON.parse(await fs.promises.readFile(mediaPath.replace(/\.[^.]+$/, '.info.json'), 'utf8'))); } catch {}
    const verified = await verifyVideo(mediaPath);
    return { status: verified.ok ? 'downloaded' : 'invalid_file', metadata, providerLog: redact(result.stderr), ...verified };
  }
  const detail = result.error || result.stderr || (result.timedOut ? 'timeout_' + YTDLP_TIMEOUT + 'ms' : 'exit_' + result.code);
  return {
    status: result.timedOut ? 'timeout' : (isRateOrAccessBlock(detail) ? 'blocked' : 'failed'),
    error: detail, providerLog: redact(result.stderr)
  };
}
async function callGenDownload(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEN_TIMEOUT);
  const started = Date.now();
  try {
    const response = await fetch('https://gendownload.com/api/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url }), redirect: 'error', signal: controller.signal
    });
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); } catch { payload = { message: redact(raw.slice(0, 2000)) }; }
    return {
      ok: response.ok, httpStatus: response.status, elapsedMs: Date.now() - started,
      payload: sanitizeRecord(payload), blocked: response.status === 403 || response.status === 429
    };
  } catch (error) {
    return {
      ok: false, elapsedMs: Date.now() - started,
      error: error.name === 'AbortError' ? 'timeout_' + GEN_TIMEOUT + 'ms' : redact(error.message),
      payload: null
    };
  } finally { clearTimeout(timer); }
}
function chooseGenVideoFormat(payload) {
  const formats = Array.isArray(payload && payload.formats) ? payload.formats : [];
  const formatAudit = auditGenDownloadFormats(formats);
  const videos = formats.map((format, index) => ({
    format, index, kind: getGenDownloadFormatType(format),
    urlPolicy: inspectGenDownloadStreamUrl(format?.url),
    height: getGenDownloadFormatHeight(format)
  })).filter(item => item.kind === 'video' && item.urlPolicy.allowed);
  if (!videos.length) return { format: null, basis: 'no_usable_video_format', formatAudit };
  const withHeight = videos.filter(item => item.height > 0)
    .sort((a, b) => b.height - a.height || a.index - b.index);
  if (withHeight.length) return {
    format: withHeight[0].format, basis: 'highest_known_height', formatAudit,
    selectedProviderIndex: withHeight[0].index, selectedHeight: withHeight[0].height
  };
  return {
    format: videos[0].format,
    basis: videos.length === 1 ? 'single_provider_video_option' : 'provider_order_first_unlabeled_option',
    formatAudit, selectedProviderIndex: videos[0].index, selectedHeight: null
  };
}
async function tryGenDownload(url, dir) {
  const extracted = await callGenDownload(url);
  if (!extracted.ok) {
    return {
      extractionStatus: extracted.blocked ? 'blocked' : (extracted.httpStatus ? 'http_' + extracted.httpStatus : 'failed'),
      httpStatus: extracted.httpStatus || null, elapsedMs: extracted.elapsedMs,
      error: redact((extracted.payload && extracted.payload.message) || extracted.error || 'no_error_message'), providerResponse: extracted.payload || null
    };
  }
  const choice = chooseGenVideoFormat(extracted.payload);
  const format = choice.format;
  const formatAudit = choice.formatAudit;
  const offeredVideoFormats = formatAudit.usableVideoFormatCount;
  if (!format) return {
    extractionStatus: 'ok', downloadStatus: 'no_usable_video_format',
    offeredVideoFormats, formatAudit, elapsedMs: extracted.elapsedMs,
    providerResponse: extracted.payload || null
  };
  const output = path.join(dir, 'gendownload-sample.mp4');
  const media = await spawnBounded(process.env.FFMPEG_BINARY || 'ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-user_agent', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
    '-i', format.url, '-t', String(CLIP_SECONDS), '-c', 'copy', '-movflags', '+faststart', output
  ], GEN_MEDIA_TIMEOUT);
  if (media.code !== 0) {
    const detail = media.error || media.stderr || (media.timedOut ? 'timeout_' + GEN_MEDIA_TIMEOUT + 'ms' : 'exit_' + media.code);
    return {
      extractionStatus: 'ok', downloadStatus: media.timedOut ? 'timeout' : (isRateOrAccessBlock(detail) ? 'blocked' : 'failed'),
      selectedProviderIndex: choice.selectedProviderIndex, selectedHeight: choice.selectedHeight,
      formatAudit, elapsedMs: extracted.elapsedMs, error: detail, providerLog: redact(media.stderr), providerResponse: extracted.payload || null
    };
  }
  const verified = await verifyVideo(output);
  return {
    extractionStatus: 'ok', downloadStatus: verified.ok ? 'downloaded' : 'invalid_file',
    elapsedMs: extracted.elapsedMs, label: String(format.label || format.format_note || '').slice(0, 80),
    selectionBasis: choice.basis, selectedProviderIndex: choice.selectedProviderIndex,
    selectedHeight: choice.selectedHeight, offeredVideoFormats, formatAudit,
    ext: String(format.ext || format.extension || '').slice(0, 12),
    providerLog: redact(media.stderr), providerResponse: extracted.payload || null, ...verified
  };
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
    grouped.get(platform).push(...(Array.isArray(values) ? values : [values]));
  }
  if (PLATFORM_AUDIT_CASE) {
    if (!grouped.has(PLATFORM_AUDIT_CASE)) throw new Error('Unknown PLATFORM_AUDIT_CASE: ' + PLATFORM_AUDIT_CASE);
    for (const platform of [...grouped.keys()]) if (platform !== PLATFORM_AUDIT_CASE) grouped.delete(platform);
  }

  const report = {
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    purpose: 'Independent real-download probes for both providers. At most ' + CLIP_SECONDS + ' seconds per provider/link; temporary media is deleted after each sample.',
    providerPolicy: 'yt-dlp and GenDownload are tested independently for every distinct public link. A platform is unsupported only after both explicitly reject two distinct links. Temporary, access-restricted, deleted-content and ambiguous failures are inconclusive.',
    timeouts: { ytDlpMs: YTDLP_TIMEOUT, genDownloadMs: GEN_TIMEOUT, genMediaMs: GEN_MEDIA_TIMEOUT },
    total: grouped.size,
    caseIsolation: PLATFORM_AUDIT_CASE || 'all',
    excludedPlatforms: [...excludedPlatforms],
    results: []
  };

  for (const [platform, inputUrls] of grouped) {
    if (excludedPlatforms.has(platform)) {
      console.log(platform + ': SKIPPED (confirmed unsupported)');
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

    const samples = [];
    for (let index = 0; index < urls.length; index++) {
      const url = urls[index];
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'platform-' + platform + '-'));
      const started = Date.now();
      try {
        console.log('Testing ' + platform + ' link ' + (index + 1) + '/' + urls.length);
        const ytDlpDir = path.join(dir, 'yt-dlp');
        const genDownloadDir = path.join(dir, 'gendownload');
        await fs.promises.mkdir(ytDlpDir, { recursive: true });
        await fs.promises.mkdir(genDownloadDir, { recursive: true });
        const ytDlp = await tryYtDlp(url, ytDlpDir).catch(error => ({
          status: 'unknown', error: redact(error.message)
        }));
        const genDownload = await tryGenDownload(url, genDownloadDir).catch(error => ({
          extractionStatus: 'unknown', downloadStatus: 'unknown', error: redact(error.message)
        }));
        samples.push({
          sample: index + 1,
          inputUrl: safeUrl(url),
          urlFingerprint: fingerprintDistinctUrl(url),
          ytDlp: { ...ytDlp, elapsedMs: Number(ytDlp.elapsedMs || 0) },
          genDownload: { ...genDownload, elapsedMs: Number(genDownload.elapsedMs || 0) },
          totalElapsedMs: Date.now() - started
        });
      } catch (error) {
        samples.push({
          sample: index + 1, inputUrl: safeUrl(url),
          urlFingerprint: fingerprintDistinctUrl(url),
          ytDlp: { status: 'unknown', error: redact(error.message) },
          genDownload: { status: 'unknown', error: redact(error.message) },
          totalElapsedMs: Date.now() - started
        });
      } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    }

    const supportClassification = classifyPlatformSupport(samples);
    const genFormatCounts = samples.reduce((total, sample) => {
      const audit = sample.genDownload?.formatAudit;
      if (audit) {
        total.usable += Number(audit.usableFormatCount || 0);
        total.total += Number(audit.totalFormats || 0);
        total.auditedSamples++;
      }
      return total;
    }, { usable: 0, total: 0, auditedSamples: 0 });
    report.results.push({
      platform, status: supportClassification.status,
      supportClassification, samples,
      ytDlp: samples[0]?.ytDlp || null,
      genDownload: samples[0]?.genDownload || null
    });
    console.log(platform + ': ' + supportClassification.status.toUpperCase() +
      ' [yt-dlp=' + supportClassification.providerClassifications.ytDlp.status +
      ', GenDownload=' + supportClassification.providerClassifications.genDownload.status + ']' +
      ' (GenDownload usable formats=' + (genFormatCounts.auditedSamples ? genFormatCounts.usable + '/' + genFormatCounts.total : 'n/a') + '; ' +
      supportClassification.qualifyingDistinctLinks + '/' + supportClassification.testedDistinctLinks +
      ' links explicitly rejected by both providers; minimum 2 and all must reject)');
  }

  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log('Redacted real-download report:', OUT);
})().catch(error => {
  console.error(redact(error.message));
  process.exitCode = 1;
});
