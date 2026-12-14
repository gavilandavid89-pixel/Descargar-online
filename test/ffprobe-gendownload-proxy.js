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

function copyMediaHeaders(upstream, downstream) {
  for (const name of [
    'content-type', 'content-length', 'content-range', 'accept-ranges',
    'etag', 'last-modified', 'content-disposition'
  ]) {
    const value = upstream.headers[name];
    if (value !== undefined) downstream.setHeader(name, value);
  }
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

  const abortController = new AbortController();
  let upstreamPromise = null;
  let upstreamResponse = null;
  let upstreamStatus = null;
  let finalHost = null;
  let upstreamEnded = false;
  let upstreamError = null;
  let activeClient = null;
  let cache = [];
  let cacheBytes = 0;
  let upstreamBytes = 0;
  let downstreamRequests = 0;
  let rangeRequests = 0;
  const requestStages = [];

  const proxy = http.createServer(async (req, res) => {
    if (req.url !== '/stream' || req.method !== 'GET') {
      res.writeHead(404).end();
      return;
    }
    downstreamRequests++;
    if (req.headers.range) rangeRequests++;

    try {
      if (!upstreamPromise) {
        // One upstream GET only. FFprobe reads the prefix; the same live
        // response is paused, cached, then continued for the actual download.
        upstreamPromise = openValidatedUpstream(selected.item.url, {
          'User-Agent': 'Lavf/62.3.100',
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          Range: 'bytes=0-',
          'Icy-MetaData': '1'
        }, abortController.signal, requestStages).then(({ response, finalHost: host }) => {
          upstreamResponse = response;
          upstreamStatus = response.statusCode;
          finalHost = host;

          response.on('data', chunk => {
            upstreamBytes += chunk.length;
            cacheBytes += chunk.length;
            if (upstreamBytes > MAX_STREAM_BYTES) {
              upstreamError = 'upstream_stream_limit';
              response.destroy(new Error('Upstream stream byte limit exceeded'));
              activeClient?.destroy();
              return;
            }
            cache.push(Buffer.from(chunk));
            if (activeClient && !activeClient.destroyed) {
              if (!activeClient.write(chunk)) response.pause();
            } else {
              response.pause();
            }
          });
          response.once('end', () => {
            upstreamEnded = true;
            if (activeClient && !activeClient.writableEnded) activeClient.end();
          });
          response.once('error', error => {
            upstreamError = error.message;
            if (activeClient && !activeClient.destroyed) activeClient.destroy(error);
          });
          return response;
        });
      }

      await upstreamPromise;
      if (upstreamError) throw new Error('Upstream stream failed: ' + upstreamError);

      res.statusCode = upstreamStatus || 502;
      copyMediaHeaders(upstreamResponse, res);

      // Replay all bytes already consumed by FFprobe, then continue the same
      // upstream response. This avoids a second request to a possibly
      // single-use signed URL.
      for (const chunk of cache) {
        if (!res.write(chunk)) {
          await new Promise(resolve => res.once('drain', resolve));
        }
      }

      if (upstreamEnded) {
        res.end();
        return;
      }

      activeClient = res;
      res.once('close', () => {
        if (activeClient === res && !res.writableEnded) {
          activeClient = null;
          upstreamResponse.pause();
        }
      });
      res.once('drain', () => {
        if (activeClient === res) upstreamResponse.resume();
      });
      upstreamResponse.resume();
    } catch (error) {
      if (!res.headersSent) res.writeHead(502);
      res.end('upstream rejected');
      upstreamError = error.message;
    }
  });

  await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', resolve);
  });
  const address = proxy.address();
  const localUrl = 'http://127.0.0.1:' + address.port + '/stream';
  const started = Date.now();
  let probeResult = null;
  let probeError = null;
  let downloadBytes = 0;
  let downloadStatus = null;
  try {
    probeResult = await runFfprobe(localUrl);
    const probeBytes = upstreamBytes;
    // Simulate the user taking time to choose a quality after the analysis result.
    const idleHoldMs = 15000;
    await new Promise(resolve => setTimeout(resolve, idleHoldMs));
    const downloadResponse = await fetch(localUrl, { signal: AbortSignal.timeout(180000) });
    downloadStatus = downloadResponse.status;
    if (!downloadResponse.ok || !downloadResponse.body) {
      throw new Error('Local continuation download HTTP ' + downloadResponse.status);
    }
    for await (const chunk of downloadResponse.body) {
      downloadBytes += chunk.length;
      if (downloadBytes > MAX_STREAM_BYTES) {
        throw new Error('Continued download exceeded byte limit');
      }
    }
    const report = {
      success: Boolean(
        probeResult.video && probeResult.video.width > 0 && probeResult.video.height > 0 &&
        probeBytes > 0 && probeBytes <= MAX_PROBE_BYTES &&
        downloadBytes === upstreamBytes &&
        downloadStatus === 200 && upstreamEnded && upstreamBytes > probeBytes &&
        downstreamRequests === 2 && rangeRequests === 1
      ),
      elapsedMs: Date.now() - started,
      probeBytes,
      idleHoldMs: 15000,
      continuedDownloadBytes: downloadBytes,
      totalUpstreamBytes: upstreamBytes,
      upstreamRequests: 1,
      downstreamRequests,
      rangeRequests,
      upstreamHttpStatus: upstreamStatus,
      rangeSupportedByOrigin: upstreamStatus === 206,
      sameUpstreamResponseContinuedAfterProbe: upstreamEnded && downloadBytes > 0,
      redirectFinalHost: finalHost,
      video: probeResult.video,
      audio: probeResult.audio,
      durationSecondsObservedButUntrusted: probeResult.durationSeconds,
      durationTrust: 'not used; FFprobe only inspected a partial stream prefix',
      probeByteBudget: MAX_PROBE_BYTES,
      streamByteLimit: MAX_STREAM_BYTES,
      upstreamError,
      requestStages
    };
    console.log('GEN_DOWNLOAD_PROXY_FFPROBE_RESULT ' + JSON.stringify(report));
    if (!report.success) throw new Error('Proxy did not preserve the stream for download after FFprobe');
  } catch (error) {
    probeError = error.message;
    const report = {
      success: false,
      probeError,
      elapsedMs: Date.now() - started,
      probeBytes: upstreamBytes,
      continuedDownloadBytes: downloadBytes,
      totalUpstreamBytes: upstreamBytes,
      upstreamRequests: upstreamPromise ? 1 : 0,
      downstreamRequests,
      rangeRequests,
      upstreamHttpStatus: upstreamStatus,
      rangeSupportedByOrigin: upstreamStatus === 206,
      sameUpstreamResponseContinuedAfterProbe: upstreamEnded && downloadBytes > 0,
      redirectFinalHost: finalHost,
      video: probeResult?.video || null,
      audio: probeResult?.audio || null,
      durationSecondsObservedButUntrusted: probeResult?.durationSeconds || null,
      probeByteBudget: MAX_PROBE_BYTES,
      streamByteLimit: MAX_STREAM_BYTES,
      upstreamError,
      requestStages
    };
    console.log('GEN_DOWNLOAD_PROXY_FFPROBE_RESULT ' + JSON.stringify(report));
    throw error;
  } finally {
    abortController.abort();
    await new Promise(resolve => proxy.close(resolve));
  }
}

main().catch(error => {
  console.error('GEN_DOWNLOAD_PROXY_FFPROBE_FAILED ' + error.message);
  process.exitCode = 1;
});
