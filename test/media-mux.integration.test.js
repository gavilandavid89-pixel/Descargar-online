'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildSeparateTrackMuxArgs } = require('../media-mux');
const { downloadRequiredSeparateAudio } = require('../gendownload-split-audio');

function run(binary, args) {
    const result = spawnSync(binary, args, { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr || result.stdout || `${binary} exited ${result.status}`);
    return result.stdout;
}

const toolsAvailable = ['ffmpeg', 'ffprobe'].every(binary => {
    const result = spawnSync(binary, ['-version'], { stdio: 'ignore' });
    return !result.error && result.status === 0;
});

test('production GenDownload mux command losslessly combines separate video and audio tracks', {
    skip: !toolsAvailable && 'ffmpeg/ffprobe are not installed on this runner'
}, async t => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gendownload-mux-'));
    t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));

    const video = path.join(dir, 'provider-video.mp4');
    const audio = path.join(dir, 'provider-audio.m4a');
    const output = path.join(dir, 'provider-final.mp4');

    // Synthetic local fixtures: no network, provider, signed URL or second extraction.
    run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=25:d=2',
        '-an', '-c:v', 'mpeg4', '-q:v', '5', video
    ]);
    run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=2',
        '-vn', '-c:a', 'aac', '-b:a', '128k', audio
    ]);

    const args = buildSeparateTrackMuxArgs(video, audio, output, 'mp4');
    assert.ok(args.includes('-c') && args[args.indexOf('-c') + 1] === 'copy',
        'production command must stream-copy, never transcode');
    run('ffmpeg', args);

    const probe = JSON.parse(run('ffprobe', [
        '-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,width,height:format=duration',
        '-of', 'json', output
    ]));
    const videoStream = probe.streams.find(stream => stream.codec_type === 'video');
    const audioStream = probe.streams.find(stream => stream.codec_type === 'audio');
    assert.ok(videoStream, 'final file must contain video');
    assert.ok(audioStream, 'final file must contain audio');
    assert.equal(videoStream.width, 320);
    assert.equal(videoStream.height, 240);
    assert.equal(videoStream.codec_name, 'mpeg4');
    assert.equal(audioStream.codec_name, 'aac');
    assert.ok(Number(probe.format.duration) >= 1.9,
        'mux must preserve the source clip duration');
});

test('separate-track mux builder rejects missing paths and unsupported containers', () => {
    assert.throws(() => buildSeparateTrackMuxArgs('', 'audio.m4a', 'out.mp4', 'mp4'), TypeError);
    assert.throws(() => buildSeparateTrackMuxArgs('video.mp4', 'audio.m4a', 'out.avi', 'avi'), TypeError);
});

test('GenDownload video-only selection downloads one audio track from the same extraction and produces an audio/video final file', {
    skip: !toolsAvailable && 'ffmpeg/ffprobe are not installed on this runner'
}, async t => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gendownload-split-audio-'));
    t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
    const video = path.join(dir, 'provider-video.mp4');
    const output = path.join(dir, 'provider-final.mp4');
    run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=25:d=2',
        '-an', '-c:v', 'mpeg4', '-q:v', '5', video
    ]);

    const selected = { hasAudio: false, canCombineAudio: true, providerRawSelection: true };
    const initialResponseAudio = [
        { url: 'http://blocked.example/audio', formatId: 'blocked', bitrateKbps: 999, ext: 'm4a' },
        { url: 'https://cdn.example/audio-low', formatId: 'audio-low', bitrateKbps: 64, ext: 'm4a' },
        { url: 'https://cdn.example/audio-high', formatId: 'audio-high', bitrateKbps: 128, ext: 'm4a' }
    ];
    const audioTransfers = [];
    const splitAudioPath = await downloadRequiredSeparateAudio({
        selected,
        providerAudioFormats: initialResponseAudio,
        providerDir: dir,
        id: 'fixture',
        platform: 'fixture',
        signal: undefined,
        isAllowedUrl: url => url.startsWith('https://cdn.example/'),
        downloadAudio: async (url, destination, _signal, metadata) => {
            audioTransfers.push({ url, metadata });
            run('ffmpeg', [
                '-hide_banner', '-loglevel', 'error', '-y',
                '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=2',
                '-vn', '-c:a', 'aac', '-b:a', '128k', destination
            ]);
        }
    });

    assert.equal(audioTransfers.length, 1, 'only one audio stream from the original response is downloaded');
    assert.equal(audioTransfers[0].url, 'https://cdn.example/audio-high');
    assert.equal(audioTransfers[0].metadata.formatId, 'audio-high');
    assert.match(splitAudioPath, /fixture-audio\\.m4a$/);

    const muxArgs = buildSeparateTrackMuxArgs(video, splitAudioPath, output, 'mp4');
    assert.equal(muxArgs[muxArgs.indexOf('-c') + 1], 'copy');
    run('ffmpeg', muxArgs);
    const probe = JSON.parse(run('ffprobe', [
        '-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,width,height:format=duration',
        '-of', 'json', output
    ]));
    const videoStream = probe.streams.find(stream => stream.codec_type === 'video');
    const audioStream = probe.streams.find(stream => stream.codec_type === 'audio');
    assert.ok(videoStream, 'final file contains the selected video track');
    assert.ok(audioStream, 'final file contains the separate audio track');
    assert.equal(videoStream.width, 320);
    assert.equal(videoStream.height, 240);
    assert.equal(videoStream.codec_name, 'mpeg4');
    assert.equal(audioStream.codec_name, 'aac');
    assert.ok(Number(probe.format.duration) >= 1.9);
});

test('GenDownload does not download separate audio unless absence of audio is explicit', async () => {
    let transfers = 0;
    const transfer = async () => { transfers++; };
    const common = {
        providerAudioFormats: [{ url: 'https://cdn.example/audio', formatId: 'a1' }],
        providerDir: '/tmp', id: 'fixture', platform: 'fixture',
        isAllowedUrl: () => true, downloadAudio: transfer
    };
    assert.equal(await downloadRequiredSeparateAudio({
        ...common, selected: { hasAudio: null, canCombineAudio: true }
    }), null);
    assert.equal(await downloadRequiredSeparateAudio({
        ...common, selected: { hasAudio: true, canCombineAudio: true }
    }), null);
    assert.equal(transfers, 0);
});
