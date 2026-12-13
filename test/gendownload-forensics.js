'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SOURCES = [
  { platform: 'youtube', url: 'https://youtube.com/shorts/pTJMjGRxyUI' },
  { platform: 'tiktok', url: 'https://vt.tiktok.com/ZSsobmdrG/' },
  { platform: 'instagram', url: 'https://www.instagram.com/share/BAdOVqgjWF' },
  { platform: 'facebook', url: 'https://www.facebook.com/share/r/1A5uXubex3/' }
];
const ENDPOINT = 'https://gendownload.com/api/extract';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_STREAM_PROBES = 30;
const SAFE_URL_METADATA_KEYS = new Set([
  'bitrate', 'width', 'height', 'fps', 'framerate', 'duration',
  'filesize', 'size', 'clen', 'quality', 'resolution', 'itag',
  'mime', 'type', 'ext', 'format', 'format_id', 'vcodec', 'acodec'
]);

function extractUrlMetadata(value) {
  try {
    const parsed = new URL(value);
    const query = {};
    for (const [key, item] of parsed.searchParams.entries()) {
      if (SAFE_URL_METADATA_KEYS.has(key.toLowerCase())) query[key] = item.slice(0, 200);
    }
    return { host: parsed.hostname, path: parsed.pathname, query };
  } catch {
    return null;
  }
}


function safeUrl(value) {
  try {
    const parsed = new URL(value);
    if (!['https:', 'http:'].includes(parsed.protocol)) return '[URL_REDACTED]';
    const queryKeys = [...new Set([...parsed.searchParams.keys()])];
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString() + (queryKeys.length ? '?[redacted query keys: ' + queryKeys.join(',') + ']' : '');
  } catch {
    return String(value)
      .replace(/([?&](?:t|token|sig|signature|auth|key|expires|policy|credential)=)[^&\s]+/gi, '$1[REDACTED]')
      .slice(0, 2000);
  }
}

function sanitize(value) {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) return safeUrl(value);
    return value
      .replace(/(https?:\/\/[^\s"'<>]+)/gi, match => safeUrl(match))
      .replace(/((?:token|signature|authorization|cookie|secret)\s*[:=]\s*)[^,\s]+/gi, '$1[REDACTED]');
  }
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key,
      /^(?:set-cookie|cookie|authorization|proxy-authorization)$/i.test(key) ? '[REDACTED]' : sanitize(child)
    ]));
  }
  return value;
}

function inventory(value, path = '$', out = []) {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (Array.isArray(value)) {
    out.push({ path, type, length: value.length });
    value.forEach((child, index) => inventory(child, path + '[' + index + ']', out));
  } else if (value && typeof value === 'object') {
    out.push({ path, type: 'object', keys: Object.keys(value) });
    for (const [key, child] of Object.entries(value)) {
      inventory(child, path + '.' + key, out);
    }
  } else {
    out.push({ path, type, value: sanitize(value) });
  }
  return out;
}

function responseHeaders(headers) {
  const result = {};
  for (const [key, value] of headers.entries()) {
    result[key] = /^(?:set-cookie|cookie|authorization|proxy-authorization)$/i.test(key)
      ? '[REDACTED]'
      : sanitize(value);
  }
  return result;
}

async function readLimited(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_RESPONSE_BYTES) throw new Error('extract response exceeds 2 MiB');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new Error('extract response exceeds 2 MiB');
  return bytes;
}

async function requestExtract(source) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ url: source.url }),
    signal: AbortSignal.timeout(90000),
    redirect: 'error'
  });
  const bytes = await readLimited(response);
  const rawText = bytes.toString('utf8');
  let payload;
  try { payload = JSON.parse(rawText); } catch {
    return {
      platform: source.platform, sourceUrl: safeUrl(source.url), startedAt,
      elapsedMs: Date.now() - started, httpStatus: response.status,
      responseHeaders: responseHeaders(response.headers),
      parseError: true, rawBody: rawText.slice(0, 12000)
    };
  }
  return {
    platform: source.platform, sourceUrl: safeUrl(source.url), startedAt,
    elapsedMs: Date.now() - started, httpStatus: response.status,
    responseHeaders: responseHeaders(response.headers),
    responseBytes: bytes.byteLength,
    rawResponse: sanitize(payload),
    fieldInventory: inventory(payload),
    streamUrls: (Array.isArray(payload?.formats) ? payload.formats : [])
      .map((format, index) => ({ index, type: format?.type ?? null, url: format?.url ?? null }))
      .filter(item => typeof item.url === 'string' && /^https:\/\//i.test(item.url))
  };
}

