// Offline shell cache so the installed app opens without a network.
// Every file the page loads (index.html, the modules app.js and i18n/start.js import) must be listed:
// the worker starts after the first load, so a file missing here is not cached until a later visit.
const CACHE = 'veil-vpn-v3';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'connect-target.js', 'economics.js', 'firm-suite.js', 'firm-suite.css',
  'manifest.webmanifest', 'icon.svg', 'i18n/i18n.js', 'i18n/i18n.css', 'i18n/start.js', 'i18n/catalogs.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then((r) => {
    // Only a good same-origin answer replaces the cached copy: an error page or an opaque reply must not.
    if (r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((m) => m || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
