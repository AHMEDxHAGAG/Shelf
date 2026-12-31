// CACHE, CORE and SHELL are injected by the production build. Only these public
// assets are ever written to Cache Storage. Private downloads use IndexedDB.
const allowed = new Set(SHELL);
// Check the count only. A worker upgrade must keep existing downloads readable
// even when the next navigation is offline. Never create or migrate the database.
function hasDownloads() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("shelf-downloads");
    open.onupgradeneeded = () => {
      open.transaction.abort();
      resolve(false);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const count = db.transaction("books").objectStore("books").count();
        count.onsuccess = () => resolve(count.result > 0);
        count.onerror = () => reject(count.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

async function populate(paths) {
  const cache = await caches.open(CACHE);
  const existing = new Set((await cache.keys()).map(request => new URL(request.url).pathname));
  const missing = paths.filter(path => !existing.has(path));
  for (let i = 0; i < missing.length; i += 12) {
    await cache.addAll(missing.slice(i, i + 12).map(path => new Request(path, {
      credentials: "omit",
      cache: path.startsWith("/assets/") ? "force-cache" : "reload",
      redirect: "error",
    })));
  }
}

let preparing;
function prepareReader() {
  return preparing ??= populate(SHELL).finally(() => { preparing = undefined; });
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    if (self.registration.active && await hasDownloads()) await prepareReader();
    else await populate(CORE);
  })());
});

self.addEventListener("message", event => {
  if (event.data !== "prepare-reader" || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil(prepareReader().then(() => port.postMessage(true), () => port.postMessage(false)));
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
