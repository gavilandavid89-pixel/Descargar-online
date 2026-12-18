'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const {extractSharedUrl, normalizeSharedUrl, describeSharedPayload} = require('../public/share-target');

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
  assert.match(worker, /inbox\.put\(inboxRequest/);
  assert.match(worker, /share_pending=1/);
  assert.match(worker, /createdAt: Date\\.now\\(\\)/);
  assert.doesNotMatch(worker, /searchParams\\.set\\('shared_url'/);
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

test('share diagnostics preserve received field presence and lengths while redacting secrets', () => {
  const result = describeSharedPayload({
    url: 'https://example.com/watch?id=public123&token=private-token',
    text: 'Mira https://example.com/watch?id=public123&session=private-session',
    title: 'Video de prueba'
  });
  assert.equal(result.fields.url.present, true);
  assert.equal(result.fields.title.preview, 'Video de prueba');
  assert.match(result.fields.url.preview, /id=public123/);
  assert.match(result.fields.url.preview, /token=%5Bredactado%5D/);
  assert.doesNotMatch(JSON.stringify(result), /private-token|private-session/);
  assert.equal(result.fields.text.length, 'Mira https://example.com/watch?id=public123&session=private-session'.length);
});

test('share diagnostics redact bearer credentials and cap long text', () => {
  const result = describeSharedPayload({text: 'Bearer abc.def.ghi ' + 'x'.repeat(700)});
  assert.match(result.fields.text.preview, /Bearer \[redactado\]/);
  assert.ok(result.fields.text.preview.length <= 501);
  assert.equal(result.fields.text.length, 719);
});

test('service worker keeps the payload in a local one-shot cache instead of redirect query parameters', () => {
  const worker = read('public/service-worker.js');
  assert.match(worker, /mediagrab-share-inbox-v1/);
  assert.match(worker, /describeSharedPayload/);
  assert.match(worker, /inbox\.put\(inboxRequest/);
  assert.match(worker, /share_pending=1/);
  assert.doesNotMatch(worker, /searchParams\.set\('shared_url'/);
});

test('page consumes and deletes local share diagnostics before submitting the sanitized URL', () => {
  const page = read('public/index.html');
  assert.match(page, /caches\.open\('mediagrab-share-inbox-v1'\)/);
  assert.match(page, /await inbox\.delete\(key\)/);
  assert.match(page, /Date\.now\(\) - stored\.createdAt <= 5 \* 60 \* 1000/);
  assert.match(page, /Datos recibidos al compartir/);
  assert.match(page, /details\.textContent = lines\.join/);
  assert.match(page, /form\.requestSubmit\(\)/);
  assert.match(page, /searchParams\.delete\('share_pending'\)/);
});
