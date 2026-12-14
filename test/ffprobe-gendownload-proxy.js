'use strict';

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const { spawn } = require('node:child_process');
const { isAllowedGenDownloadStreamUrl } = require('../gendownload-policy');

const TEST_URL = process.env.TEST_YOUTUBE_URL ||
  'https://youtube.com/shorts/pTJMjGRxyUI?si=RaC_PePXrRGhckiB';
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const MAX_PROBE_MS = 60000;

function isPublicIpv4(address) {
  if (net.isIP(address) !== 4) return false;
  const p = address.split('.').map(Number);
  const [a, b, c] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168 || (b === 0 && c === 0) ||
      (b === 0 && c === 2) || (b === 88 && c === 99) ||
      (b === 0 && c === 0) || (b === 0 && c === 2) ||
      (b === 0 && c === 9) || (b === 0 && c === 10))) return false;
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

async function main() {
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
    .map(item => ({
      item,
      label: String(item.label || ''),
      height: Number((String(item.label || '').match(/(\d{3,4})\s*p/i) || [])[1] || 0)
    }))
    .sort((a, b) => b.height - a.height);
  const selected = choices.find(item => item.height >= 720) || choices[0];
  if (!selected) throw new Error('No allowlisted GenDownload video stream');

  let totalBytes = 0;
  let requestCount = 0;
  let rangeRequestCount = 0;
  let statuses = [];
  let finalHosts = [];
  let serverErrors = [];
  let requestStages = [];
  const abortController = new AbortController();

  const proxy = http.createServer(async (req, res) => {
    if (req.url !== '/stream' || req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(404).end();
      return;
    }
    requestCount++;
    const range = req.headers.range;
    if (range) rangeRequestCount++;
    const headers = {
      'User-Agent': 'Lavf/62.3.100',
      'Icy-MetaData': '1',
      Accept: '*/*',
      'Accept-Encoding': 'identity'
    };
    if (range) headers.Range = range;
    try {
      const { response, finalHost } = await openValidatedUpstream(
        selected.item.url, headers, abortController.signal, requestStages
      );
      statuses.push(response.statusCode);
      finalHosts.push(finalHost);
      for (const name of [
        'content-type', 'content-length', 'content-range', 'accept-ranges',
        'etag', 'last-modified', 'content-disposition'
      ]) {
        const value = response.headers[name];
        if (value !== undefined) res.setHeader(name, value);
      }
      res.statusCode = response.statusCode || 502;
      if (req.method === 'HEAD') {
        response.resume();
        res.end();
        return;
      }
      let requestBytes = 0;
      response.on('data', chunk => {
        requestBytes += chunk.length;
        totalBytes += chunk.length;
        if (requestBytes > MAX_REQUEST_BYTES || totalBytes > MAX_TOTAL_BYTES) {
          serverErrors.push('byte_limit');
          response.destroy(new Error('Probe byte budget exceeded'));
          res.destroy();
        }
      });
      response.once('error', error => {
        serverErrors.push(error.message);
        if (!res.headersSent) res.writeHead(502);
        res.destroy();
      });
      res.once('close', () => {
        if (!res.writableEnded && !response.destroyed) {
          response.destroy(new Error('FFprobe closed its local stream after probing'));
        }
      });
      response.pipe(res);
    } catch (error) {
      serverErrors.push(error.message);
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
  let result;
  let probeError = null;
  let reuseStatus = null;
  let reuseHost = null;
  try {
    result = await runFfprobe('http://127.0.0.1:' + address.port + '/stream');
    const reuse = await openValidatedUpstream(
      selected.item.url,
      { 'User-Agent': 'MediaGrabPro/1.0 reuse-check', Accept: '*/*', Range: 'bytes=0-0' },
      abortController.signal,
      requestStages
    );
    reuseStatus = reuse.response.statusCode;
    reuseHost = reuse.finalHost;
    reuse.response.destroy();
  } catch (error) {
    probeError = error.message;
  } finally {
    abortController.abort();
    await new Promise(resolve => proxy.close(resolve));
  }
  const report = {
    success: Boolean(result?.video && result.video.width > 0 && result.video.height > 0 && reuseStatus >= 200 && reuseStatus < 300),
    probeError,
    sameSignedUrlReusableAfterProbe: reuseStatus >= 200 && reuseStatus < 300,
    reuseHttpStatus: reuseStatus,
    reuseFinalHost: reuseHost,
    elapsedMs: Date.now() - started,
    upstreamBytesRead: totalBytes,
    upstreamRequests: requestCount,
    rangeRequests: rangeRequestCount,
    upstreamHttpStatuses: statuses,
    redirectFinalHosts: [...new Set(finalHosts)],
    video: result?.video || null,
    audio: result?.audio || null,
    durationSecondsObservedButUntrusted: result?.durationSeconds || null,
    durationTrust: 'not-used; FFprobe only inspected a partial stream prefix',
    budgetBytes: MAX_TOTAL_BYTES,
    serverErrors,
    requestStages
  };
  console.log('GEN_DOWNLOAD_PROXY_FFPROBE_RESULT ' + JSON.stringify(report));
  if (!report.success) throw new Error('Proxy FFprobe failed to discover video dimensions');
}

main().catch(error => {
  console.error('GEN_DOWNLOAD_PROXY_FFPROBE_FAILED ' + error.message);
  process.exitCode = 1;
});
