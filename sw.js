/**
 * SyncBeat service worker.
 *
 * Strategy:
 *  - install precaches the app shell; any single optional asset failing to
 *    cache does not abort the install (the old worker failed the whole install
 *    if one URL 404'd).
 *  - navigations are network-first with a cached shell fallback: a deploy is
 *    picked up immediately, but an offline reload still boots.
 *  - hashed /assets/* are cache-first and immutable — the filename is the
 *    version, so a stale asset can never be served under a new hash.
 *  - /api/* and /ws are never cached.
 */
const VERSION = 'v2.0.0';
const SHELL = `sb-shell-${VERSION}`;
const ASSETS = `sb-assets-${VERSION}`;
const SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/favicon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await Promise.all(
        SHELL_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(SHELL);
          cache.put('/index.html', fresh.clone());
          return fresh;
        } catch {
          const cache = await caches.open(SHELL);
          return (
            (await cache.match('/index.html')) ||
            (await cache.match('/')) ||
            new Response('<h1>Offline</h1><p>Reconnect to keep listening.</p>', {
              headers: { 'content-type': 'text/html; charset=utf-8' },
              status: 503,
            })
          );
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSETS);
        const hit = await cache.match(request);
        if (hit) return hit;
        const fresh = await fetch(request);
        if (fresh.ok) cache.put(request, fresh.clone());
        return fresh;
      })(),
    );
  }
});
