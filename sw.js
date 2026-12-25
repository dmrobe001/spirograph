// Offline support. Online, files come from the network so that a new deployment
// shows up at once; the cache answers when the network is absent or slow.
const CACHE = 'spirograph-v2';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/shapes.js', 'js/mechanics.js', 'js/cells.js', 'js/drawing.js', 'js/store.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  // Other apps on the same github.io origin keep their caches.
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('spirograph-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const network = fetch(e.request).then((r) => {
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    });
    network.catch(() => {});
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (!cached) return network;
    const slow = new Promise((resolve) => setTimeout(resolve, 2500, cached));
    return Promise.race([network.catch(() => cached), slow]);
  })());
});
