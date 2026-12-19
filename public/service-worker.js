'use strict';

importScripts('/share-target.js');

const CACHE_NAME = 'mediagrab-shell-v2';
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
        const sharedUrl = self.MediaGrabShareTarget?.extractSharedUrl({url: form.get('url'), text: form.get('text'), title: form.get('title')});
        if (!sharedUrl) return Response.redirect(new URL('/?share_error=missing', self.location.origin).toString(), 303);
        const destination = new URL('/', self.location.origin);
        destination.searchParams.set('shared_url', sharedUrl);
        return Response.redirect(destination.toString(), 303);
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
