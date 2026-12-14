'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const FFMPEG = process.env.FFMPEG_BINARY || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_BINARY || 'ffprobe';

function available(binary) {
  const result = spawnSync(binary, ['-version'], { encoding: 'utf8', timeout: 5000 });
  return !result.error && result.status === 0;
}

function runSync(binary, args, timeout = 30000) {
  const result = spawnSync(binary, args, { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(binary + ' failed: ' + String(result.stderr || '').slice(-1200));
  return result.stdout;
}

function runAsync(binary, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-12000); });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(binary + ' failed code=' + code + ' signal=' + signal + ': ' + stderr.slice(-1200)));
      resolve(stdout);
    });
  });
}

async function probe(file) {
  const started = performance.now();
  const output = await runAsync(FFPROBE, [
    '-v', 'error',
    '-show_entries', 'format=duration,size:stream=codec_type,codec_name,width,height',
    '-of', 'json',
    file
  ]);
  return { elapsedMs: performance.now() - started, data: JSON.parse(output) };
}

test('FFprobe concurrency and FFmpeg stream-copy remux benchmark', {
  skip: !available(FFMPEG) || !available(FFPROBE) ? 'ffmpeg/ffprobe are not installed in this runner' : false,
  timeout: 60000
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-tools-benchmark-'));
  try {
    const videoPath = path.join(dir, 'video-only.mp4');
    const audioPath = path.join(dir, 'audio-only.m4a');
    const mergedPath = path.join(dir, 'merged.mp4');

    runSync(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
      '-an', '-c:v', 'mpeg4', '-q:v', '5', videoPath
    ]);
    runSync(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=3',
      '-vn', '-c:a', 'aac', '-b:a', '128k', audioPath
    ]);

    const sequentialStarted = performance.now();
    const videoProbe = await probe(videoPath);
    const audioProbe = await probe(audioPath);
    const sequentialMs = performance.now() - sequentialStarted;

    const concurrentStarted = performance.now();
    const [videoConcurrent, audioConcurrent] = await Promise.all([
      probe(videoPath),
      probe(audioPath)
    ]);
    const concurrentMs = performance.now() - concurrentStarted;

    assert.ok(videoProbe.data.streams.some(stream => stream.codec_type === 'video'));
    assert.ok(audioProbe.data.streams.some(stream => stream.codec_type === 'audio'));
    assert.ok(videoConcurrent.data.streams.some(stream => stream.codec_type === 'video'));
    assert.ok(audioConcurrent.data.streams.some(stream => stream.codec_type === 'audio'));

    const remuxStarted = performance.now();
    runSync(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', videoPath, '-i', audioPath,
      '-map', '0:v:0', '-map', '1:a:0',
      '-c', 'copy', '-movflags', '+faststart', mergedPath
    ]);
    const remuxMs = performance.now() - remuxStarted;
    const output = await probe(mergedPath);
    const streams = output.data.streams || [];
    assert.ok(streams.some(stream => stream.codec_type === 'video' && stream.width === 640 && stream.height === 360));
    assert.ok(streams.some(stream => stream.codec_type === 'audio' && stream.codec_name === 'aac'));
    assert.ok(fs.statSync(mergedPath).size > 0);

    console.log('MEDIA_TOOLS_BENCHMARK ' + JSON.stringify({
      fixture: { durationSeconds: 3, video: '640x360 mpeg4', audio: 'aac 48kHz' },
      ffprobe: {
        sequentialTwoFilesMs: Number(sequentialMs.toFixed(2)),
        concurrentTwoFilesMs: Number(concurrentMs.toFixed(2)),
        sequentialIndividualMs: [Number(videoProbe.elapsedMs.toFixed(2)), Number(audioProbe.elapsedMs.toFixed(2))],
        concurrentIndividualMs: [Number(videoConcurrent.elapsedMs.toFixed(2)), Number(audioConcurrent.elapsedMs.toFixed(2))]
      },
      ffmpeg: {
        streamCopyRemuxMs: Number(remuxMs.toFixed(2)),
        outputBytes: fs.statSync(mergedPath).size,
        reencoded: false
      },
      outputValidation: { video: '640x360', audioCodec: 'aac', valid: true }
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