async function probeUrl(originalUrl, method, headers = {}) {
  let current = originalUrl;
  const redirects = [];
  for (let hop = 0; hop <= 5; hop++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return { method, rejected: 'non-HTTPS or credentialed URL', url: safeUrl(current), redirects };
    }
    const response = await fetch(current, {
      method, headers, redirect: 'manual', signal: AbortSignal.timeout(7000)
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      redirects.push({
        status: response.status,
        location: location ? safeUrl(new URL(location, current).toString()) : null
      });
      await response.body?.cancel().catch(() => {});
      if (!location || hop === 5) return { method, status: response.status, url: safeUrl(current), redirects, tooManyRedirects: true };
      current = new URL(location, current).toString();
      continue;
    }
    const result = {
      method, status: response.status, url: safeUrl(current),
      headers: responseHeaders(response.headers), redirects
    };
    await response.body?.cancel().catch(() => {});
    return result;
  }
  return { method, url: safeUrl(current), redirects, error: 'redirect limit reached' };
}

async function probeStream(streamUrl) {
  let head;
  try { head = await probeUrl(streamUrl, 'HEAD'); }
  catch (error) { head = { method: 'HEAD', error: String(error?.message || error).slice(0, 300) }; }
  let range = null;
  // Check byte-range support even when HEAD succeeds; a HEAD response can omit
  // Content-Range and hide the total size needed to validate the file.
  if (!head.headers?.['content-range']) {
    try { range = await probeUrl(streamUrl, 'GET', { range: 'bytes=0-0', accept: '*/*' }); }
    catch (error) { range = { method: 'GET_RANGE', error: String(error?.message || error).slice(0, 300) }; }
  }
  return { head, range };
}

async function downloadAndProbeFirstVideo(rawResponse) {
  const index = (rawResponse?.formats || []).findIndex(format =>
    format?.type === 'video' && typeof format?.url === 'string' && /^https:\/\//i.test(format.url));
  if (index < 0) return { skipped: 'no video stream URL in raw response' };
  const format = rawResponse.formats[index];
  const tempPath = path.join(os.tmpdir(), 'gendownload-forensic-' + process.pid + '-' + index + '.mp4');
  try {
    const response = await fetch(format.url, {
      method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(120000)
    });
    const headers = responseHeaders(response.headers);
    const declared = Number(response.headers.get('content-length') || 0);
    const maxBytes = 80 * 1024 * 1024;
    if (declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { index, label: format.label ?? null, status: response.status, skipped: 'declared file exceeds 80 MiB cap', declaredBytes: declared, headers };
    }
    if (!response.ok || !response.body) {
      const errorBody = await response.text().catch(() => '');
      return { index, label: format.label ?? null, status: response.status, headers, errorBody: sanitize(errorBody.slice(0, 1200)), error: 'video stream did not return a readable success response' };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        const chunk = Buffer.from(part.value);
        bytes += chunk.length;
        if (bytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { index, label: format.label ?? null, status: response.status, skipped: 'download exceeded 80 MiB cap', headers };
        }
        chunks.push(chunk);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    await fs.writeFile(tempPath, Buffer.concat(chunks));
    let ffprobe;
    try {
      ffprobe = JSON.parse(execFileSync('ffprobe', [
        '-v', 'error',
        '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,bit_rate,sample_rate,channels:format=format_name,duration,size',
        '-of', 'json', tempPath
      ], { encoding: 'utf8', timeout: 20000 }));
    } catch (error) {
      return { index, label: format.label ?? null, status: response.status, finalUrl: safeUrl(response.url), headers, bytes, ffprobeError: String(error?.message || error).slice(0, 500) };
    }
    return {
      index, label: format.label ?? null, declaredFilesize: format.filesize ?? null,
      status: response.status, finalUrl: safeUrl(response.url), headers, bytes, ffprobe
    };
  } catch (error) {
    return { index, label: format.label ?? null, error: String(error?.message || error).slice(0, 500) };
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try { results[index] = await fn(items[index], index); }
      catch (error) { results[index] = { error: String(error?.message || error).slice(0, 500) }; }
    }
  }));
  return results;
}

