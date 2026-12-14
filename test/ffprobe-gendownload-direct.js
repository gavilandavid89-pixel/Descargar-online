const { spawn } = require('node:child_process');

const TEST_URL = process.env.TEST_YOUTUBE_URL ||
  'https://youtube.com/shorts/pTJMjGRxyUI?si=RaC_PePXrRGhckiB';
const MAX_PROBE_MS = 30000;

function runFfprobe(inputUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFPROBE_BINARY || 'ffprobe', [
      '-hide_banner',
      '-loglevel', 'debug',
      '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration,size',
      '-of', 'json',
      inputUrl
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('FFprobe timeout after ' + MAX_PROBE_MS + ' ms'));
    }, MAX_PROBE_MS);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    }

    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => {
      // Keep enough trace for byte/request diagnostics, but never print the URL.
      stderr = (stderr + chunk.toString()).slice(-2_000_000);
    });
    child.on('error', error => finish(error));
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const safeTail = stderr.split('\n')
          .filter(line => !/https?:\/\//i.test(line))
          .slice(-35).join('\n');
        return finish(new Error('FFprobe exited code=' + code + ' signal=' + (signal || 'none') + ':\n' + safeTail));
      }
      try {
        const data = JSON.parse(stdout);
        const stats = [...stderr.matchAll(/Statistics:\s+(\d+)\s+bytes read,\s+(\d+)\s+seeks?/g)];
        const bytesRead = stats.length ? Number(stats[stats.length - 1][1]) : null;
        const seekCount = stats.length ? Number(stats[stats.length - 1][2]) : null;
        const rangeRequests = (stderr.match(/Range:\s*bytes=/gi) || []).length;
        const httpStatuses = [...stderr.matchAll(/HTTP\/\d(?:\.\d)?\s+(\d{3})/g)].map(m => Number(m[1]));
        finish(null, { data, bytesRead, seekCount, rangeRequests, httpStatuses });
      } catch (error) {
        finish(new Error('Could not parse FFprobe output: ' + error.message));
      }
    });
  });
}

async function main() {
  const control = await runFfprobe('https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4');
  const controlVideo = (control.data.streams || []).find(stream => stream.codec_type === 'video');
  console.log('FFPROBE_REMOTE_CONTROL ' + JSON.stringify({
    success: Boolean(controlVideo && controlVideo.width > 0 && controlVideo.height > 0),
    bytesRead: control.bytesRead,
    statusCodes: control.httpStatuses,
    width: controlVideo?.width || null,
    height: controlVideo?.height || null
  }));
  const response = await fetch('https://gendownload.com/api/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ url: TEST_URL }),
    signal: AbortSignal.timeout(65000),
    redirect: 'error'
  });
  if (!response.ok) throw new Error('GenDownload API HTTP ' + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload.formats)) throw new Error('GenDownload returned no formats array');

  const candidates = payload.formats
    .filter(item => String(item?.type || '').toLowerCase() === 'video' && typeof item?.url === 'string')
    .map(item => {
      const label = String(item.label || '');
      const height = Number((label.match(/(\d{3,4})\s*p/i) || [])[1] || 0);
      return { item, height, label };
    })
    .sort((a, b) => b.height - a.height);

  const selected = candidates.find(entry => entry.height >= 720) || candidates[0];
  if (!selected) throw new Error('No usable video stream URL in GenDownload response');

  const streamUrl = new URL(selected.item.url);
  if (streamUrl.protocol !== 'https:' ||
      !['gendownload.com', 'www.gendownload.com', 'dl.gendownload.com'].includes(streamUrl.hostname)) {
    throw new Error('Stream URL host is outside the isolated probe allowlist: ' + streamUrl.hostname);
  }

  console.log('GEN_DOWNLOAD_DIRECT_FFPROBE_START');
  console.log(JSON.stringify({
    selectedLabel: selected.label || 'unknown',
    selectedHeightFromLabel: selected.height || null,
    declaredSizeBytes: Number(selected.item.filesize) || null,
    streamHost: streamUrl.hostname
  }));

  const started = Date.now();
  const result = await runFfprobe(streamUrl.toString());
  const elapsedMs = Date.now() - started;
  const video = (result.data.streams || []).find(stream => stream.codec_type === 'video');
  const audio = (result.data.streams || []).find(stream => stream.codec_type === 'audio');

  const report = {
    success: Boolean(video && video.width > 0 && video.height > 0),
    elapsedMs,
    bytesReadFromFfprobeTrace: result.bytesRead,
    seekCountFromFfprobeTrace: result.seekCount,
    rangeRequestsObserved: result.rangeRequests,
    httpStatusesObserved: result.httpStatuses,
    video: video ? {
      codec: video.codec_name || null,
      width: video.width || null,
      height: video.height || null,
      frameRate: video.r_frame_rate || null
    } : null,
    audio: audio ? { codec: audio.codec_name || null } : null,
    durationSeconds: Number(result.data.format?.duration) || null,
    formatSizeBytes: Number(result.data.format?.size) || null
  };
  console.log('GEN_DOWNLOAD_DIRECT_FFPROBE_RESULT ' + JSON.stringify(report));
  if (!report.success) throw new Error('FFprobe did not discover valid video dimensions');
}

main().catch(error => {
  console.error('GEN_DOWNLOAD_DIRECT_FFPROBE_FAILED ' + error.message);
  process.exitCode = 1;
});
