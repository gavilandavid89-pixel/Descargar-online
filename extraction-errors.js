const UNKNOWN_DIAGNOSTIC_CODE = 'EXTRACTION_FAILED';

function classifyExtractionFailure(platform, detail) {
    const text = String(detail || '').toLowerCase();
    const result = (code, availability, message) => ({ code, availability, message });

    if (/la pista de calidad seleccionada ya no está disponible|no hay una pista de v[ií]deo en la calidad seleccionada|no se sustituirá automáticamente por una resolución inferior/.test(text)) {
        return result('QUALITY_NOT_AVAILABLE', 'unknown', 'La calidad seleccionada ya no está disponible. Analiza el enlace otra vez o elige otra resolución.');
    }

    if (/provider_quality_mismatch|el proveedor declar[oó] \d+p, pero el archivo recibido mide \d+p|altura real.*no coincide.*seleccionad/.test(text)) {
        return result('PROVIDER_QUALITY_MISMATCH', 'unknown', 'La calidad entregada no coincide con la seleccionada. Vuelve a analizar el enlace o elige otra pista.');
    }

    // Errores locales y de transporte: deben ganar a los mensajes genéricos del extractor.
    if (/enospc|eacces|eperm|read-only file system|no space left|disk quota|storage.*(?:full|error)|failed to write|could not write/.test(text)) {
        return result('STORAGE_ERROR', 'unknown', 'No se pudo guardar el archivo.');
    }
    if (/file too large|entity too large|payload too large|request entity too large|exceeds? (?:the )?(?:maximum|size) limit|archivo.*supera.*l[ií]mite/.test(text)) {
        return result('FILE_TOO_LARGE', 'unknown', 'El archivo supera el límite permitido.');
    }
    if (/unsupported format|format not supported|invalid format|unknown format|no suitable output format/.test(text)) {
        return result('UNSUPPORTED_FORMAT', 'unknown', 'Formato de archivo no compatible.');
    }
    if (/drm|widevine|playready|fairplay|encrypted media|media is protected|protected media|content protection|encryption key/.test(text)) {
        return result('MEDIA_PROTECTED', 'restricted', 'Contenido protegido que no se puede descargar.');
    }
    if (/aborted|aborterror|epipe|socket hang up|client disconnected|connection closed|download interrupted|premature close|stream.*destroyed/.test(text)) {
        return result('DOWNLOAD_INTERRUPTED', 'unknown', 'La descarga se interrumpió.');
    }
    if (/econnrefused|enotfound|eai_again|enetunreach|ehostunreach|fetch failed|network error|network is unreachable|connection refused|connection timed out|tls.*(?:error|handshake)|certificate.*(?:error|expired)/.test(text)) {
        return result('NETWORK_ERROR', 'unknown', 'Fallo de conexión con el servidor o la plataforma.');
    }
    if (/too many requests|rate.?limit|http error 429|status code 429|server returned 429|temporarily rate limited/.test(text)) {
        return result('RATE_LIMITED', 'unknown', 'Demasiadas solicitudes; bloqueo temporal.');
    }
    // yt-dlp usa este mensaje también cuando falta una firma/desafío del extractor;
    // explícitamente aclara que no necesariamente hace falta una sesión autenticada.
    if (/fresh cookies \(not necessarily logged in\) are needed|fresh cookies are needed/.test(text)) {
        return result('EXTRACTOR_CHALLENGE', 'unknown', 'El extractor no pudo completar la validación actual de la plataforma. Esto no confirma que el vídeo sea privado ni que requiera iniciar sesión.');
    }

    if (/login required|sign in to confirm|please log in|must be logged in|account authentication (?:is )?required|authentication (?:is )?required|http error 401|status code 401|401 unauthorized|requires? (?:you to )?log ?in|cookies? (?:are|is) (?:needed|required)|requires? cookies|cookie file.*required|inicia sesi[oó]n para continuar/.test(text)) {
        return result('LOGIN_REQUIRED', 'restricted', 'La plataforma exige iniciar sesión o una sesión autorizada.');
    }

    if (/content is not public|not public content|availability.*(?:private|restricted|login|required|subscriber|premium)|contenido no es p[uú]blico|no p[uú]blico o requiere acceso/.test(text)) {
        return result('NON_PUBLIC_CONTENT', 'restricted', 'La plataforma indica que este contenido no es público o requiere acceso.');
    }

    // Restricciones de disponibilidad confirmadas por la propia plataforma.
    if (/this (?:video|post|photo|picture|story|reel|image|content|media) is private|(?:video|post|photo|picture|image|media) is private|private (?:video|post|photo|picture|image|media)|private video|video is private|this tweet is protected|protected tweet|protected account|private account|account is private|this account is private|this content is private|marcado como privado|est[aá] en privado|v[ií]deo.*privad|video.*privad|foto.*privad|imagen.*privad|publicaci[oó]n.*privad|publicaci[oó]n.*protegida|contenido.*privado/.test(text)) {
        return result('PRIVATE_CONTENT', 'private', platform === 'x'
            ? 'La publicación o cuenta de X es privada/protegida.'
            : platform === 'instagram'
                ? 'La publicación, foto o cuenta de Instagram es privada.'
                : platform === 'youtube'
                    ? 'YouTube indica que este vídeo es privado.'
                    : 'La publicación o el contenido está marcado como privado.');
    }
    if (/suspended|account.*suspend|user has been suspended|account suspended|cuenta.*suspendid/.test(text)) {
        return result('ACCOUNT_SUSPENDED', 'unavailable', platform === 'x' ? 'La cuenta de X fue suspendida.' : 'La plataforma indica que la cuenta de origen fue suspendida.');
    }
    if (/account has been deleted|user has been deleted|account no longer exists|user not found|account does not exist|profile.*does not exist|account.*deleted|user.*deleted|cuenta.*eliminada|cuenta.*ya no existe/.test(text)) {
        return result('ACCOUNT_DELETED', 'unavailable', platform === 'x' ? 'La cuenta de X fue eliminada o ya no existe.' : 'La plataforma indica que la cuenta fue eliminada o ya no existe.');
    }
    if (/this (?:video|post|photo|picture|tweet|publication|reel|story) (?:has been|was) (?:removed|deleted)|(?:video|post|photo|picture|tweet|publication|reel|story) (?:has been|was) (?:removed|deleted)|removed by the uploader|deleted by the user|content has been removed|media has been deleted|publicaci[oó]n.*(?:eliminad|borrad|retirad)|foto.*(?:eliminad|borrad|retirad)|video.*(?:eliminad|borrad|retirad)|v[ií]deo.*(?:eliminad|borrad|retirad)|imagen.*(?:eliminad|borrad|retirad)/.test(text)) {
        return result('CONTENT_DELETED', 'unavailable', platform === 'x'
            ? 'La publicación de X fue eliminada.'
            : platform === 'instagram'
                ? 'La publicación o foto de Instagram fue eliminada.'
                : platform === 'youtube'
                    ? 'El vídeo de YouTube fue eliminado o retirado.'
                    : 'La plataforma indica que el contenido fue eliminado o retirado.');
    }
    if (/image (?:was |has been )?(?:not found|removed|deleted)|no image found|could not find (?:the )?image|image does not exist|imagen no encontrada|no se encontr[oó] la imagen|imagen.*no existe/.test(text)) {
        return result('IMAGE_NOT_FOUND', 'unavailable', 'No se encontró la imagen: el enlace puede estar roto o el archivo pudo ser eliminado.');
    }
    if (/this content isn't available to everyone|can't be seen by certain audiences|not available to everyone|this (?:post|video) may not be comfortable for some audiences|not be comfortable for some audiences/.test(text)) {
        return result('AUDIENCE_RESTRICTED', 'restricted', platform === 'tiktok'
            ? 'TikTok indica que esta publicación está limitada a determinadas audiencias y no está disponible desde este enlace.'
            : 'La publicación está limitada a determinadas audiencias y no está disponible desde este enlace.');
    }
    if (/age.?restricted|age verification|verify your age/.test(text)) {
        return result('AGE_RESTRICTED', 'restricted', 'La plataforma restringe este contenido por edad.');
    }
    if (/geo.?restricted|unavailable in your country|blocked in your country|region.?restricted|not available in your region/.test(text)) {
        return result('REGION_RESTRICTED', 'restricted', 'Este contenido está restringido por región o país.');
    }
    if (/sensitive content|content warning|members.?only|join this channel|http error 403|status code 403|403 forbidden|http error 451|status code 451|451 unavailable for legal reasons|forbidden|access denied|restricted|restringid|restricci[oó]n|protegido|protected|not a bot|confirm you.?re not a bot|verify (?:that )?you are human|captcha|anti.?bot|automated (?:download|access|request).*(?:block|denied|restrict)|blocking automated downloads|requires? authentication/.test(text)) {
        return result('ACCESS_RESTRICTED', 'restricted', platform === 'youtube'
            ? 'YouTube exige completar una verificación o restringe el acceso. Esto no demuestra que el vídeo sea privado.'
            : 'La plataforma restringe el acceso desde este servidor. No se puede confirmar que el contenido sea privado.');
    }

    if (/etimedout|extractor_timeout|super[oó].*(?:l[ií]mite|tiempo)|timed out|timeout/.test(text)) {
        return result('EXTRACTOR_TIMEOUT', 'unknown', platform === 'youtube'
            ? 'YouTube sí entregó los metadatos, pero la búsqueda de calidades agotó el tiempo de espera. No significa que el vídeo sea privado; vuelve a intentarlo.'
            : 'La plataforma tardó demasiado en responder. No se pudo confirmar si el contenido existe o está disponible.');
    }
    if (/could not find.*url|not a valid url|invalid url|url.*malformed|malformed url/.test(text)) {
        return result('INVALID_URL', 'unknown', 'El enlace no parece válido o la plataforma no reconoce esta dirección. Copia la URL completa de la publicación.');
    }
    if (/unsupported url|unsupported platform|platform not supported|no extractor.*(?:suitable|found)|unsupported site|site is not supported/.test(text)) {
        return result('UNSUPPORTED_PLATFORM', 'unknown', 'Plataforma no compatible.');
    }
    if (/no video could be found in this tweet|tweet.*does not contain.*video|no video.*tweet/.test(text)) {
        return result('NO_VIDEO_IN_POST', 'no_video', 'Esta publicación no contiene un vídeo descargable. Si es una publicación de X, se puede intentar recuperar su imagen.');
    }
    if (/instagram sent an empty media response|sent an empty media response|empty media response/.test(text)) {
        return result('MEDIA_RESPONSE_EMPTY', 'unknown', platform === 'instagram'
            ? 'Instagram devolvió una respuesta multimedia vacía. Puede ser temporal o requerir acceso; vuelve a analizar el enlace e inténtalo de nuevo.'
            : 'La plataforma devolvió una respuesta multimedia vacía. Vuelve a analizar el enlace e inténtalo de nuevo.');
    }
    if (/no downloadable media|no downloadable formats|no media found|no media files|no video formats|no suitable formats|requested format is not available|format .* not available|does not pass filter|no hay una pista de v[ií]deo|no se encontr[oó].*(?:pista|archivo|contenido).*descargable/.test(text)) {
        return result('NO_DOWNLOADABLE_MEDIA', 'unavailable', 'No se encontró contenido descargable.');
    }
    if (/invalid json|unexpected token|unexpected response|failed to parse json|unable to parse.*(?:response|json)|invalid provider response|empty provider response|missing.*(?:url|stream|formats)|malformed.*response/.test(text)) {
        return result('INVALID_PROVIDER_RESPONSE', 'unknown', 'Respuesta incompleta o incorrecta del proveedor.');
    }
    if (/provider.*(?:unavailable|offline|not responding)|service unavailable|bad gateway|gateway timeout|http error 502|http error 503|status code 502|status code 503/.test(text)) {
        return result('PROVIDER_UNAVAILABLE', 'unknown', 'El proveedor de descarga no responde.');
    }
    if (/provider.*(?:error|failed)|api error|internal provider error|provider returned|extraction provider/.test(text)) {
        return result('PROVIDER_ERROR', 'unknown', 'El proveedor devuelve un error interno.');
    }
    if (/http error 404|status code 404|page not found|url not found|no such video|video does not exist|this video is no longer available|video unavailable|tweet.*not found|post.*not found|status.*not found|no status found|no se encontr[oó] la publicaci[oó]n|enlace no existe|url no existe|el enlace no existe|no existe el enlace|not found|does not exist|has been removed|was deleted/.test(text)) {
        return result('CONTENT_NOT_FOUND', 'unavailable', platform === 'x'
            ? 'No se encontró la publicación de X. El enlace puede ser incorrecto o la publicación ya no existir.'
            : platform === 'youtube'
                ? 'YouTube no encontró un vídeo disponible para ese enlace. Puede estar eliminado, privado o no listado; la API pública no siempre permite distinguir esos casos.'
                : 'No se encontró el contenido en esa URL. Revisa el enlace; puede haber sido eliminado o haber dejado de estar disponible.');
    }
    if (/internal server error|server error|http error 500|status code 500|uncaught exception|unexpected server error/.test(text)) {
        return result('SERVER_ERROR', 'unknown', 'Error interno del servidor de nuestra web.');
    }
    if (/unsupported url|no suitable extractor/.test(text)) {
        return result('UNSUPPORTED_PLATFORM', 'unknown', 'Plataforma no compatible.');
    }
    return null;
}

