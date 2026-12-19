const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { classifyExtractionFailure, isExplicitlyRestrictedAvailability, shouldSkipProviderFallback, diagnosticCode, UNKNOWN_DIAGNOSTIC_CODE, buildPublicError } = require('../extraction-errors');

const cases = [
    ['QUALITY_NOT_AVAILABLE', 'No hay una pista de vídeo en la calidad seleccionada. No se sustituirá automáticamente por una resolución inferior.'],
    ['PROVIDER_QUALITY_MISMATCH', 'El proveedor declaró 1600p, pero el archivo recibido mide 800p. Se canceló la entrega.'],
    ['UNSUPPORTED_PLATFORM', 'No suitable extractor found for this URL'],
    ['UNSUPPORTED_PLATFORM', 'Unsupported URL: no extractor available'],
    ['LOGIN_REQUIRED', 'Sign in to confirm you are not a bot'],
    ['LOGIN_REQUIRED', 'Account authentication is required. Use --cookies-from-browser or --cookies for the authentication.'],
    ['LOGIN_REQUIRED', 'HTTP Error 401: Unauthorized'],
    ['ACCESS_RESTRICTED', 'HTTP Error 451: Unavailable For Legal Reasons'],
    ['EXTRACTOR_CHALLENGE', 'Fresh cookies (not necessarily logged in) are needed'],
    ['RATE_LIMITED', 'HTTP Error 429: Too Many Requests'],
    ['PROVIDER_UNAVAILABLE', 'Provider service unavailable HTTP Error 503'],
    ['PROVIDER_ERROR', 'Provider returned API error'],
    ['NO_DOWNLOADABLE_MEDIA', 'No video formats found'],
    ['MEDIA_RESPONSE_EMPTY', 'Instagram sent an empty media response'],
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
    ['NON_PUBLIC_CONTENT', 'La plataforma indica que este contenido no es público o requiere acceso.'],
    ['ACCOUNT_SUSPENDED', 'User has been suspended'],
    ['ACCOUNT_DELETED', 'Account has been deleted'],
    ['CONTENT_DELETED', 'This video has been removed'],
    ['IMAGE_NOT_FOUND', 'Image not found'],
    ['ACCESS_RESTRICTED', 'Sensitive content warning'],
    ['ACCESS_RESTRICTED', 'Douyin is currently blocking automated downloads for this video. This is a Douyin-side restriction — please try again later.'],
    ['ACCESS_RESTRICTED', 'HTTP Error 403: Forbidden'],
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

test('un error no reconocido usa un código explícito que no se confunde con SIGKILL', () => {
    assert.equal(classifyExtractionFailure('youtube', 'misterious extractor failure'), null);
    assert.equal(diagnosticCode(null), 'EXTRACTION_FAILED');
    assert.equal(UNKNOWN_DIAGNOSTIC_CODE, 'EXTRACTION_FAILED');
});

test('un enlace inválido no se confunde con contenido inexistente', () => {
    assert.equal(classifyExtractionFailure('youtube', 'Invalid URL').code, 'INVALID_URL');
    assert.equal(classifyExtractionFailure('youtube', 'HTTP Error 404: video not found').code, 'CONTENT_NOT_FOUND');
});

test('un bloqueo de inicio de sesión no se etiqueta como contenido privado', () => {
    assert.equal(classifyExtractionFailure('youtube', 'Sign in to confirm your age').code, 'LOGIN_REQUIRED');
});

test('las rutas públicas usan un fallback legible para errores desconocidos', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /buildPublicError\(platform/);
    assert.doesNotMatch(server, /Ha ocurrido un error inesperado\. Inténtalo de nuevo más tarde\./);
    assert.equal(String(diagnosticCode(null)), 'EXTRACTION_FAILED');
});

