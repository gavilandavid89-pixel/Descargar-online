'use strict';

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const { spawn } = require('node:child_process');
const { isAllowedGenDownloadStreamUrl } = require('../gendownload-policy');

const TEST_URL = process.env.TEST_YOUTUBE_URL ||
  'https://youtube.com/shorts/pTJMjGRxyUI?si=RaC_PePXrRGhckiB';
const MAX_STREAM_BYTES = 512 * 1024 * 1024;
const MAX_PROBE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const MAX_PROBE_MS = 60000;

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

async function resolvePinnedPublicIpv4(hostname) {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  const publicRecord = records.find(record => isPublicIpv4(record.address));
  if (!publicRecord) throw new Error('No public IPv4 destination for upstream host');
  return publicRecord;
}

function requestPinned(url, headers, signal, stages) {
  return new Promise(async (resolve, reject) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || !isAllowedGenDownloadStreamUrl(parsed.toString())) {
        throw new Error('Upstream URL rejected by GenDownload host policy');
      }
      stages.push('dns_start');
      const pinned = await resolvePinnedPublicIpv4(parsed.hostname);
      stages.push('dns_pinned_ipv4');
      const req = https.request(parsed, {
        method: 'GET',
        headers,
        servername: parsed.hostname,
        lookup: (_hostname, options, callback) => {
          if (options?.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        }
      }, resolve);
      const abort = () => req.destroy(new Error('Upstream request aborted'));
      req.on('socket', socket => {
        stages.push('socket_assigned');
        socket.once('lookup', error => stages.push(error ? 'dns_socket_error' : 'socket_lookup_ok'));
        socket.once('connect', () => stages.push('tcp_connected'));
        socket.once('secureConnect', () => stages.push('tls_connected'));
      });
      req.setTimeout(45000, () => req.destroy(new Error('Upstream socket timeout')));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      req.once('close', () => signal.removeEventListener('abort', abort));
      req.once('error', reject);
      req.end();
    } catch (error) {
      reject(error);
    }
  });
}

async function openValidatedUpstream(initialUrl, headers, signal, stages) {
  let current = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await requestPinned(current, headers, signal, stages);
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location;
      response.resume();
      if (!location || redirects === MAX_REDIRECTS) {
        throw new Error('Upstream redirect limit exceeded');
      }
      current = new URL(location, current).toString();
      if (!isAllowedGenDownloadStreamUrl(current)) {
        throw new Error('Redirect target rejected by GenDownload host policy');
      }
      continue;
    }
    return { response, finalHost: new URL(current).hostname };
  }
  throw new Error('Could not resolve upstream redirect chain');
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

async function runFfprobe(inputUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFPROBE_BINARY || '/usr/bin/ffprobe', [
      '-hide_banner', '-loglevel', 'debug',
      '-protocol_whitelist', 'http,tcp',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration,size',
      '-of', 'json', inputUrl
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('FFprobe proxy timeout'));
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
      stderr = (stderr + chunk.toString()).slice(-1024 * 1024);
    });
    child.once('error', finish);
    child.once('close', (code, signal) => {
      if (code !== 0) {
        const safe = stderr.split('\n').filter(line => !/https?:\/\//i.test(line)).slice(-25).join('\n');
        return finish(new Error('FFprobe proxy exited code=' + code + ' signal=' + (signal || 'none') + '\n' + safe));
      }
      try {
        const data = JSON.parse(stdout);
        const video = (data.streams || []).find(stream => stream.codec_type === 'video');
        const audio = (data.streams || []).find(stream => stream.codec_type === 'audio');
        finish(null, {
          video: video ? {
            codec: video.codec_name || null,
            width: video.width || null,
            height: video.height || null,
            frameRate: video.r_frame_rate || null
          } : null,
          audio: audio ? { codec: audio.codec_name || null } : null,
          durationSeconds: Number(data.format?.duration) || null
        });
      } catch (error) {
        finish(new Error('Invalid FFprobe JSON: ' + error.message));
      }
    });
  });
}

async function fetchNativeValidated(initialUrl, headers, signal, stages) {
  let current = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' || !isAllowedGenDownloadStreamUrl(current)) {
      throw new Error('Native fetch URL rejected by GenDownload host policy');
    }
    stages.push('dns_validate_start');
    await resolvePinnedPublicIpv4(parsed.hostname);
    stages.push('dns_validate_public');
    const response = await fetch(current, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal
    });
    stages.push('native_fetch_response_' + response.status);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location || redirects === MAX_REDIRECTS) {
        throw new Error('Native fetch redirect limit exceeded');
      }
      current = new URL(location, current).toString();
      if (!isAllowedGenDownloadStreamUrl(current)) {
        throw new Error('Native fetch redirect target rejected');
      }
      continue;
    }
    return { response, finalHost: parsed.hostname };
  }
  throw new Error('Native fetch could not resolve redirect chain');
}

