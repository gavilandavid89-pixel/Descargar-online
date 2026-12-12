const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyExtractionFailure, diagnosticCode, UNKNOWN_DIAGNOSTIC_CODE } = require('../extraction-errors');

const cases = [
    ['UNSUPPORTED_PLATFORM', 'No suitable extractor found for this URL'],
    ['UNSUPPORTED_PLATFORM', 'Unsupported URL: no extractor available'],
    ['LOGIN_REQUIRED', 'Sign in to confirm you are not a bot'],
    ['RATE_LIMITED', 'HTTP Error 429: Too Many Requests'],
    ['PROVIDER_UNAVAILABLE', 'Provider service unavailable HTTP Error 503'],
    ['PROVIDER_ERROR', 'Provider returned API error'],
    ['NO_DOWNLOADABLE_MEDIA', 'No video formats found'],
    ['MEDIA_PROTECTED', 'DRM protected media Widevine'],
    ['INVALID_PROVIDER_RESPONSE', 'Unexpected token in JSON response'],
    ['DOWNLOAD_INTERRUPTED', 'Download interrupted: Premature close'],
    ['FILE_TOO_LARGE', 'File too large, exceeds maximum size limit'],
    ['UNSUPPORTED_FORMAT', 'Unsupported format requested'],
    ['STORAGE_ERROR', 'ENOSPC: no space left on device'],
    ['NETWORK_ERROR', 'Fetch failed: ECONNRESET'],
    ['SERVER_ERROR', 'Internal server error HTTP Error 500'],
    ['EXTRACTOR_TIMEOUT', 'The extractor timed out'],
    ['PRIVATE_CONTENT', 'This video is private'],
    ['ACCOUNT_SUSPENDED', 'User has been suspended'],
    ['ACCOUNT_DELETED', 'Account has been deleted'],
    ['CONTENT_DELETED', 'This video has been removed'],
    ['IMAGE_NOT_FOUND', 'Image not found'],
    ['ACCESS_RESTRICTED', 'Sensitive content warning'],
    ['AUDIENCE_RESTRICTED', "This post may not be comfortable for some audiences"],
    ['AGE_RESTRICTED', 'Age-restricted video'],
    ['REGION_RESTRICTED', 'This video is unavailable in your country'],
    ['NO_VIDEO_IN_POST', 'Tweet does not contain video'],
    ['CONTENT_NOT_FOUND', 'HTTP Error 404: Page not found'],
    ['INVALID_URL', 'Invalid URL: malformed URL']
];

for (const [expected, detail] of cases) {
    test('clasifica ' + expected + ' desde un mensaje representativo', () => {
        const classified = classifyExtractionFailure('youtube', detail);
        assert.equal(classified?.code, expected, detail);
        assert.ok(classified.message.length > 0);
        assert.ok(classified.availability);
    });
}

test('un error no reconocido conserva el código 137 como valor público', () => {
    assert.equal(classifyExtractionFailure('youtube', 'misterious extractor failure'), null);
    assert.equal(diagnosticCode(null), 137);
    assert.equal(UNKNOWN_DIAGNOSTIC_CODE, 137);
});

test('un enlace inválido no se confunde con contenido inexistente', () => {
    assert.equal(classifyExtractionFailure('youtube', 'Invalid URL').code, 'INVALID_URL');
    assert.equal(classifyExtractionFailure('youtube', 'HTTP Error 404: video not found').code, 'CONTENT_NOT_FOUND');
});

test('un bloqueo de inicio de sesión no se etiqueta como contenido privado', () => {
    assert.equal(classifyExtractionFailure('youtube', 'Sign in to confirm your age').code, 'LOGIN_REQUIRED');
});

test('las rutas públicas muestran el mensaje catalogado o literalmente 137', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /error: classified\?\.message \|\| String\(diagnosticCode\(classified\)\)/);
    assert.doesNotMatch(server, /Ha ocurrido un error inesperado\. Inténtalo de nuevo más tarde\./);
    assert.equal(String(diagnosticCode(null)), '137');
});
