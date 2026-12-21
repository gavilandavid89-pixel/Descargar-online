'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const cacheSource = fs.readFileSync(path.join(root, 'public/download-cache.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const workflowSource = fs.readFileSync(path.join(root, '.github/workflows/provider-tests.yml'), 'utf8');
const serviceWorkerSource = fs.readFileSync(path.join(root, 'public/service-worker.js'), 'utf8');

test('normaliza URLs de caché sin barras finales ni parámetros temporales', () => {
  const browserWindow = {};
  vm.runInNewContext(cacheSource, { window: browserWindow, URL });
  const normalizeUrl = browserWindow.MediaGrabLocalCache.normalizeUrl;
  assert.equal(normalizeUrl('https://Example.com/video/'), 'https://example.com/video');
  assert.equal(normalizeUrl('https://example.com/watch?v=abc&si=temporary'), 'https://example.com/watch?v=abc');
});

test('la caché persistente vive en IndexedDB del navegador', () => {
  assert.match(cacheSource, /indexedDB\.open\(DB_NAME, DB_VERSION\)/);
  assert.match(cacheSource, /const DB_NAME = 'mediagrab-local-cache'/);
  assert.match(cacheSource, /const MAX_ENTRIES = 120/);
  assert.match(cacheSource, /const MAX_AGE_MS = 30 \* 24 \* 60 \* 60 \* 1000/);
  assert.match(htmlSource, /<script src="\/download-cache\.js"><\/script>/);
  assert.match(htmlSource, /navigator\.serviceWorker\.register\('\/service-worker\.js'\)/);
  assert.match(serviceWorkerSource, /caches\.open\(CACHE_NAME\)/);
  assert.match(serviceWorkerSource, /if \(url\.pathname\.startsWith\('\/api\/'\)\) return/);
});

test('la caché solo persiste metadatos seguros, nunca permisos ni URLs de descarga', () => {
  assert.match(cacheSource, /const allowed = \[/);
  assert.match(cacheSource, /'qualityUnverified', 'metadataVerified'/);
  assert.match(cacheSource, /result\.formatId = ''/);
  assert.match(cacheSource, /result\.directDownload = false/);
  assert.match(cacheSource, /result\.permissionExpiresAt = null/);
  assert.match(cacheSource, /result\.providerUrlExpiresAt = null/);
  assert.match(cacheSource, /audioFormats: \[\]/);
  assert.match(cacheSource, /downloadOptions: safeDownloadOptions\(data\.downloadOptions\)/);
  assert.match(cacheSource, /downloadOptions: record\.downloadOptions \|\| \{\}/);
  assert.match(cacheSource, /metadataVerificationIncomplete: Boolean\(data\.metadataVerificationIncomplete\)/);
  assert.match(cacheSource, /metadataVerificationIncomplete: Boolean\(record\.metadataVerificationIncomplete\)/);
  assert.doesNotMatch(cacheSource, /\b(cookie|cookies|authorization|signedUrl|downloadUrl|providerUrl)\s*:/i);
});

test('la interfaz muestra primero datos locales y bloquea descargas con permisos ausentes', () => {
  assert.match(htmlSource, /localCachedResult = await window\.MediaGrabLocalCache\?\.get\(currentUrl\)/);
  assert.match(htmlSource, /if \(localCachedResult\) \{\s*mostrarResultados\(localCachedResult\)/);
  assert.match(htmlSource, /if \(data\.cacheMode\) \{\s*action\.disabled = true/);
  assert.match(htmlSource, /!data\.cacheMode && !format\.formatId/);
  assert.match(htmlSource, /imageDownload\.disabled = Boolean\(data\.cacheMode\)/);
  assert.match(htmlSource, /if \(!data\.cacheMode\) action\.onclick/);
  assert.match(htmlSource, /data\.cacheMode \? '' : expirationNotice\(format\)/);
  assert.match(htmlSource, /window\.MediaGrabLocalCache\.save\(currentUrl, data\)/);
});

test('el E2E de YouTube usa el Short público proporcionado para las pruebas', () => {
  assert.match(workflowSource, /https:\/\/youtube\.com\/shorts\/XGDsI4Ky1Xg\?si=Doh5bREMlY2GjShb/);
  assert.doesNotMatch(workflowSource, /youtube\.com\/shorts\/0ssIKgu3O-4/);
});
