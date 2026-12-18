'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {extractSharedUrl, normalizeSharedUrl} = require('../public/share-target');

test('prefers URL field and preserves public video identifiers', () => {
  assert.equal(extractSharedUrl({url:'https://youtu.be/abc123?t=42&si=publicShareId'}),'https://youtu.be/abc123?t=42&si=publicShareId');
});
test('finds a URL embedded in shared text', () => {
  assert.equal(extractSharedUrl({text:'Mira esto: https://www.tiktok.com/@user/video/12345'}),'https://www.tiktok.com/@user/video/12345');
});
test('removes credential and tracking parameters but preserves public IDs', () => {
  assert.equal(normalizeSharedUrl('https://example.com/watch?id=public&token=secret&session=private&utm_source=app&fbclid=track'),'https://example.com/watch?id=public');
});
test('rejects non-http schemes and credential-bearing URLs', () => {
  assert.equal(normalizeSharedUrl('javascript:alert(1)'),null);
  assert.equal(normalizeSharedUrl('https://user:pass@example.com/video'),null);
});
test('returns null without a usable link', () => { assert.equal(extractSharedUrl({title:'Solo un título de video'}),null); });
