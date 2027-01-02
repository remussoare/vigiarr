/* Vigiarr Service Worker — PWA shell caching & native Web Push */
const CACHE_NAME = 'vigiarr-shell-v2';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(['/', '/vigiarr.png', '/manifest.webmanifest']).catch(() => undefined)),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;

  // Cache-first for hashed static assets (/assets/*) and local self-hosted fonts (/fonts/*)
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone()).catch(() => undefined);
        return fresh;
      }),
    );
    return;
  }

  // Network-first for navigation requests and /
  if (req.mode === 'navigate' || url.pathname === '/') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy).catch(() => undefined));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match('/');
          return cached || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        }),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = { title: 'Vigiarr', body: event.data.text() };
    }
  }
  const title = data.title || 'Vigiarr';
  const body = data.body || '';
  const icon = data.icon || '/vigiarr.png';
  const url = data.url || '/';
  const tag = data.tag || undefined;
  const actions = Array.isArray(data.actions) ? data.actions : undefined;
  const actionUrls = data.actionUrls && typeof data.actionUrls === 'object' ? data.actionUrls : {};

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon,
      badge: '/vigiarr.png',
      tag,
      data: { url, actionUrls },
      actions,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const actionUrls = data.actionUrls || {};
  const actionTarget = event.action ? actionUrls[event.action] : undefined;
  const target = actionTarget || data.url || '/';

  // Signed one-tap button endpoints (/api/hooks/boton/...) run directly in background
  if (typeof target === 'string' && target.includes('/api/hooks/boton/')) {
    event.waitUntil(fetch(target, { method: 'POST' }).catch(() => undefined));
    return;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      const targetUrl = new URL(target, self.location.origin).href;
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.focus().then((focused) => {
            if (focused && 'navigate' in focused && focused.url !== targetUrl) {
              return focused.navigate(targetUrl).catch(() => focused);
            }
            return focused;
          });
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
