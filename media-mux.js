'use strict';

// Shared production/test command builder for lossless muxing of provider-supplied
// video-only and audio-only tracks. Never transcodes either stream.
function buildSeparateTrackMuxArgs(videoPath, audioPath, outputPath, outputExtension) {
    if (!videoPath || !audioPath || !outputPath) throw new TypeError('Mux input and output paths are required.');
    const extension = String(outputExtension || '').toLowerCase();
    if (!['mp4', 'mkv'].includes(extension)) throw new TypeError('Unsupported mux output container.');
    const args = [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', videoPath, '-i', audioPath,
        '-map', '0:v:0', '-map', '1:a:0',
        '-map_metadata', '0', '-sn', '-dn',
        '-c', 'copy', '-shortest'
    ];
    if (extension === 'mp4') args.push('-movflags', '+faststart');
    args.push(outputPath);
    return args;
}

module.exports = { buildSeparateTrackMuxArgs };
