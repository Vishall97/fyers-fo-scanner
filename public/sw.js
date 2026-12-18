const CACHE_NAME = 'fo-desk-shell-v3.0.0';
const DATA_CACHE = 'fo-desk-data-v3.0.0';

const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== DATA_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never intercept cross-origin, OAuth redirects, or non-GET mutations
  if (url.origin !== self.location.origin || request.method !== 'GET' || url.pathname.startsWith('/auth/')) {
    return;
  }

  // Network-first with offline cache fallback for read-only dashboard state
  if (url.pathname === '/api/state') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(DATA_CACHE).then((cache) => cache.put('/api/state', copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match('/api/state');
          if (cached) {
            const body = await cached.json();
            body.offlineSnapshot = true;
            return new Response(JSON.stringify(body), {
              headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Offline-Snapshot': '1' }
            });
          }
          return new Response(JSON.stringify({ error: 'Offline and no cached snapshot yet.' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8' }
          });
        })
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // HTML Document Navigations (including query-string URLs like /?tab=active or /?action=scan):
  // Always fall back to cached /index.html so respondWith() never resolves to undefined offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return res;
        })
        .catch(async () => {
          return (
            (await caches.match(request)) ||
            (await caches.match('/index.html')) ||
            (await caches.match('/')) ||
            new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } })
          );
        })
    );
    return;
  }

  // Static Assets (CSS/JS/Icons/Manifest): Network-first with guaranteed Response fallback
  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return res;
      })
      .catch(async () => {
        return (
          (await caches.match(request)) ||
          (await caches.match(url.pathname)) ||
          new Response('', { status: 504 })
        );
      })
  );
});
