'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CASES = [
  ['x', 'https://x.com/i/broadcasts/1ZkKzeyrPbaxv'],
  ['douyin', 'https://www.douyin.com/video/6961737553342991651'],
  ['reddit', 'https://www.reddit.com/r/aww/comments/90bu6w/heat_index_was_110_degrees_so_we_offered_him_a/'],
  ['xhamster', 'https://xhamster.com/videos/britney-spears-sexy-booty-2221348?hd='],
  ['pornhub', 'https://www.pornhub.com/view_video.php?viewkey=648719015'],
  ['xvideos', 'https://www.xvideos.com/video.ucuvbkfda4e/a_beautiful_red-haired_stranger_was_refused_but_still_came_to_my_room_for_sex'],
  ['redgifs', 'https://www.redgifs.com/watch/squeakyhelplesswisent'],
  ['redtube', 'https://www.redtube.com/38864951'],
  ['youporn', 'https://www.youporn.com/watch/505835/sex-ed-is-it-safe-to-masturbate-daily/'],
  ['tube8', 'https://www.tube8.com/teen/kasia-music-video/229795/'],
  ['spankbang', 'https://spankbang.com/56b3d/video/the+slut+maker+hmv'],
  ['eporner', 'https://www.eporner.com/hd-porn/95008/Infamous-Tiffany-Teen-Strip-Tease-Video/'],
  ['tnaflix', 'https://www.tnaflix.com/teen-porn/Educational-xxx-video/video6538'],
  ['xnxx', 'https://www.xnxx.com/video-55awb78/skyrim_test_video'],
  ['vimeo', 'https://vimeo.com/144579403/ec02229140']
];

const OUT = process.env.PLATFORM_DOWNLOAD_AUDIT_OUT || '/tmp/platform-download-audit.json';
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
    .replace(/https?:\/\/[^\s'"<>]+/gi, match => safeUrl(match))
    .replace(/(cookie|authorization|token|signature|password|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
}
function spawnBounded(command, args, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < 128 * 1024) stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { if (stderr.length < 48 * 1024) stderr += chunk.toString(); });
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ code: null, timedOut, error: redact(error.message), stderr: redact(stderr), stdout });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, timedOut, stderr: redact(stderr.slice(-12000)), stdout });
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
    '--no-warnings', '--no-playlist', '--retries', '0', '--fragment-retries', '0',
    '--extractor-retries', '0', '--socket-timeout', '30',
    '--download-sections', '*0-' + CLIP_SECONDS, '--force-keyframes-at-cuts',
    '-f', 'worst[ext=mp4]/worst', '--merge-output-format', 'mp4', '--no-part',
    '-o', output, '--', url
  ], YTDLP_TIMEOUT);
  const files = (await fs.promises.readdir(dir)).filter(name => /\.(mp4|mkv|webm|mov)$/i.test(name));
  if (result.code === 0 && files.length) {
    const verified = await verifyVideo(path.join(dir, files[0]));
    return verified.ok ? { status: 'downloaded', ...verified } : { status: 'invalid_file', ...verified };
  }
  const detail = result.error || result.stderr || (result.timedOut ? 'timeout_' + YTDLP_TIMEOUT + 'ms' : 'exit_' + result.code);
  return {
    status: result.timedOut ? 'timeout' : (isRateOrAccessBlock(detail) ? 'blocked' : 'failed'),
    error: detail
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
      payload, blocked: response.status === 403 || response.status === 429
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
  if (!videos.length) return null;
  const knownSizes = videos.filter(format => Number.isFinite(Number(format.filesize)) && Number(format.filesize) > 0)
    .sort((a, b) => Number(a.filesize) - Number(b.filesize));
  return knownSizes[0] || videos[videos.length - 1];
}
async function tryGenDownload(url, dir) {
  const extracted = await callGenDownload(url);
  if (!extracted.ok) {
    return {
      extractionStatus: extracted.blocked ? 'blocked' : (extracted.httpStatus ? 'http_' + extracted.httpStatus : 'failed'),
      httpStatus: extracted.httpStatus || null, elapsedMs: extracted.elapsedMs,
      error: redact((extracted.payload && extracted.payload.message) || extracted.error || 'no_error_message')
    };
  }
  const format = chooseGenVideoFormat(extracted.payload);
  if (!format) return { extractionStatus: 'ok', downloadStatus: 'no_video_format', elapsedMs: extracted.elapsedMs };
  const output = path.join(dir, 'gendownload-sample.mp4');
  const media = await spawnBounded(process.env.FFMPEG_BINARY || 'ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-i', format.url, '-t', String(CLIP_SECONDS), '-c', 'copy', '-movflags', '+faststart', output
  ], GEN_MEDIA_TIMEOUT);
  if (media.code !== 0) {
    const detail = media.error || media.stderr || (media.timedOut ? 'timeout_' + GEN_MEDIA_TIMEOUT + 'ms' : 'exit_' + media.code);
    return {
      extractionStatus: 'ok', downloadStatus: media.timedOut ? 'timeout' : (isRateOrAccessBlock(detail) ? 'blocked' : 'failed'),
      elapsedMs: extracted.elapsedMs, error: detail
    };
  }
  const verified = await verifyVideo(output);
  return {
    extractionStatus: 'ok', downloadStatus: verified.ok ? 'downloaded' : 'invalid_file',
    elapsedMs: extracted.elapsedMs, label: String(format.label || '').slice(0, 80),
    ext: String(format.ext || '').slice(0, 12), ...verified
  };
}
(async () => {
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    purpose: 'Sequential real-download smoke test: at most ' + CLIP_SECONDS + ' seconds of media per sample; temporary files are deleted and never uploaded.',
    providerPolicy: 'yt-dlp first; GenDownload only after a non-blocking yt-dlp failure. Stop on 403/429 and never retry the same platform.',
    timeouts: { ytDlpMs: YTDLP_TIMEOUT, genDownloadMs: GEN_TIMEOUT, genMediaMs: GEN_MEDIA_TIMEOUT },
    total: CASES.length,
    results: []
  };
  for (const [platform, url] of CASES) {
    console.log('Testing ' + platform);
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'platform-' + platform + '-'));
    const started = Date.now();
    try {
      const ytDlp = await tryYtDlp(url, dir);
      const item = { platform, inputUrl: safeUrl(url), ytDlp: { ...ytDlp, elapsedMs: Date.now() - started } };
      if (ytDlp.status === 'downloaded') {
        item.result = 'downloaded_by_ytdlp';
      } else if (ytDlp.status === 'blocked') {
        item.result = 'stopped_after_access_block';
      } else {
        item.genDownload = await tryGenDownload(url, dir);
        item.result = item.genDownload.downloadStatus === 'downloaded'
          ? 'downloaded_by_gendownload'
          : (item.genDownload.extractionStatus === 'blocked' ? 'stopped_after_gendownload_block' : 'no_verified_download');
      }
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
