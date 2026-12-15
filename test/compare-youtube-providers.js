'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { execFileSync } = require('node:child_process');

const BASE = process.env.DOWNLOADER_BASE_URL || 'http://127.0.0.1:3000';
const VIDEO_URL = String(process.env.TEST_YOUTUBE_URL || 'https://youtube.com/shorts/pTJMjGRxyUI').trim();
const YTDLP = process.env.YTDLP_BINARY || 'yt-dlp';
const OUT = process.env.PROVIDER_COMPARE_DIR || '/tmp/provider-comparison';
const MAX_BYTES = 100 * 1024 * 1024;
fs.mkdirSync(OUT, { recursive: true });

async function saveResponse(response, file, startedAt) {
  const headersMs = performance.now() - startedAt;
  if (!response.ok) throw new Error('GenDownload HTTP ' + response.status + ': ' + (await response.text()).slice(0, 800));
  if (!response.body) throw new Error('GenDownload respondió sin cuerpo');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  let firstByteMs = null;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (firstByteMs === null) firstByteMs = performance.now() - startedAt;
      const chunk = Buffer.from(part.value);
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        throw new Error('La descarga supera el límite de prueba de 100 MB');
      }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  fs.writeFileSync(file, Buffer.concat(chunks));
  return { headersMs: Math.round(headersMs), firstByteMs: firstByteMs === null ? null : Math.round(firstByteMs), totalMs: Math.round(performance.now() - startedAt), bodyTransferMs: firstByteMs === null ? null : Math.round(performance.now() - startedAt - firstByteMs), bytes };
}

function probe(file) {
  const raw = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size,format_name:stream=codec_type,codec_name,width,height', '-of', 'json', file], { encoding: 'utf8', timeout: 20000 });
  const data = JSON.parse(raw);
  const video = (data.streams || []).find(s => s.codec_type === 'video');
  const audio = (data.streams || []).find(s => s.codec_type === 'audio');
  if (!video || !Number(video.width) || !Number(video.height)) throw new Error('FFprobe no encontró dimensiones de vídeo en ' + file);
  return { width: Number(video.width), height: Number(video.height), effectiveHeight: Math.min(Number(video.width), Number(video.height)), videoCodec: video.codec_name || null, audioCodec: audio?.codec_name || null, durationSeconds: Number(data.format?.duration || 0), sizeBytes: Number(data.format?.size || fs.statSync(file).size), format: data.format?.format_name || null };
}

function runYtDlp(height, file) {
  return new Promise((resolve, reject) => {
    const args = [
      '--no-playlist', '--no-warnings', '--newline', '--no-part',
      '--progress-template', 'download:PROGRESS:%(progress.downloaded_bytes)s',
      '-f', 'bv*[height<=' + height + ']+ba/b[height<=' + height + ']',
      '--merge-output-format', 'mp4', '-o', file, VIDEO_URL
    ];
    const started = performance.now();
    let firstByteMs = null;
    let output = '';
    const child = spawn(YTDLP, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      output += chunk;
      if (firstByteMs === null && /PROGRESS:(?!0(?:\D|$))\d+/.test(output)) firstByteMs = performance.now() - started;
      if (output.length > 200000) output = output.slice(-100000);
    });
    child.on('error', reject);
    child.on('close', code => {
      const totalMs = Math.round(performance.now() - started);
      if (code !== 0) return reject(new Error('yt-dlp terminó con código ' + code + ': ' + output.slice(-2500)));
      if (!fs.existsSync(file) || fs.statSync(file).size < 1024) return reject(new Error('yt-dlp no produjo un vídeo válido: ' + output.slice(-1500)));
      resolve({ totalMs, firstByteMs: firstByteMs === null ? null : Math.round(firstByteMs), bytes: fs.statSync(file).size, diagnosticTail: output.slice(-1200) });
    });
  });
}

