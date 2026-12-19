'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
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

test('PWA manifest exposes the Android Web Share Target POST contract', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.share_target.action, '/share-target');
  assert.equal(manifest.share_target.method, 'POST');
  assert.equal(manifest.share_target.enctype, 'application/x-www-form-urlencoded');
  assert.deepEqual(manifest.share_target.params, {title:'title', text:'text', url:'url'});
});

test('service worker intercepts the share POST and forwards only the sanitized public URL', () => {
  const worker = read('public/service-worker.js');
  assert.match(worker, /request\.method === 'POST' && url\.pathname === '\/share-target'/);
  assert.match(worker, /request\.formData\(\)/);
  assert.match(worker, /extractSharedUrl/);
  assert.match(worker, /destination\.searchParams\.set\('shared_url', sharedUrl\)/);
  assert.doesNotMatch(worker, /cookieStore|document\.cookie|Authorization/i);
});

test('page removes the one-time share parameter before auto-submitting the analyzer', () => {
  const page = read('public/index.html');
  assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(page, /<script src="\/share-target\.js"><\/script>/);
  assert.match(page, /searchParams\.delete\('shared_url'\)/);
  assert.match(page, /history\.replaceState/);
  assert.match(page, /form\.requestSubmit\(\)/);
});

test('page displays bounded errors returned by the Android Share Target', () => {
  const page = read('public/index.html');
  assert.match(page, /searchParams\.get\('share_error'\)/);
  assert.match(page, /shareError === 'missing' \|\| shareError === 'invalid'/);
  assert.match(page, /searchParams\.delete\('share_error'\)/);
  assert.match(page, /no proporcionó un enlace válido/i);
  assert.match(page, /No se pudo procesar el contenido compartido/i);
});
