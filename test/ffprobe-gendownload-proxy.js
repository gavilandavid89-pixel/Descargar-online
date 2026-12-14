'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const { isAllowedGenDownloadStreamUrl } = require('../gendownload-policy');
const { probeGenDownloadStream } = require('../gendownload-remote-probe');

const TEST_URL = process.env.TEST_YOUTUBE_URL ||
  'https://youtube.com/shorts/pTJMjGRxyUI?si=RaC_PePXrRGhckiB';
const MAX_STREAM_BYTES = 512 * 1024 * 1024;
const MAX_PROBE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 4;

function isPublicIpv4(address) {
  if (net.isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168)) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

async function fetchNativeValidated(initialUrl, headers, signal, stages) {
  let current = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' || !isAllowedGenDownloadStreamUrl(current)) {
      throw new Error('Native fetch URL rejected by GenDownload host policy');
    }
    stages.push('dns_validate_start');
    const records = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
    const ipv4 = records.filter(record => record.family === 4);
    if (!ipv4.length || ipv4.some(record => !isPublicIpv4(record.address))) {
      throw new Error('Native fetch destination did not resolve to a public IPv4');
    }
    stages.push('dns_validate_public');
    const response = await fetch(current, { method: 'GET', headers, redirect: 'manual', signal });
    stages.push('native_fetch_response_' + response.status);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location || redirects === MAX_REDIRECTS) throw new Error('Native fetch redirect limit exceeded');
      current = new URL(location, current).toString();
      if (!isAllowedGenDownloadStreamUrl(current)) throw new Error('Native fetch redirect target rejected');
      continue;
    }
    return { response, finalHost: parsed.hostname };
  }
  throw new Error('Native fetch could not resolve redirect chain');
}

async function extractVideoChoice() {
  const extract = await fetch('https://gendownload.com/api/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ url: TEST_URL }),
    redirect: 'error',
    signal: AbortSignal.timeout(65000)
  });
  if (!extract.ok) throw new Error('GenDownload extraction HTTP ' + extract.status);
  const payload = await extract.json();
  const choices = (payload.formats || [])
    .filter(item => String(item?.type || '').toLowerCase() === 'video' &&
      typeof item.url === 'string' && isAllowedGenDownloadStreamUrl(item.url))
    .map((item, providerIndex) => ({
      item,
      providerIndex,
      label: String(item.label || ''),
      ext: String(item.ext || 'mp4').toLowerCase(),
      height: Number((String(item.label || '').match(/(\d{3,4})\s*p/i) || [])[1] || 0)
    }))
    .sort((a, b) => b.height - a.height);
  const selected = choices.find(item => item.height >= 720) || choices[0];
  if (!selected) throw new Error('No allowlisted GenDownload video stream');
  return selected;
}

async function main() {
  const selected = await extractVideoChoice();
  const started = Date.now();
  const probe = await probeGenDownloadStream(selected.item.url, {
    timeoutMs: 20000,
    maxBytes: MAX_PROBE_BYTES
  });

  // Wait close to the two-minute format-token lifetime before reopening the
  // same signed URL. This mirrors the user's time to choose a quality.
  const selectionDelayMs = 90000;
  const downloadReadLimit = 1024 * 1024;
  await new Promise(resolve => setTimeout(resolve, selectionDelayMs));

  const downloadAbort = new AbortController();
  const downloadTimer = setTimeout(() => downloadAbort.abort(), 240000);
  const downloadStages = [];
  let downloadStatus = null;
  let downloadHost = null;
  let downloadBytes = 0;
  let downloadComplete = false;
  let downloadError = null;
  try {
    const { response, finalHost } = await fetchNativeValidated(
      selected.item.url,
      {
        'User-Agent': 'MediaGrabPro/1.0',
        Accept: 'video/mp4,video/webm,application/octet-stream;q=0.9,*/*;q=0.1',
        'Accept-Encoding': 'identity'
      },
      downloadAbort.signal,
      downloadStages
    );
    downloadStatus = response.status;
    downloadHost = finalHost;
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Native fetch download HTTP ' + downloadStatus);
    }
    const reader = response.body.getReader();
    try {
      while (downloadBytes < downloadReadLimit) {
        const next = await reader.read();
        if (next.done) {
          downloadComplete = true;
          break;
        }
        downloadBytes += next.value?.byteLength || 0;
        if (downloadBytes > MAX_STREAM_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error('Native fetch download exceeded byte limit');
        }
      }
      if (!downloadComplete) await reader.cancel().catch(() => {});
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  } catch (error) {
    downloadError = error.message;
  } finally {
    clearTimeout(downloadTimer);
    downloadAbort.abort();
  }

  const report = {
    success: Boolean(
      probe.video.width > 0 && probe.video.height > 0 &&
      probe.probeBytes > 0 && probe.probeBytes <= MAX_PROBE_BYTES &&
      downloadStatus >= 200 && downloadStatus < 300 &&
      downloadBytes >= downloadReadLimit && !downloadError
    ),
    elapsedMs: Date.now() - started,
    selectedTier: selected.label,
    selectedProviderIndex: selected.providerIndex,
    sameSignedUrlReusedAfterProbe: true,
    selectionDelayMs,
    probeBytes: probe.probeBytes,
    probeHttpStatus: probe.upstreamStatus,
    probeRedirectFinalHost: probe.finalHost,
    probeRangeHeader: probe.rangeHeader,
    probeRangeRequested: Boolean(probe.rangeHeader),
    probeContentRange: probe.contentRange,
    probeAcceptRanges: probe.acceptRanges,
    probeRangeSupportedByOrigin: probe.rangeSupported,
    probeRequestCount: probe.requestCount,
    sameUrlDownloadHttpStatus: downloadStatus,
    sameUrlDownloadRedirectFinalHost: downloadHost,
    sameUrlDownloadBytes: downloadBytes,
    sameUrlDownloadComplete: downloadComplete,
    sameUrlDownloadReadLimit: downloadReadLimit,
    video: probe.video,
    audio: probe.audio,
    probeElapsedMs: probe.elapsedMs,
    probeByteBudget: MAX_PROBE_BYTES,
    sameUrlDownloadByteLimit: MAX_STREAM_BYTES,
    probeRequestStages: probe.requestStages,
    sameUrlDownloadError: downloadError,
    sameUrlDownloadRequestStages: downloadStages,
    downloadImplementation: 'Node native fetch with manual redirect validation'
  };
  console.log('GEN_DOWNLOAD_PROXY_FFPROBE_RESULT ' + JSON.stringify(report));
  if (!report.success) throw new Error('Remote FFprobe plus same-URL native-fetch reopen did not pass');
}

main().catch(error => {
  console.error('GEN_DOWNLOAD_PROXY_FFPROBE_FAILED ' + error.message);
  process.exitCode = 1;
});
