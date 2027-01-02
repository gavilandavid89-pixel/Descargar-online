'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sanitizeProviderError,
    getProviderErrorFields,
    readProviderErrorSummary
} = require('../gendownload-error-response');

test('sanitizes provider messages without leaking URLs or credentials', () => {
    const message = sanitizeProviderError('blocked https://example.test/path?token=abc authorization: BearerSecret');
    assert.match(message, /blocked \[redacted-url\]/);
    assert.doesNotMatch(message, /example\.test|token=abc|BearerSecret/);
});

test('extracts a short error and code from a JSON provider response', async () => {
    const response = new Response(JSON.stringify({ code: 'VIDEO_UNAVAILABLE', error: 'Video is unavailable' }), {
        status: 422, headers: { 'content-type': 'application/json' }
    });
    const result = await readProviderErrorSummary(response);
    assert.equal(result.providerCode, 'VIDEO_UNAVAILABLE');
    assert.equal(result.providerError, 'Video is unavailable');
    assert.equal(result.bodyBytes > 0, true);
    assert.equal(result.bodyTruncated, false);
});

test('extracts plain-text provider errors and bounds response reads', async () => {
    const response = new Response('x'.repeat(1000), { status: 422 });
    const result = await readProviderErrorSummary(response, 256);
    assert.equal(result.bodyBytes, 256);
    assert.equal(result.bodyTruncated, true);
    assert.equal(result.providerError.length, 256);
});

test('does not invent an error message for an unstructured object', () => {
    assert.deepEqual(getProviderErrorFields({ ok: false }), {
        providerCode: null, providerError: null
    });
});

test('redacts password, API-key and bearer credentials in provider errors', () => {
    const message = sanitizeProviderError('password=hunter2 api_key=secret123 Bearer eyJhbGciOiJIUzI1NiJ9');
    assert.doesNotMatch(message, /hunter2|secret123|eyJhbGciOiJIUzI1NiJ9/);
    assert.match(message, /redacted-credential|Bearer \[redacted\]/);
});
