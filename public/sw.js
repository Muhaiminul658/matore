const CACHE_NAME = 'matore-edge-shell-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(['/']).catch(() => undefined);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Local edge health ping handled directly by browser service worker
  if (url.origin === self.location.origin && url.pathname === '/__matore_edge/ping') {
    event.respondWith(
      new Response(
        JSON.stringify({
          edgeActive: true,
          timestamp: Date.now(),
        }),
        {
          headers: { 'Content-Type': 'application/json' },
        }
      )
    );
    return;
  }

  // Bypass external APIs, Firebase endpoints, hosted user sites, and config files
  if (
    url.origin !== self.location.origin ||
    url.pathname.endsWith('firebase-applet-config.json') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/hosted/')
  ) {
    return;
  }

  // Network-first with cache fallback for same-origin shell resources
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
          return response;
        })
        .catch(() => caches.match('/'))
    );
  }
});
