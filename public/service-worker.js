'use strict';

importScripts('/share-target.js');

const CACHE_NAME = 'mediagrab-shell-v3';
const SHARE_INBOX_CACHE = 'mediagrab-share-inbox-v1';
const SHARE_INBOX_PATH = '/__share-inbox__';
const APP_SHELL = ['/', '/manifest.webmanifest', '/share-target.js', '/video-resolution.js', '/download-cache.js', '/creator-feed.js', '/text-tone.css'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('mediagrab-shell-') && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith((async () => {
      try {
        const form = await request.formData();
        const payload = {url: form.get('url'), text: form.get('text'), title: form.get('title')};
        const sharedUrl = self.MediaGrabShareTarget?.extractSharedUrl(payload) || null;
        const diagnostics = self.MediaGrabShareTarget?.describeSharedPayload(payload) || null;
        const inbox = await caches.open(SHARE_INBOX_CACHE);
        const inboxRequest = new Request(new URL(SHARE_INBOX_PATH, self.location.origin));
        await inbox.put(inboxRequest, new Response(JSON.stringify({sharedUrl, diagnostics, createdAt: Date.now()}), {
          headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}
        }));
        return Response.redirect(new URL('/?share_pending=1', self.location.origin).toString(), 303);
      } catch {
        return Response.redirect(new URL('/?share_error=invalid', self.location.origin).toString(), 303);
      }
    })());
    return;
  }

  if (request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode !== 'navigate' && request.destination !== 'script' && request.destination !== 'style') return;
  const cacheKey = request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html') ? '/' : request;
  const refresh = caches.open(CACHE_NAME).then(cache => fetch(request).then(response => { if (response && response.ok) cache.put(cacheKey, response.clone()); return response; }));
  event.waitUntil(refresh.then(() => undefined).catch(() => undefined));
  event.respondWith(caches.open(CACHE_NAME).then(cache => cache.match(cacheKey)).then(cached => cached || refresh).catch(() => refresh));
});