test('los 17 errores nuevos muestran exactamente los mensajes acordados', () => {
    const messages = {
        QUALITY_NOT_AVAILABLE: 'La calidad seleccionada ya no está disponible. Analiza el enlace otra vez o elige otra resolución.',
        PROVIDER_QUALITY_MISMATCH: 'La calidad entregada no coincide con la seleccionada. Vuelve a analizar el enlace o elige otra pista.',
        UNSUPPORTED_PLATFORM: 'Plataforma no compatible.',
        LOGIN_REQUIRED: 'La plataforma exige iniciar sesión o una sesión autorizada.',
        RATE_LIMITED: 'Demasiadas solicitudes; bloqueo temporal.',
        PROVIDER_UNAVAILABLE: 'El proveedor de descarga no responde.',
        PROVIDER_ERROR: 'El proveedor devuelve un error interno.',
        NO_DOWNLOADABLE_MEDIA: 'No se encontró contenido descargable.',
        MEDIA_PROTECTED: 'Contenido protegido que no se puede descargar.',
        INVALID_PROVIDER_RESPONSE: 'Respuesta incompleta o incorrecta del proveedor.',
        DOWNLOAD_INTERRUPTED: 'La descarga se interrumpió.',
        FILE_TOO_LARGE: 'El archivo supera el límite permitido.',
        UNSUPPORTED_FORMAT: 'Formato de archivo no compatible.',
        STORAGE_ERROR: 'No se pudo guardar el archivo.',
        NETWORK_ERROR: 'Fallo de conexión con el servidor o la plataforma.',
        SERVER_ERROR: 'Error interno del servidor de nuestra web.',
        NON_PUBLIC_CONTENT: 'La plataforma indica que este contenido no es público o requiere acceso.'
    };
    const examples = {
        QUALITY_NOT_AVAILABLE: 'No hay una pista de vídeo en la calidad seleccionada. No se sustituirá automáticamente por una resolución inferior.',
        PROVIDER_QUALITY_MISMATCH: 'El proveedor declaró 1600p, pero el archivo recibido mide 800p.',
        UNSUPPORTED_PLATFORM: 'Unsupported URL',
        LOGIN_REQUIRED: 'Login required',
        RATE_LIMITED: 'HTTP Error 429',
        PROVIDER_UNAVAILABLE: 'Provider unavailable',
        PROVIDER_ERROR: 'Provider returned error',
        NO_DOWNLOADABLE_MEDIA: 'No video formats found',
        MEDIA_PROTECTED: 'DRM protected media',
        INVALID_PROVIDER_RESPONSE: 'Unexpected response JSON',
        DOWNLOAD_INTERRUPTED: 'Download interrupted: Premature close',
        FILE_TOO_LARGE: 'File too large',
        UNSUPPORTED_FORMAT: 'Unsupported format',
        STORAGE_ERROR: 'ENOSPC: no space left on device',
        NETWORK_ERROR: 'ECONNRESET: network error',
        SERVER_ERROR: 'Internal server error HTTP Error 500',
        NON_PUBLIC_CONTENT: 'The content is not public or requires access'
    };
    for (const [code, message] of Object.entries(messages)) {
        assert.equal(classifyExtractionFailure('youtube', examples[code]).code, code);
        assert.equal(classifyExtractionFailure('youtube', examples[code]).message, message);
    }
});

test('integración: cada error catalogado llega a la función real de mensajes del frontend sin alterarse', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = html.indexOf('function mensajeAmigable(');
    const end = html.indexOf('function formatDuration(', start);
    assert.ok(start >= 0 && end > start, 'no se encontró el sanitizador real del frontend');
    const frontendFunction = html.slice(start, end);

    for (const [expectedCode, detail] of cases) {
        const payload = buildPublicError('youtube', detail);
        assert.equal(payload.failureCode, expectedCode, detail);
        const displayed = vm.runInNewContext(frontendFunction + '\nmensajeAmigable(' + JSON.stringify(payload.error) + ')');
        assert.equal(displayed, payload.error, 'el frontend debe mostrar literalmente el mensaje de ' + expectedCode);
    }
});

test('integración: un error desconocido muestra un mensaje útil sin inventar el código 137', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const start = html.indexOf('function mensajeAmigable(');
    const end = html.indexOf('function formatDuration(', start);
    const frontendFunction = html.slice(start, end);
    const payload = buildPublicError('youtube', 'unclassified test-only provider failure');
    assert.deepEqual(payload, { error: 'No se pudo completar la extracción. Inténtalo de nuevo.', failureCode: 'EXTRACTION_FAILED' });
    const displayed = vm.runInNewContext(frontendFunction + '\nmensajeAmigable(' + JSON.stringify(payload.error) + ')');
    assert.equal(displayed, 'No se pudo completar la extracción. Inténtalo de nuevo.');
    assert.doesNotMatch(displayed, /137/);
    assert.doesNotMatch(displayed, /general|inesperado/i);
});

test('las rutas que capturan fallos usan el mismo generador público', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok((server.match(/buildPublicError\(platform/g) || []).length >= 6,
        'análisis, formatos, perfil, galería, audio y vídeo deben compartir el mismo generador');
});

