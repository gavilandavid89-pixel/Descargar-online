'use strict';

// The initial extraction owns the audio URL for the entire analysis session.
// Do not re-extract or refresh it on generic transfer errors.
async function downloadGenDownloadAudioFromInitialUrl(options) {
    const { initialFormat, download } = options || {};
    if (!initialFormat?.url) throw new Error('La pista de audio inicial no contiene un enlace descargable.');
    return { result: await download(initialFormat), format: initialFormat, refreshed: false };
}
module.exports = { downloadGenDownloadAudioFromInitialUrl };