async function main() {
  const firstChoice = await extractVideoChoice();
  const probeAbort = new AbortController();
  const probeStages = [];
  let probeBytes = 0;
  let probeStatus = null;
  let probeHost = null;
  let probeRangeHeader = null;
  let probeContentRange = null;
  let probeAcceptRanges = null;
  let proxyError = null;

  const proxy = http.createServer(async (req, res) => {
    if (req.url !== '/stream' || req.method !== 'GET') {
      res.writeHead(404).end();
      return;
    }
    try {
      probeRangeHeader = req.headers.range || null;
      const headers = {
        'User-Agent': 'Lavf/62.3.100',
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        'Icy-MetaData': '1'
      };
      if (req.headers.range) headers.Range = req.headers.range;
      const { response, finalHost } = await openValidatedUpstream(
        firstChoice.item.url, headers, probeAbort.signal, probeStages
      );
      probeStatus = response.statusCode;
      probeHost = finalHost;
      probeContentRange = response.headers['content-range'] || null;
      probeAcceptRanges = response.headers['accept-ranges'] || null;
      res.statusCode = response.statusCode || 502;
      for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        if (response.headers[name] !== undefined) res.setHeader(name, response.headers[name]);
      }
      response.on('data', chunk => {
        probeBytes += chunk.length;
        if (probeBytes > MAX_PROBE_BYTES) {
          proxyError = 'probe_byte_budget_exceeded';
          response.destroy(new Error('Probe byte budget exceeded'));
          res.destroy();
        }
      });
      response.once('error', error => {
        if (!probeAbort.signal.aborted) proxyError = error.message;
        if (!res.destroyed) res.destroy();
      });
      res.once('close', () => {
        if (!res.writableEnded && !response.destroyed) {
          response.destroy();
        }
      });
      response.pipe(res);
    } catch (error) {
      proxyError = error.message;
      if (!res.headersSent) res.writeHead(502);
      res.end('upstream rejected');
    }
  });

  await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', resolve);
  });
  const address = proxy.address();
  const started = Date.now();
  let probeResult = null;
  let probeError = null;
  try {
    probeResult = await runFfprobe('http://127.0.0.1:' + address.port + '/stream');
  } catch (error) {
    probeError = error.message;
  } finally {
    probeAbort.abort();
    await new Promise(resolve => proxy.close(resolve));
  }

  if (!probeResult?.video || probeBytes <= 0 || probeBytes > MAX_PROBE_BYTES) {
    throw new Error('Remote probe failed: ' + (probeError || proxyError || 'missing video metadata'));
  }

  // Simulate time for the user to choose a quality, then reopen the exact
  // same signed URL with a normal GET (without Range). GenDownload ignored
  // Range during probing, but a fresh full GET may still be reusable.
  const selectionDelayMs = 90000;
  await new Promise(resolve => setTimeout(resolve, selectionDelayMs));

  const downloadAbort = new AbortController();
  const downloadStages = [];
  let downloadStatus = null;
  let downloadHost = null;
  let downloadBytes = 0;
  let downloadError = null;
  try {
    const { response, finalHost } = await fetchNativeValidated(
      firstChoice.item.url,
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
    for await (const chunk of response.body) {
      downloadBytes += chunk.length;
      if (downloadBytes > MAX_STREAM_BYTES) {
        await response.body.cancel().catch(() => {});
        throw new Error('Native fetch download exceeded byte limit');
      }
    }
  } catch (error) {
    downloadError = error.message;
  } finally {
    downloadAbort.abort();
  }

  const report = {
    success: Boolean(
      probeResult.video.width > 0 && probeResult.video.height > 0 &&
      probeBytes <= MAX_PROBE_BYTES &&
      downloadStatus >= 200 && downloadStatus < 300 &&
      downloadBytes > probeBytes && !downloadError
    ),
    elapsedMs: Date.now() - started,
    selectedTier: firstChoice.label,
    selectedProviderIndex: firstChoice.providerIndex,
    sameSignedUrlReusedAfterProbe: true,
    selectionDelayMs,
    probeBytes,
    probeHttpStatus: probeStatus,
    probeRedirectFinalHost: probeHost,
    probeRangeHeader,
    probeRangeRequested: Boolean(probeRangeHeader),
    probeContentRange,
    probeAcceptRanges,
    probeRangeSupportedByOrigin: probeStatus === 206 && Boolean(probeContentRange),
    sameUrlDownloadHttpStatus: downloadStatus,
    sameUrlDownloadRedirectFinalHost: downloadHost,
    sameUrlDownloadBytes: downloadBytes,
    video: probeResult.video,
    audio: probeResult.audio,
    durationSecondsObservedButUntrusted: probeResult.durationSeconds,
    durationTrust: 'not used; FFprobe only inspected a partial stream prefix',
    probeByteBudget: MAX_PROBE_BYTES,
    sameUrlDownloadByteLimit: MAX_STREAM_BYTES,
    probeProxyError: proxyError,
    sameUrlDownloadError: downloadError,
    probeRequestStages: probeStages,
    sameUrlDownloadRequestStages: downloadStages,
    downloadImplementation: 'Node native fetch with manual redirect validation'
  };
  console.log('GEN_DOWNLOAD_PROXY_FFPROBE_RESULT ' + JSON.stringify(report));
  if (!report.success) throw new Error('Probe plus fresh extraction download did not pass');
}

main().catch(error => {
  console.error('GEN_DOWNLOAD_PROXY_FFPROBE_FAILED ' + error.message);
  process.exitCode = 1;
});
