'use strict';

function assertDeliveredVideoHeight(selectedHeight, actualHeight, selectedWidth = 0, actualWidth = 0) {
    const expected = Number(selectedHeight);
    const actualH = Number(actualHeight);
    const expectedW = Number(selectedWidth || 0);
    const actualW = Number(actualWidth || 0);
    if (!Number.isInteger(expected) || expected < 1 || expected > 4320) throw new TypeError('La resolución seleccionada no es válida.');
    if (!Number.isInteger(actualH) || actualH < 1 || actualH > 4320 || (actualW && (!Number.isInteger(actualW) || actualW < 1 || actualW > 7680))) throw new TypeError('No se pudieron verificar las dimensiones reales del vídeo.');
    // Mantiene la validación existente por lado corto; en YouTube equivale
    // a H para horizontal y W para vertical. La dimensión completa se valida aparte.
    const qualityHeight = actualW ? Math.min(actualW, actualH) : actualH;
    const dimensionsMatch = expectedW > 0 ? (expectedW === actualW && expected === actualH) : (expected === qualityHeight);
    if (!dimensionsMatch) {
        const expectedQualityHeight = expectedW > 0 ? Math.min(expectedW, expected) : expected;
        const expectedLabel = expectedW > 0
            ? expectedQualityHeight + 'p (' + expectedW + 'x' + expected + ')'
            : expected + 'p';
        const actualLabel = actualW ? actualW + 'x' + actualH + ' (' + qualityHeight + 'p)' : actualH + 'p';
        const error = new Error('El proveedor declaró ' + expectedLabel + ', pero FFprobe detectó ' + actualLabel + '. Se canceló la entrega para no sustituir la calidad seleccionada.');
        error.code = 'PROVIDER_QUALITY_MISMATCH'; error.expectedHeight = expectedQualityHeight; error.actualHeight = qualityHeight; error.actualWidth = actualW || null; throw error;
    }
    return { expectedHeight: expected, actualHeight: actualH, actualWidth: actualW || null, qualityHeight, verified: true };
}

function assertDetectedVideoDimensions(actualHeight, actualWidth) {
    const height = Number(actualHeight);
    const width = Number(actualWidth);
    if (!Number.isInteger(width) || width < 1 || width > 7680 ||
        !Number.isInteger(height) || height < 1 || height > 4320) {
        throw new TypeError('No se pudieron verificar las dimensiones reales del vídeo descargado.');
    }
    return {
        expectedHeight: null,
        actualHeight: height,
        actualWidth: width,
        qualityHeight: Math.min(width, height),
        verified: true,
        verificationMode: 'detected-after-download'
    };
}

module.exports = { assertDeliveredVideoHeight, assertDetectedVideoDimensions };
