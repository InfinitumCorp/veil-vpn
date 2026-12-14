// Offline shell cache so the installed app opens without a network.
const CACHE = 'veil-vpn-v3';
// Every file the page loads must be listed (test/app-offline.test.js checks it).
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'connect-target.js', 'economics.js', 'firm-suite.css', 'firm-suite.js', 'manifest.webmanifest', 'icon.svg',
  'i18n/i18n.js', 'i18n/i18n.css', 'i18n/start.js', 'i18n/catalogs.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then((r) => {
    // Only good answers from the app's own origin: an error page must not replace a working file.
    if (r.status === 200 && new URL(e.request.url).origin === self.location.origin) {
      const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return r;
  }).catch(() => caches.match(e.request).then((m) => m
    // The page itself can stand in for another page address, never for a script or a style sheet.
    || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