(async () => {
  const report = {
    generatedAt: new Date().toISOString(),
    endpoint: ENDPOINT,
    methodology: {
      captures: 'complete JSON response including every top-level and nested property, preserving types and values',
      redactions: 'all URL query values are redacted except a strict whitelist of media metadata keys (for example bitrate/width/height); credential-like values are redacted',
      streamProbes: 'HEAD and GET Range bytes=0-0 for every returned stream URL; then one real video download per platform with FFprobe verification',
      limits: { maxExtractResponseBytes: MAX_RESPONSE_BYTES, maxStreamUrlsPerPlatform: MAX_STREAM_PROBES, concurrentStreamProbes: 2 }
    },
    results: []
  };

  for (const source of SOURCES) {
    console.log('EXTRACT_START ' + source.platform);
    let result;
    try { result = await requestExtract(source); }
    catch (error) {
      result = {
        platform: source.platform, sourceUrl: safeUrl(source.url),
        requestError: String(error?.message || error).slice(0, 1000)
      };
    }

    if (result.streamUrls?.length) {
      const selected = result.streamUrls.slice(0, MAX_STREAM_PROBES);
      result.streamProbeCoverage = {
        returnedUrls: result.streamUrls.length,
        probedUrls: selected.length,
        skippedUrls: Math.max(0, result.streamUrls.length - selected.length)
      };
      // Download one real video immediately after extraction, before HEAD/Range
      // probes can consume time or encounter short-lived provider URLs.
      result.downloadProbe = await downloadAndProbeFirstVideo(result.rawResponse);
      result.streamProbes = await mapLimit(selected, 2, async item => ({
        index: item.index,
        type: item.type,
        result: await probeStream(item.url)
      }));
      result.formatUrlMetadata = (result.rawResponse?.formats || []).map((format, index) => ({
        index,
        label: format?.label ?? null,
        type: format?.type ?? null,
        urlMetadata: extractUrlMetadata(format?.url)
      }));
    }
    delete result.streamUrls;
    report.results.push(result);
    console.log('EXTRACT_DONE ' + source.platform + ' ' + JSON.stringify({
      httpStatus: result.httpStatus ?? null,
      elapsedMs: result.elapsedMs ?? null,
      responseBytes: result.responseBytes ?? null,
      topLevelKeys: result.rawResponse && Object.keys(result.rawResponse),
      formatCount: result.rawResponse?.formats?.length ?? null,
      probedStreams: result.streamProbeCoverage?.probedUrls ?? 0,
      error: result.requestError ?? null
    }));
    await new Promise(resolve => setTimeout(resolve, 1200));
  }

  await fs.mkdir('artifacts', { recursive: true });
  await fs.writeFile('artifacts/gendownload-forensics.json', JSON.stringify(report, null, 2));
  const summary = report.results.map(result => ({
    platform: result.platform,
    status: result.httpStatus ?? 'REQUEST_ERROR',
    topLevelKeys: result.rawResponse ? Object.keys(result.rawResponse) : [],
    formats: result.rawResponse?.formats?.length ?? 0,
    probedStreams: result.streamProbeCoverage?.probedUrls ?? 0,
    error: result.requestError ?? null
  }));
  await fs.writeFile('artifacts/gendownload-forensics-summary.json', JSON.stringify({
    generatedAt: report.generatedAt, summary
  }, null, 2));
  console.log('FORENSICS_SUMMARY ' + JSON.stringify(summary));
})().catch(error => {
  console.error('FORENSICS_FATAL ' + String(error?.stack || error));
  process.exitCode = 1;
});
