'use strict';

function assertDeliveredVideoHeight(selectedHeight, actualHeight) {
    const expected = Number(selectedHeight);
    const actual = Number(actualHeight);
    if (!Number.isInteger(expected) || expected < 1 || expected > 4320) {
        throw new TypeError('La altura del formato seleccionado no es válida.');
    }
    if (!Number.isInteger(actual) || actual < 1 || actual > 4320) {
        throw new TypeError('No se pudo verificar la altura real del vídeo.');
    }
    if (actual !== expected) {
        const error = new Error(
            'El proveedor declaró ' + expected + 'p, pero el archivo recibido mide ' + actual +
            'p. Se canceló la entrega para no sustituir la calidad seleccionada.'
        );
        error.code = 'PROVIDER_QUALITY_MISMATCH';
        error.expectedHeight = expected;
        error.actualHeight = actual;
        throw error;
    }
    return { expectedHeight: expected, actualHeight: actual, verified: true };
}

module.exports = { assertDeliveredVideoHeight };
