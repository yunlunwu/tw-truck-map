const CACHE_NAME = 'tw-truck-map-shell-v1';
const CORE_ASSETS = ['/', '/manifest.webmanifest', '/favicon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const manifestResponse = await fetch('/precache-manifest.json');
    if (!manifestResponse.ok) throw new Error(`Precache manifest returned HTTP ${manifestResponse.status}`);
    const assets = await manifestResponse.json();
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll([...CORE_ASSETS, ...assets]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('tw-truck-map-shell-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put('/', response.clone());
        }
        return response;
      } catch {
        const cache = await caches.open(CACHE_NAME);
        const response = await cache.match(request) || await cache.match('/');
        if (!response) throw new Error('Offline app shell is not cached');
        return response;
      }
    })());
    return;
  }

  const isAppAsset = ['script', 'style', 'image', 'font'].includes(request.destination)
    || url.pathname.startsWith('/assets/');
  if (!isAppAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreVary: true });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const appWindow = windows.find((client) => 'focus' in client);
    if (appWindow) return appWindow.focus();
    return self.clients.openWindow('/');
  })());
});
