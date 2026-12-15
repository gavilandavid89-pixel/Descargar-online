'use strict';

function assertDeliveredVideoHeight(selectedHeight, actualHeight, selectedWidth = 0, actualWidth = 0, platform = '') {
    const expected = Number(selectedHeight);
    const actualH = Number(actualHeight);
    const expectedW = Number(selectedWidth || 0);
    const actualW = Number(actualWidth || 0);
    const isYoutube = String(platform).toLowerCase() === 'youtube';
    const maxHeight = isYoutube ? 7680 : 4320;
    if (!Number.isInteger(expected) || expected < 1 || expected > maxHeight || (expectedW && (!Number.isInteger(expectedW) || expectedW < 1 || expectedW > 7680 || (isYoutube && expectedW * expected > 7680 * 4320)))) throw new TypeError('La resolución seleccionada no es válida.');
    if (!Number.isInteger(actualH) || actualH < 1 || actualH > maxHeight || (actualW && (!Number.isInteger(actualW) || actualW < 1 || actualW > 7680 || actualW * actualH > 7680 * 4320))) throw new TypeError('No se pudieron verificar las dimensiones reales del vídeo.');
    // YouTube requires the reported physical H-only axis to be confirmed as horizontal/square; with both dimensions it checks both exactly. Other platforms retain the previous short-edge fallback.
    const qualityHeight = actualW ? Math.min(actualW, actualH) : actualH;
    const dimensionsMatch = expectedW > 0
        ? (expectedW === actualW && expected === actualH)
        : (isYoutube ? (expected === actualH && actualW > 0 && actualH <= actualW) : expected === qualityHeight);
    if (!dimensionsMatch) {
        const expectedQualityHeight = isYoutube && expectedW > 0 ? Math.min(expectedW, expected) : expected;
        const actualQualityHeight = isYoutube && expectedW === 0
            ? actualH
            : (actualW ? Math.min(actualW, actualH) : actualH);
        const actualLabel = actualW ? actualW + 'x' + actualH + ' (' + actualQualityHeight + 'p)' : actualH + 'p';
        const error = new Error('El proveedor declaró ' + expectedQualityHeight + 'p, pero FFprobe detectó ' + actualLabel + '. Se canceló la entrega para no sustituir la calidad seleccionada.');
        error.code = 'PROVIDER_QUALITY_MISMATCH';
        error.expectedHeight = expected;
        error.expectedQualityHeight = expectedQualityHeight;
        error.actualHeight = actualQualityHeight;
        error.actualWidth = actualW || null;
        throw error;
    }
    return { expectedHeight: expected, actualHeight: actualH, actualWidth: actualW || null, qualityHeight, verified: true };
}

// For YouTube, a single reported physical axis is checked as that axis; a p-tier label is checked against the short edge.
function assertDetectedVideoDimensions(actualHeight, actualWidth, expected = {}) {
    const height = Number(actualHeight);
    const width = Number(actualWidth);
    const reported = expected && typeof expected === 'object' ? expected : {};
    const isYoutube = String(reported.platform || '').toLowerCase() === 'youtube';
    const maxHeight = isYoutube ? 7680 : 4320;
    if (!Number.isInteger(width) || width < 1 || width > 7680 ||
        !Number.isInteger(height) || height < 1 || height > maxHeight || width * height > 7680 * 4320) {
        throw new TypeError('No se pudieron verificar las dimensiones reales del vídeo descargado.');
    }

    const expectedWidth = Number(reported.width || 0);
    const expectedHeight = Number(reported.height || 0);
    if ((expectedWidth && (!Number.isInteger(expectedWidth) || expectedWidth < 1 || expectedWidth > 7680)) ||
        (expectedHeight && (!Number.isInteger(expectedHeight) || expectedHeight < 1 || expectedHeight > maxHeight || (expectedWidth > 0 && expectedWidth * expectedHeight > 7680 * 4320)))) {
        throw new TypeError('Las dimensiones declaradas por el proveedor no son válidas.');
    }

    const actualShortEdge = Math.min(width, height);
    const youtubeTier = String(reported.platform || '').toLowerCase() === 'youtube';
    let qualityHeight = actualShortEdge;
    const tierPattern = youtubeTier ? /\b(\d{3,4})p(?:\d{1,3}(?:fps)?)?\b/i : /\b(\d{3,4})p\b/i;
    const tierMatch = tierPattern.exec(String(reported.quality || ''));
    const expectedTier = tierMatch ? Number(tierMatch[1]) : (isYoutube && /\b4k\b/i.test(String(reported.quality || '')) ? 2160 : 0);
    let matches = true;
    let verificationMode = 'detected-after-download';
    let expectedLabel = '';

    if (expectedWidth > 0 && expectedHeight > 0) {
        matches = width === expectedWidth && height === expectedHeight;
        verificationMode = 'provider-reported-dimensions';
        expectedLabel = expectedWidth + 'x' + expectedHeight;
    } else if (expectedWidth > 0) {
        matches = width === expectedWidth && (!isYoutube || width < height);
        verificationMode = 'provider-reported-dimension';
        expectedLabel = 'W=' + expectedWidth;
    } else if (expectedHeight > 0) {
        matches = height === expectedHeight && (!isYoutube || height <= width);
        verificationMode = 'provider-reported-dimension';
        expectedLabel = 'H=' + expectedHeight;
    } else if (expectedTier > 0) {
        if (isYoutube) {
            // GenDownload may call a portrait stream "1920p" using physical H,
            // while MediaGrab's YouTube label policy uses W for portrait video.
            // Without provider dimensions there is no reliable axis to compare;
            // keep the exact selected format ID and derive the delivered tier from FFprobe.
            matches = true;
            verificationMode = 'detected-dimensions-provider-tier-unverified';
            expectedLabel = expectedTier + 'p (eje del proveedor no verificado)';
        } else {
            matches = qualityHeight === expectedTier;
            verificationMode = 'provider-quality-tier';
            expectedLabel = expectedTier + 'p';
        }
    }

    if (!matches) {
        const actualLabel = width + 'x' + height + ' (' + qualityHeight + 'p)';
        const error = new Error('GenDownload declaró ' + expectedLabel + ', pero FFprobe detectó ' + actualLabel + '. Se canceló la entrega para no sustituir la calidad seleccionada.');
        error.code = 'PROVIDER_QUALITY_MISMATCH';
        error.expectedHeight = expectedHeight || expectedTier || null;
        error.expectedWidth = expectedWidth || null;
        error.actualHeight = qualityHeight;
        error.actualWidth = width;
        throw error;
    }

    return {
        expectedHeight: expectedHeight || expectedTier || null,
        actualHeight: height,
        actualWidth: width,
        qualityHeight,
        verified: true,
        verificationMode,
        providerQualityTier: expectedTier || null
    };
}

module.exports = { assertDeliveredVideoHeight, assertDetectedVideoDimensions };
