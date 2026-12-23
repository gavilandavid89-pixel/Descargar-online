'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldFallbackWhenNoMuxedFormats } = require('../platform-provider-policy');

test('configured providers are checked when the primary provider has no muxed quality', () => {
    assert.equal(shouldFallbackWhenNoMuxedFormats('tiktok'), true);
    assert.equal(shouldFallbackWhenNoMuxedFormats('instagram'), true);
    assert.equal(shouldFallbackWhenNoMuxedFormats('facebook'), true);
    assert.equal(shouldFallbackWhenNoMuxedFormats('x'), true);
    assert.equal(shouldFallbackWhenNoMuxedFormats('reddit'), true);
});

test('exclusive and unconfigured platforms do not gain an implicit provider fallback', () => {
    assert.equal(shouldFallbackWhenNoMuxedFormats('youtube'), false);
    assert.equal(shouldFallbackWhenNoMuxedFormats('unknown-platform'), false);
});