test('Instagram empty media response gets a dedicated message and unknown availability', () => {
    const result = classifyExtractionFailure('instagram', 'Instagram sent an empty media response');
    assert.equal(result.code, 'MEDIA_RESPONSE_EMPTY');
    assert.equal(result.availability, 'unknown');
    assert.match(result.message, /Instagram devolvió una respuesta multimedia vacía/);
});

test('explicit access restrictions and rate limits stop provider fallback', () => {
    for (const detail of [
        'Douyin is currently blocking automated downloads for this video.',
        'HTTP Error 403: Forbidden',
        'HTTP Error 429: Too Many Requests',
        'Sign in to confirm you are not a bot',
        'This video is private',
        'Age-restricted video',
        'This video is unavailable in your country'
    ]) {
        const classified = classifyExtractionFailure('douyin', detail);
        assert.ok(classified, detail);
        assert.equal(shouldSkipProviderFallback(classified), true, detail);
    }
});

test('transient failures and unsupported extractors can still use the configured fallback', () => {
    for (const detail of [
        'The extractor timed out',
        'Fetch failed: ECONNRESET',
        'No suitable extractor found for this URL',
        'No video formats found'
    ]) {
        const classified = classifyExtractionFailure('reddit', detail);
        assert.ok(classified, detail);
        assert.equal(shouldSkipProviderFallback(classified), false, detail);
    }
});

test('server applies the shared restriction classifier before invoking GenDownload fallback', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes('classifyExtractionFailure, isExplicitlyRestrictedAvailability, shouldSkipProviderFallback'));
    assert.match(server, /if \(shouldSkipProviderFallback\(classifiedPrimaryFailure\)\)/);
    assert.match(server, /\[provider fallback skipped\]/);
});

test('server imports the bounded GenDownload error body reader used by non-2xx responses', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /require\('\.\/gendownload-error-response'\)/);
    assert.match(server, /readProviderErrorSummary\(response\)/);
});

test('explicit availability states block non-public content across platforms', () => {
    for (const value of ['private', 'restricted', 'login_required', 'needs_auth', 'requires_authentication', 'authentication_required', 'age-restricted', 'region_restricted', 'subscriber_only', 'members_only', 'premium_only']) {
        assert.equal(isExplicitlyRestrictedAvailability(value), true, value);
    }
    for (const value of ['', 'public', 'unlisted', 'unknown', 'unavailable', 'deleted', 'removed']) {
        assert.equal(isExplicitlyRestrictedAvailability(value), false, value);
    }
    const classified = classifyExtractionFailure('reddit', 'La plataforma indica que este contenido no es público o requiere acceso.');
    assert.equal(classified.code, 'NON_PUBLIC_CONTENT');
    assert.equal(shouldSkipProviderFallback(classified), true);
});

test('server rejects explicit non-public availability before returning extracted formats', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /isExplicitlyRestrictedAvailability\(providerAvailability\)/);
    assert.match(server, /error\.code = 'NON_PUBLIC_CONTENT'/);
});

test('fresh-cookie challenge is not mislabeled as login and may use configured fallback', () => {
    const result = classifyExtractionFailure('douyin', 'Fresh cookies (not necessarily logged in) are needed');
    assert.equal(result.code, 'EXTRACTOR_CHALLENGE');
    assert.equal(result.availability, 'unknown');
    assert.equal(shouldSkipProviderFallback(result), false);
});
test('Reddit account-authentication wording is classified as an explicit login requirement', () => {
    const result = classifyExtractionFailure('reddit', 'Account authentication is required. Use --cookies-from-browser or --cookies for the authentication.');
    assert.equal(result.code, 'LOGIN_REQUIRED');
    assert.equal(shouldSkipProviderFallback(result), true);
});
test('unavailable/deleted availability is not mislabeled as a privacy or access restriction', () => {
    for (const value of ['unavailable', 'deleted', 'removed']) {
        assert.equal(isExplicitlyRestrictedAvailability(value), false, value);
    }
});

test('server and audit combine the primary error message with stderr before classification', () => {
    const server = fs.readFileSync(require.resolve('../server'), 'utf8');
    const audit = fs.readFileSync(require.resolve('./platform-download-audit'), 'utf8');
    assert.ok(server.includes('[primaryError?.message, primaryError?.stderr].filter(Boolean)'));
    assert.ok(audit.includes('[ytDlp.error, ytDlp.providerLog].filter(Boolean)'));
    const combined = ['WARNING: request started', 'Account authentication is required'].join('\\n');
    assert.equal(classifyExtractionFailure('reddit', combined).code, 'LOGIN_REQUIRED');
});
