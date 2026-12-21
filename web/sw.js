self.addEventListener("install", event => {
  event.waitUntil(caches.open(shell.cacheName).then(cache =>
    cache.addAll(shell.assets.map(file => new Request(file, {cache: "reload", credentials: "omit"})))
  ));
});

self.addEventListener("message", event => {
  if (event.data === "switch") self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith("dokusho-shell-") && key !== shell.cacheName)
    .map(key => caches.delete(key)))));
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  if (!shell.assets.includes(file)) return;
  event.respondWith(caches.open(shell.cacheName).then(async cache =>
    await cache.match(file) ?? fetch(event.request)
  ));
});
