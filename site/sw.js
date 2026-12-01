/*
 * Drop-Golf service worker: lets the game load and play offline.
 *
 * Network first: when online, the player always gets the latest release, as they
 * did before (staticwebapp.config.json sends no-cache). Each response is also
 * kept in a cache, which is used when the network is unavailable or too slow.
 * Courses are generated in the browser, so every hole, past and today's, plays
 * offline once the page itself is cached.
 */
const CACHE = 'drop-golf-v2';     // v2: pages other than the game no longer overwrite its cached copy
const CORE = [
    '/',
    '/drop-golf.js',
    '/drop-golf.css',
    '/manifest.webmanifest',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
];
const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // ?hole=N and #r=... are read by the game page itself, so every load of the game is the
    // same document. Other pages (privacy.html) are kept under their own path.
    const isGame = req.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html');
    const cacheKey = isGame ? '/' : url.pathname;

    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const net = fetch(req).then(res => {
            if (res.ok) cache.put(cacheKey, res.clone());
            return res;
        });
        net.catch(() => { /* handled below; avoids an "unhandled rejection" warning when the cache answered */ });
        try {
            return await Promise.race([
                net,
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS)),
            ]);
        } catch (err) {
            const hit = await cache.match(cacheKey);
            if (hit) return hit;
            return net;      // nothing cached yet: keep waiting on the network (or fail with its error)
        }
    })());
});