async function main() {
  const parsedUrl = new URL(VIDEO_URL);
  const report = { url: parsedUrl.origin + parsedUrl.pathname, startedAt: new Date().toISOString(), target: null, genDownload: null, ytDlp: null, qualityComparable: false };
  const infoStart = performance.now();
  const formatsResponse = await fetch(BASE + '/api/formats', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: VIDEO_URL }), signal: AbortSignal.timeout(150000) });
  const formatsMs = Math.round(performance.now() - infoStart);
  if (!formatsResponse.ok) throw new Error('/api/formats HTTP ' + formatsResponse.status + ': ' + (await formatsResponse.text()).slice(0, 1000));
  const info = await formatsResponse.json();
  const formats = (info.formats || []).filter(f => f.formatId && Number(f.height) > 0);
  if (!formats.length) throw new Error('No se encontraron formatos de vídeo seleccionables');
  const selected = formats.slice().sort((a, b) => Number(b.height) - Number(a.height) || Number(b.rateBps || 0) - Number(a.rateBps || 0))[0];
  report.formatsAnalysisMs = formatsMs;
  report.target = { provider: selected.sourceLabel || null, formatId: String(selected.formatId), quality: selected.quality || null, height: Number(selected.height), width: Number(selected.width || 0), formatCount: formats.length };

  const genFile = path.join(OUT, 'youtube-gendownload.mp4');
  const genStart = performance.now();
  const genResponse = await fetch(BASE + '/api/download-best', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: VIDEO_URL, height: Number(selected.height), formatId: String(selected.formatId) }), signal: AbortSignal.timeout(300000), redirect: 'follow' });
  const genTransfer = await saveResponse(genResponse, genFile, genStart);
  report.genDownload = { ...genTransfer, quality: probe(genFile), file: path.basename(genFile) };

  const ytFile = path.join(OUT, 'youtube-ytdlp.mp4');
  const ytStart = performance.now();
  try {
    const ytTransfer = await runYtDlp(Number(selected.height), ytFile);
    report.ytDlp = { ...ytTransfer, quality: probe(ytFile), file: path.basename(ytFile) };
    report.qualityComparable = report.genDownload.quality.effectiveHeight === report.ytDlp.quality.effectiveHeight;
    report.genDownload.matchesRequestedHeight = report.genDownload.quality.effectiveHeight === Number(selected.height);
    report.ytDlp.matchesRequestedHeight = report.ytDlp.quality.effectiveHeight === Number(selected.height);
    report.comparisonStatus = 'completed';
  } catch (error) {
    const message = String(error?.message || error);
    if (!/Sign in to confirm|not a bot|HTTP Error 403|HTTP Error 429/i.test(message)) throw error;
    report.ytDlp = { unavailable: true, error: message, elapsedMs: Math.round(performance.now() - ytStart) };
    report.comparisonStatus = 'inconclusive_youtube_access_blocked';
    report.genDownload.matchesRequestedHeight = report.genDownload.quality.effectiveHeight === Number(selected.height);
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'comparison.json'), JSON.stringify(report, null, 2));
  const ytQuality = report.ytDlp.quality;
  const md = [
    '# Comparación GenDownload vs yt-dlp', '',
    '- Estado: ' + report.comparisonStatus,
    '- Análisis de formatos: ' + formatsMs + ' ms',
    '- Calidad solicitada: ' + (selected.quality || selected.height + 'p') + ' (' + selected.height + 'p)',
    '',
    '| Métrica | GenDownload (API) | yt-dlp directo |',
    '|---|---:|---:|',
    '| Tiempo hasta cabeceras | ' + report.genDownload.headersMs + ' ms | N/D (no expuesto por CLI) |',
    '| Primer byte | ' + report.genDownload.firstByteMs + ' ms | ' + (report.ytDlp.firstByteMs ?? 'No disponible') + (report.ytDlp.firstByteMs ? ' ms (primer progreso)' : '') + ' |',
    '| Tiempo total | ' + report.genDownload.totalMs + ' ms | ' + (report.ytDlp.totalMs ?? 'No completado') + (report.ytDlp.totalMs ? ' ms' : '') + ' |',
    '| Transferencia tras primer byte | ' + report.genDownload.bodyTransferMs + ' ms | ' + (report.ytDlp.bodyTransferMs ?? 'No disponible') + ' |',
    '| Bytes | ' + report.genDownload.bytes + ' | ' + (report.ytDlp.bytes ?? 'No disponible') + ' |',
    '| FFprobe | ' + report.genDownload.quality.width + '×' + report.genDownload.quality.height + ' ' + report.genDownload.quality.videoCodec + '/' + (report.genDownload.quality.audioCodec || 'sin audio') + ' | ' + (ytQuality ? ytQuality.width + '×' + ytQuality.height + ' ' + ytQuality.videoCodec + '/' + (ytQuality.audioCodec || 'sin audio') : 'No disponible') + ' |',
    '',
    '- GenDownload coincide con calidad solicitada: ' + report.genDownload.matchesRequestedHeight,
    ...(report.ytDlp.unavailable ? ['- yt-dlp no pudo acceder al vídeo desde este runner: ' + report.ytDlp.error] : [
      '- Resolución comparable: ' + report.qualityComparable,
      '- yt-dlp coincide con calidad solicitada: ' + report.ytDlp.matchesRequestedHeight
    ]),
    '',
    'La CLI de yt-dlp no expone de forma portable el tiempo de cabeceras HTTP; su primer byte es el primer evento de progreso con bytes descargados. No se equipara ese dato con el instante exacto de primer byte TCP.'
  ].join('\\n');
  fs.writeFileSync(path.join(OUT, 'comparison.md'), md + '\\n');
  console.log(md);
  if (report.ytDlp.unavailable) console.warn('Comparación inconclusa: YouTube bloqueó el acceso directo desde el runner.');
  else if (!report.genDownload.matchesRequestedHeight || !report.ytDlp.matchesRequestedHeight || !report.qualityComparable) process.exitCode = 2;

}

main().catch(error => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
