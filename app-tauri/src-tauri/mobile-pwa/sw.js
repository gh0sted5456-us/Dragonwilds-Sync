const ICON_CACHE = 'dws-mod-icons-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'GET' && url.pathname.startsWith('/api/v1/mods/icon/')) {
    event.respondWith(
      caches.open(ICON_CACHE).then(async (cache) => {
        const cached = await cache.match(url.pathname);
        if (cached) return cached;
        const fresh = await fetch(event.request);
        if (fresh && fresh.ok) {
          cache.put(url.pathname, fresh.clone()).catch(() => {});
        }
        return fresh;
      })
    );
  }
});
