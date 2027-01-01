'use strict';

function assertDeliveredVideoHeight(selectedHeight, actualHeight, selectedWidth = 0, actualWidth = 0) {
    const expected = Number(selectedHeight);
    const actualH = Number(actualHeight);
    const expectedW = Number(selectedWidth || 0);
    const actualW = Number(actualWidth || 0);
    if (!Number.isInteger(expected) || expected < 1 || expected > 4320) throw new TypeError('La resolución seleccionada no es válida.');
    if (!Number.isInteger(actualH) || actualH < 1 || actualH > 4320 || (actualW && (!Number.isInteger(actualW) || actualW < 1 || actualW > 7680))) throw new TypeError('No se pudieron verificar las dimensiones reales del vídeo.');
    // La calidad se compara por el lado corto (p), no por el ancho exacto: una misma pista/tier puede variar de ancho por relación de aspecto o por metadatos del extractor. La calidad efectiva nunca puede bajar del tier elegido.\n    const expectedQualityHeight = expectedW > 0 ? Math.min(expectedW, expected) : expected;\n    const qualityHeight = actualW ? Math.min(actualW, actualH) : actualH;\n    const dimensionsMatch = expectedQualityHeight === qualityHeight;\n    if (!dimensionsMatch) {\n        const actualLabel = actualW ? actualW + 'x' + actualH + ' (' + qualityHeight + 'p)' : actualH + 'p';\n        const error = new Error('Se seleccionó una calidad efectiva de ' + expectedQualityHeight + 'p, pero FFprobe detectó ' + actualLabel + '. Se canceló la entrega para no sustituir la calidad seleccionada.');\n        error.code = 'PROVIDER_QUALITY_MISMATCH'; error.expectedHeight = expectedQualityHeight; error.reportedHeight = expected; error.actualHeight = qualityHeight; error.actualWidth = actualW || null; throw error;\n    }\n    return { expectedHeight: expectedQualityHeight, reportedHeight: expected, actualHeight: actualH, actualWidth: actualW || null, qualityHeight, verified: true };
}

function getReportedQualityHeight(label) {
    const text = String(label || '');
    const tier = /\b(\d{3,4})p\b/i.exec(text);
    if (tier) return Number(tier[1]);
    if (/\b4k\b/i.test(text)) return 2160;
    if (/\b2k\b/i.test(text)) return 1440;
    return 0;
}

function assertQualityLabelCompatible(label, actualWidth, actualHeight) {
    const text = String(label || '').trim().toLowerCase().replace(/[._-]+/g, ' ');
    const width = Number(actualWidth);
    const height = Number(actualHeight);
    if (!Number.isInteger(width) || width < 1 || width > 7680 ||
        !Number.isInteger(height) || height < 1 || height > 4320) {
        throw new TypeError('No se pudieron verificar las dimensiones reales del vídeo.');
    }
    const qualityHeight = Math.min(width, height);
    const minimum = /\b(?:full\s*hd|fhd)\b/.test(text) ? 1080
        : /\b(?:4k|uhd)\b/.test(text) ? 2160
            : /\b(?:2k|qhd)\b/.test(text) ? 1440
                : /\bhd\b/.test(text) ? 700
                    : /\bsd\b/.test(text) ? 144 : 0;
    if (minimum && qualityHeight < minimum) {
        const error = new Error('La etiqueta declarada no coincide con las dimensiones detectadas. Se canceló la entrega para no mostrar una calidad superior a la real.');
        error.code = 'PROVIDER_QUALITY_LABEL_MISMATCH';
        error.expectedMinimumHeight = minimum;
        error.actualHeight = qualityHeight;
        throw error;
    }
    return { qualityHeight, verified: true, verificationMode: minimum ? 'provider-label-minimum' : 'detected-after-download' };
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

module.exports = { assertDeliveredVideoHeight, assertDetectedVideoDimensions, assertQualityLabelCompatible, getReportedQualityHeight };