function isExplicitlyRestrictedAvailability(value) {
    const availability = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    return /^(?:private|restricted|login|login_required|needs_auth|needs_authentication|requires_auth|requires_authentication|authentication_required|age_restricted|region_restricted|subscriber_only|members_only|premium_only|paid_only)$/.test(availability);
}

function shouldSkipProviderFallback(classified) {
    if (!classified) return false;
    if (classified.availability === 'restricted' || classified.availability === 'private') return true;
    return ['RATE_LIMITED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DELETED', 'CONTENT_DELETED', 'MEDIA_PROTECTED']
        .includes(String(classified.code || ''));
}

function diagnosticCode(classified) {
    return classified?.code || UNKNOWN_DIAGNOSTIC_CODE;
}

function buildPublicError(platform, detail) {
    const classified = classifyExtractionFailure(platform, detail);
    const code = diagnosticCode(classified);
    return {
        error: classified?.message || 'No se pudo completar la extracción. Inténtalo de nuevo.',
        failureCode: code,
        ...(classified ? { availability: classified.availability } : {})
    };
}

module.exports = { UNKNOWN_DIAGNOSTIC_CODE, classifyExtractionFailure, isExplicitlyRestrictedAvailability, shouldSkipProviderFallback, diagnosticCode, buildPublicError };
