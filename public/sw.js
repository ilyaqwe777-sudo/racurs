const shell = 'kadr-shell-v2-1-1c';
const essentials = [
  '/', '/app.js', '/ui.js', '/market.js', '/reference.js', '/vision/features.js', '/pricing.js', '/schedule.js', '/security.js', '/studio.js', '/styles.css', '/icons.css',
  '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  '/fonts/onest-cyrillic.woff2', '/fonts/onest-cyrillic-ext.woff2', '/fonts/onest-latin.woff2',
  '/fonts/lucide.woff2', '/images/photohero.webp',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(shell).then(cache => cache.addAll(essentials)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('kadr-shell-') && key !== shell)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    if (['/admin', '/admin/', '/admin.html'].includes(url.pathname)) return;
    event.respondWith(fetch(request).catch(() => caches.match('/')));
    return;
  }
  if (['/vision/net.json', '/vision/weights.bin', '/vision/analyze.js', '/vision/tf.min.cjs'].includes(url.pathname)) {
    event.respondWith(caches.open(shell).then(async cache => {
      const existing = await cache.match(request);
      if (existing) return existing;
      const response = await fetch(request);
      if (response.ok && !response.redirected) await cache.put(request, response.clone()).catch(() => {});
      return response;
    }));
    return;
  }
  if (essentials.includes(url.pathname) || url.pathname.startsWith('/images/')) {
    if (url.pathname.startsWith('/images/')) {
      event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
      return;
    }
    event.respondWith(fetch(request).catch(() => caches.match(request)));
  }
});
