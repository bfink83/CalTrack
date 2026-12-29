// Offline shell: cache app files, network-first so updates show up when online.
const CACHE = 'caltrack-v21';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'icon.svg',
  'icon-180.png', 'icon-512.png', 'js/app.js', 'js/foods.js', 'js/store.js', 'js/scan.js',
  'js/model.js', 'js/ops.js', 'js/sync.js', 'js/search.js', 'js/learn.js', 'data/usda-sr.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API/CDN calls go straight to network
  if (/^\/(api|mcp|oauth|\.well-known)(\/|$)/.test(url.pathname)) return; // Claude connector: never cached
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))),
  );
});
