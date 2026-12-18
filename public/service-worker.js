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
  if (request.mode !== 'navigate' && request.destination !== 'script' &&
      request.destination !== 'style' && !url.pathname.startsWith('/')) return;

  const cacheKey = request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html') ? '/' : request;
  const refresh = caches.open(CACHE_NAME).then(cache =>
    fetch(request).then(response => {
      if (response && response.ok) cache.put(cacheKey, response.clone());
      return response;
    })
  );
  // Extend the event lifetime for background refresh; this is registered synchronously.
  event.waitUntil(refresh.then(() => undefined).catch(() => undefined));
  event.respondWith(
    caches.open(CACHE_NAME)
      .then(cache => cache.match(cacheKey))
      .then(cached => cached || refresh)
      .catch(() => refresh)
  );
});
