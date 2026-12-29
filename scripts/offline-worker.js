// CACHE and SHELL are injected by the production build. Only these public
// assets are ever written to Cache Storage. Private downloads use IndexedDB.
const allowed = new Set(SHELL);
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      for (let i = 0; i < SHELL.length; i += 12) {
        await cache.addAll(
          SHELL.slice(i, i + 12).map(
            (path) => new Request(path, { credentials: "omit", cache: "reload", redirect: "error" }),
          ),
        );
      }
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("shelf-shell-") && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api") ||
    request.headers.has("Authorization") ||
    request.headers.has("Range")
  )
    return;
  if (request.mode === "navigate") {
    if (url.pathname.includes(".") && url.pathname !== "/index.html") return;
    event.respondWith(
      fetch(request).catch(
        async () => (await (await caches.open(CACHE)).match("/index.html")) || Response.error(),
      ),
    );
  } else if (allowed.has(url.pathname) && !url.search) {
    event.respondWith(
      (async () => (await (await caches.open(CACHE)).match(url.pathname)) || fetch(request))(),
    );
  }
});
