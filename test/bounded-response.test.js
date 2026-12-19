'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readResponseTextLimited } = require('../bounded-response');

test('truncates oversized response bodies at the configured byte limit', async () => {
    const result = await readResponseTextLimited(new Response('x'.repeat(1000)), 256);
    assert.equal(result.bytes, 256);
    assert.equal(result.text.length, 256);
    assert.equal(result.truncated, true);
});

test('does not mark a body truncated when it exactly fits the limit', async () => {
    const result = await readResponseTextLimited(new Response('y'.repeat(256)), 256);
    assert.equal(result.bytes, 256);
    assert.equal(result.text.length, 256);
    assert.equal(result.truncated, false);
});

test('enforces the global maximum even when a larger limit is requested', async () => {
    const max = 16 * 1024 * 1024;
    const result = await readResponseTextLimited(new Response('z'.repeat(max + 1)), 64 * 1024 * 1024);
    assert.equal(result.bytes, max);
    assert.equal(result.text.length, max);
    assert.equal(result.truncated, true);
});
