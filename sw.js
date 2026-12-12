/* Ludo Arena 3D service worker: caches the static shell so vs-Computer
 * works offline and the game installs to the home screen.
 * NEVER caches /api responses (game state is server-authoritative).
 *
 * NETWORK-FIRST for the shell (round-2 root cause): the previous
 * cache-first strategy served the OLD index/JS/CSS on the first load
 * after every deploy, so shipped fixes appeared not to take effect
 * live. Now: try network, update cache, fall back to cache offline. */
const CACHE = 'ludo-arena-v3.2.0';
const SHELL = [
  './', './index.html', './css/style.css', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png',
  './js/i18n.js', './js/ludo-rules.js', './js/bot.js',
  './js/core/version.js', './js/core/game-config.js',
  './js/core/validation.js',
  './js/core/dice-orientation.js', './js/core/perf.js', './js/core/offline.js',
  './js/core/events.js', './js/core/progression.js', './js/core/settings.js',
  './js/core/replay.js', './js/core/board-geometry.js',
  './js/core/automation.js', './js/core/dice-random.js',
  './js/core/local-store.js', './js/core/anim-core.js',
  './js/services/error-manager.js', './js/sound.js',
  './js/net.js', './js/transport/transport.js',
  './js/transport/online-transport.js', './js/transport/local-transport.js',
  './js/ui.js', './js/community.js', './js/main.js',
  './js/board2d.js', './js/firebase-config.js'
  // NOT precached (v3.1.0): './js/board3d.js' + './lib/three.module.js'
  // load lazily only for Board: 3D and are runtime-cached then.
];
self.addEventListener('install', (event) => {
  // No skipWaiting here: main.js shows an update prompt and only then
  // posts SKIP_WAITING, so a deploy never swaps the shell mid-game.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.pathname.includes('/api/')) return; // never cache intents
  if (url.origin !== self.location.origin) return; // Firebase SDK etc: network
  event.respondWith(
    fetch(event.request).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
      }
      return res;
    }).catch(() => caches.match(event.request).then((hit) => {
      if (hit) return hit;
      // Offline shell fallback for page navigations only.
      return event.request.mode === 'navigate'
        ? caches.match('./index.html') : Response.error();
    }))
  );
});
