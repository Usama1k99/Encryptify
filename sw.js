// Keeps Encryptify working offline. Online, the network always wins, so a new deployment
// is picked up on the next visit and there's no version number to maintain.
const CACHE = "encryptify";
const FILES = [
    "/", "/enigmatrix", "/image", "/text", "/how-it-works",
    "/static/css/style.css",
    "/static/fonts/atkinson-next.woff2", "/static/fonts/atkinson-mono.woff2",
    "/static/img/icon.svg", "/static/img/lining-files.svg", "/static/img/lining-hide.svg",
    "/static/img/lining-picit.svg", "/static/img/lining-picture.svg", "/static/img/lining-text.svg",
    "/static/js/theme.js", "/static/js/engine-client.js",
    "/static/js/engine/enigmatrix.js", "/static/js/engine/enigmatrix-fast.js",
    "/static/js/engine/enigmatrix-wasm.js", "/static/js/engine/errors.js", "/static/js/engine/image.js",
    "/static/js/engine/keys.js", "/static/js/engine/mt19937.js", "/static/js/engine/png.js",
    "/static/js/engine/rsa.js", "/static/js/engine/sha512.js", "/static/js/engine/text.js",
    "/static/js/engine/worker.js",
    "/static/js/ui/common.js", "/static/js/ui/files.js", "/static/js/ui/home.js",
    "/static/js/ui/images.js", "/static/js/ui/picture.js", "/static/js/ui/text.js",
];

self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        try {
            const response = await fetch(request);
            if (response.ok) event.waitUntil(cache.put(request, response.clone()));
            return response;
        } catch (err) {
            const saved = await cache.match(request, { ignoreSearch: true });
            if (saved) return saved;
            throw err;
        }
    })());
});
