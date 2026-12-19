'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { classifyExtractionFailure, shouldSkipProviderFallback } = require('../extraction-errors');
const { redactDiagnosticText: redact, sanitizeProviderRecord: sanitizeRecord } = require('../diagnostic-sanitizer');
const { DEFAULT_MAX_BYTES, readResponseTextLimited } = require('../bounded-response');

const CASES = [
  ['x', 'https://x.com/shimbosakura3/status/2129574262478692621'],
  ['douyin', 'https://www.douyin.com/video/7672709256164634612'],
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

const INDEPENDENT_GEN_PROBE_PLATFORMS = new Set(['douyin', 'spankbang']);
const GEN_DOWNLOAD_DISABLED_PLATFORMS = new Set(['tube8']);

const ACTIVE_CASES = process.env.PLATFORM_AUDIT_CASE
  ? CASES.filter(([platform]) => platform === String(process.env.PLATFORM_AUDIT_CASE).toLowerCase())
  : CASES;
if (process.env.PLATFORM_AUDIT_CASE && ACTIVE_CASES.length < 1) throw new Error('Unknown PLATFORM_AUDIT_CASE: ' + process.env.PLATFORM_AUDIT_CASE);
const OUT = process.env.PLATFORM_DOWNLOAD_AUDIT_OUT || '/tmp/platform-download-audit-' + (process.env.PLATFORM_AUDIT_CASE || 'all') + '.json';
const GEN_TIMEOUT = Math.max(30000, Number(process.env.GEN_DOWNLOAD_AUDIT_TIMEOUT_MS) || 300000);
const YTDLP_TIMEOUT = Math.max(30000, Number(process.env.YTDLP_DOWNLOAD_TIMEOUT_MS) || 180000);
const GEN_MEDIA_TIMEOUT = Math.max(30000, Number(process.env.GEN_DOWNLOAD_MEDIA_TIMEOUT_MS) || 180000);
const CLIP_SECONDS = Math.max(1, Math.min(10, Number(process.env.PLATFORM_TEST_CLIP_SECONDS) || 5));

function safeUrl(value) {
  try { const u = new URL(value); return u.origin + u.pathname; }
  catch { return '[invalid-url]'; }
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
async function toolVersion(command, args) {
  const result = await spawnBounded(command, args, 10000);
  if (result.code !== 0) return null;
  return String(result.stdout || result.stderr || '').split(/\r?\n/)[0].trim().slice(0, 160) || null;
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
  return /\b(HTTP Error 401|HTTP Error 403|HTTP Error 429|HTTP Error 451|status code 401|status code 403|status code 429|status code 451|Too Many Requests|Unauthorized|Forbidden)\b/i.test(String(value || ''));
}
function classifyEvidence(ytDlp, genDownload, primaryFailure) {
  if (ytDlp?.status === 'downloaded' || genDownload?.downloadStatus === 'downloaded') return 'verified_download';

  const genBlocked = genDownload?.extractionStatus === 'blocked' || genDownload?.downloadStatus === 'blocked';
  const ytBlocked = ytDlp?.status === 'blocked' || primaryFailure?.availability === 'restricted' || primaryFailure?.availability === 'private';
  const genTimedOut = Boolean(genDownload?.timedOut) ||
    /timeout|timed out|ETIMEDOUT|AbortError/i.test(String(genDownload?.error || ''));
  const ytTimedOut = Boolean(ytDlp?.timedOut) || ytDlp?.status === 'timeout' ||
    /timeout|timed out|ETIMEDOUT/i.test(String(ytDlp?.error || ''));

  // A primary access block plus a GenDownload timeout is inconclusive, not a
  // two-provider rejection. Concrete GenDownload stages take precedence over a
  // separate yt-dlp timeout so a stream 404 is not hidden by the primary error.
  if (genTimedOut && ytBlocked) return 'primary_access_block_gen_probe_inconclusive';
  if (genTimedOut) return 'transient_gen_timeout';
  if (genBlocked && ytBlocked) return 'both_provider_paths_explicitly_blocked';
  if (genBlocked) return 'gendownload_explicit_access_block';
  if (genDownload?.downloadStatus === 'failed' && genDownload?.extractionStatus === 'ok') return 'download_failed_after_successful_extraction';
  if (genDownload?.downloadStatus === 'no_video_format') return 'no_video_format_returned';
  if (genDownload?.downloadStatus === 'invalid_file' || ytDlp?.status === 'invalid_file') return 'invalid_media_output';
  if (Number(genDownload?.httpStatus) >= 500) return 'transient_provider_server_error';
  if (Number(genDownload?.httpStatus) === 422) return 'provider_rejected_single_sample';
  if (Number(genDownload?.httpStatus) === 404) return 'provider_content_not_found_single_sample';
  if (ytBlocked && (!genDownload || genDownload?.notAttempted)) return 'primary_explicit_access_block_no_fallback';
  if (ytTimedOut) return 'transient_ytdlp_timeout_or_network';
  if (genDownload?.notAttempted && genDownload?.reason === 'provider_marked_currently_broken') return 'gen_provider_marked_broken_no_fallback';
  return 'no_verified_download';
}
async function tryYtDlp(url, dir) {
  const output = path.join(dir, '%(id)s.%(ext)s');
  const result = await spawnBounded(process.env.YTDLP_BINARY || 'yt-dlp', [
    '--no-warnings', '--no-playlist', '--no-write-comments', '--retries', '0', '--fragment-retries', '0',
    '--js-runtimes', 'deno', '--extractor-retries', '2', '--socket-timeout', '15',
    '--download-sections', '*0-' + CLIP_SECONDS, '--force-keyframes-at-cuts',
    '-f', 'bestvideo*+bestaudio/best', '--merge-output-format', 'mp4', '--no-part', '--write-info-json',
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
    const body = await readResponseTextLimited(response, DEFAULT_MAX_BYTES);
    if (body.truncated) {
      return { ok: false, httpStatus: response.status, elapsedMs: Date.now() - started, error: 'provider_response_exceeded_16MiB', payload: null, blocked: [401, 403, 429, 451].includes(response.status) };
    }
    let payload;
    try { payload = JSON.parse(body.text); } catch { payload = { message: redact(body.text.slice(0, 2000)) }; }
    return {
      ok: response.ok, httpStatus: response.status, elapsedMs: Date.now() - started,
      payload: sanitizeRecord(payload), blocked: [401, 403, 429, 451].includes(response.status)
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
  const videos = formats.filter(format =>
    format && String(format.type || '').toLowerCase() === 'video' &&
    typeof format.url === 'string' && /^https:\/\//i.test(format.url));
  if (!videos.length) return { format: null, basis: 'no_video_format' };
  const withHeight = videos.map((format, index) => {
    const label = String(format.label || '');
    const match = label.match(/(?:^|\D)(\d{3,4})\s*p(?:\b|$)/i);
    return { format, index, height: match ? Number(match[1]) : null };
  }).filter(item => item.height !== null)
    .sort((a, b) => b.height - a.height || a.index - b.index);
  if (withHeight.length) return { format: withHeight[0].format, basis: 'highest_explicit_label_height' };
  return { format: videos[0], basis: videos.length === 1 ? 'single_provider_video_option' : 'provider_order_first_unlabeled_option' };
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
  const offeredVideoFormats = Array.isArray(extracted.payload && extracted.payload.formats)
    ? extracted.payload.formats.filter(item => item && String(item.type || '').toLowerCase() === 'video').length
    : 0;
  if (!format) return {
    extractionStatus: 'ok', downloadStatus: 'no_video_format',
    offeredVideoFormats, elapsedMs: extracted.elapsedMs, providerResponse: extracted.payload || null
  };
  const output = path.join(dir, 'gendownload-sample.mp4');
  const media = await spawnBounded(process.env.FFMPEG_BINARY || 'ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-i', format.url, '-t', String(CLIP_SECONDS), '-c', 'copy', '-movflags', '+faststart', output
  ], GEN_MEDIA_TIMEOUT);
  if (media.code !== 0) {
    const detail = media.error || media.stderr || (media.timedOut ? 'timeout_' + GEN_MEDIA_TIMEOUT + 'ms' : 'exit_' + media.code);
    return {
      extractionStatus: 'ok', downloadStatus: media.timedOut ? 'timeout' : (isRateOrAccessBlock(detail) ? 'blocked' : 'failed'),
      elapsedMs: extracted.elapsedMs, error: detail, providerLog: redact(media.stderr), providerResponse: extracted.payload || null
    };
  }
  const verified = await verifyVideo(output);
  return {
    extractionStatus: 'ok', downloadStatus: verified.ok ? 'downloaded' : 'invalid_file',
    elapsedMs: extracted.elapsedMs, label: String(format.label || '').slice(0, 80),
    selectionBasis: choice.basis, offeredVideoFormats,
    ext: String(format.ext || '').slice(0, 12), providerLog: redact(media.stderr), providerResponse: extracted.payload || null, ...verified
  };
}
(async () => {
  const [ytDlpVersion, ffmpegVersion, ffprobeVersion, denoVersion] = await Promise.all([
    toolVersion(process.env.YTDLP_BINARY || 'yt-dlp', ['--version']),
    toolVersion(process.env.FFMPEG_BINARY || 'ffmpeg', ['-version']),
    toolVersion(process.env.FFPROBE_BINARY || 'ffprobe', ['-version']),
    toolVersion(process.env.DENO_BINARY || 'deno', ['--version'])
  ]);
  const report = {
    schemaVersion: 1,
    environment: { os: process.platform, arch: process.arch, node: process.version, ytDlpVersion, ffmpegVersion, ffprobeVersion, denoVersion },
    generatedAt: new Date().toISOString(),
    maxProviderResponseBytes: DEFAULT_MAX_BYTES,
    purpose: 'Sequential best-available-quality real-download probe: at most ' + CLIP_SECONDS + ' seconds of media per sample; temporary files are deleted and never uploaded.',
    providerPolicy: 'yt-dlp is tested first. GenDownload is not used as an automatic fallback after explicit access restrictions. Tube8 is skipped because GenDownload currently marks it broken in its official supported-sites list. For Douyin and SpankBang, the audit may probe GenDownload independently against the same public URL only when yt-dlp reports an explicit access restriction; non-restriction failures use the configured fallback. No cookies or authentication are used, and this is a diagnostic comparison, not an access-control bypass. Other restricted cases do not invoke a second provider. One sample cannot authorize platform removal.',
    timeouts: { ytDlpMs: YTDLP_TIMEOUT, genDownloadMs: GEN_TIMEOUT, genMediaMs: GEN_MEDIA_TIMEOUT },
    total: ACTIVE_CASES.length,
    uniquePlatforms: new Set(ACTIVE_CASES.map(([platform]) => platform)).size,
    sampleCountsByPlatform: ACTIVE_CASES.reduce((counts, [platform]) => { counts[platform] = (counts[platform] || 0) + 1; return counts; }, {}),
    caseIsolation: process.env.PLATFORM_AUDIT_CASE || 'all',
    records: 'Retains yt-dlp sidecar metadata and stderr, complete sanitized GenDownload payload, FFmpeg stderr, FFprobe result, timeout, status and evidence classification. Credentials and signed URL query strings are redacted; media files are deleted after report creation. A single sample is never marked removable.',
    results: []
  };
  for (const [platform, url] of ACTIVE_CASES) {
    console.log('Testing ' + platform);
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'platform-' + platform + '-'));
    const started = Date.now();
    try {
      const ytDlp = await tryYtDlp(url, dir);
      const item = { platform, inputUrl: safeUrl(url), ytDlp: { ...ytDlp, elapsedMs: Date.now() - started } };
      const primaryDetail = [ytDlp.error, ytDlp.providerLog].filter(Boolean).join('\n');
      const primaryFailure = classifyExtractionFailure(platform, primaryDetail);
      item.primaryFailureCode = primaryFailure?.code || null;
      if (ytDlp.status === 'downloaded') {
        item.result = 'downloaded_by_ytdlp';
      } else if (GEN_DOWNLOAD_DISABLED_PLATFORMS.has(platform)) {
        item.genDownload = { notAttempted: true, reason: 'provider_marked_currently_broken' };
        item.result = 'primary_failed_gen_provider_marked_broken';
      } else if (ytDlp.status === 'blocked' || shouldSkipProviderFallback(primaryFailure)) {
        if (INDEPENDENT_GEN_PROBE_PLATFORMS.has(platform)) {
          item.genDownload = await tryGenDownload(url, dir);
          item.genDownload.providerMode = 'independent_capability_probe';
          item.result = item.genDownload.downloadStatus === 'downloaded'
            ? 'downloaded_by_gendownload'
            : (item.genDownload.extractionStatus === 'blocked' ? 'both_provider_paths_blocked' : 'primary_blocked_gen_probe_inconclusive');
        } else {
          item.genDownload = {notAttempted: true, reason: primaryFailure?.code || 'primary_access_restriction'};
          item.result = 'primary_blocked_no_fallback';
        }
      } else {
        item.genDownload = await tryGenDownload(url, dir);
        item.result = item.genDownload.downloadStatus === 'downloaded'
          ? 'downloaded_by_gendownload'
          : (item.genDownload.extractionStatus === 'blocked' ? 'stopped_after_gendownload_block' : 'no_verified_download');
      }
      item.evidenceClass = classifyEvidence(ytDlp, item.genDownload, primaryFailure);
      item.removalCandidate = false;
      item.removalDecision = 'insufficient_evidence_single_sample';
      report.results.push(item);
      console.log(platform + ': ' + item.result);
    } catch (error) {
      report.results.push({ platform, inputUrl: safeUrl(url), result: 'harness_error', error: redact(error.message) });
      console.log(platform + ': harness_error');
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  const successes = report.results.filter(item => item.result && item.result.startsWith('downloaded_')).length;
  console.log('Verified downloads: ' + successes + '/' + report.total);
  console.log('Redacted report: ' + OUT);
})().catch(error => {
  console.error(redact(error.message));
  process.exitCode = 1;
});
