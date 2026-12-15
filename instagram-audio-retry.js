'use strict';

function isInstagramEmptyMediaError(error) {
    const detail = String(error?.stderr || error?.message || error || '');
    return /instagram sent an empty media response|sent an empty media response/i.test(detail);
}

async function runAudioDownloadWithInstagramRetry(options) {
    const {
        platform, signal, selected, selectedFingerprint, fingerprint,
        download, refreshInfo, onRetry, onRetryFailure
    } = options || {};
    if (typeof download !== 'function' || typeof refreshInfo !== 'function' ||
        typeof fingerprint !== 'function' || !selected) {
        throw new TypeError('Faltan dependencias para ejecutar la descarga de audio.');
    }

    try {
        await download(selected, 0);
        return { selected, retried: false };
    } catch (primaryError) {
        if (platform !== 'instagram' || !isInstagramEmptyMediaError(primaryError)) throw primaryError;
        if (signal?.aborted) {
            throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('La descarga fue cancelada.'), { name: 'AbortError' });
        }

        await onRetry?.(primaryError);
        let refreshedInfo;
        try {
            refreshedInfo = await refreshInfo();
            const refreshedFormats = Array.isArray(refreshedInfo?.audioFormats) ? refreshedInfo.audioFormats : [];
            const refreshedSelection = refreshedFormats.find(format => fingerprint(format) === selectedFingerprint);
            if (!refreshedSelection) {
                const error = new Error('La misma pista de audio ya no está disponible tras actualizar los metadatos.');
                error.code = 'INSTAGRAM_AUDIO_TRACK_CHANGED';
                throw error;
            }
            if (signal?.aborted) {
                throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('La descarga fue cancelada.'), { name: 'AbortError' });
            }
            await download(refreshedSelection, 1);
            return { selected: refreshedSelection, info: refreshedInfo, retried: true };
        } catch (retryError) {
            await onRetryFailure?.(retryError, primaryError);
            if (retryError?.code === 'INSTAGRAM_AUDIO_TRACK_CHANGED') throw primaryError;
            throw retryError;
        }
    }
}

module.exports = { isInstagramEmptyMediaError, runAudioDownloadWithInstagramRetry };
