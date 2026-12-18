'use strict';

const CACHE_NAME = 'mediagrab-shell-v1';
const APP_SHELL = [
  '/',
  '/video-resolution.js',
  '/download-cache.js',
  '/creator-feed.js',
  '/text-tone.css'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('mediagrab-shell-') && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache API responses: they can contain short-lived permissions or provider URLs.
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match('/');
      const refresh = fetch(request).then(response => {
        if (response && response.ok) cache.put('/', response.clone());
        return response;
      }).catch(() => null);
      if (cached) {
        event.waitUntil(refresh.then(() => undefined));
        return cached;
      }
      return (await refresh) || Response.error();
    })());
    return;
  }

  if (request.destination === 'script' || request.destination === 'style' || url.pathname.startsWith('/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      const refresh = fetch(request).then(response => {
        if (response && response.ok) cache.put(request, response.clone());
        return response;
      }).catch(() => null);
      if (cached) {
        event.waitUntil(refresh.then(() => undefined));
        return cached;
      }
      return (await refresh) || Response.error();
    })());
  }
});
