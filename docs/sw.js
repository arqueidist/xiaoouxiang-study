const cachePrefix = `mond-${new URL(self.registration.scope).pathname}-`;
const version = `${cachePrefix}shell-v2.1-f7a39c497e2c`;
const entry = new URL("./index.html", self.registration.scope);
const assets = ["./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", event => {
  const requests = assets.map(path => new Request(new URL(path, self.registration.scope), { cache: "reload" }));
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== version).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  if (request.mode === "navigate") {
    const path = new URL(request.url).pathname;
    const scope = new URL(self.registration.scope).pathname;
    if (path === scope || path === `${scope}index.html`) {
      if (new URL(request.url).searchParams.has("_refresh")) {
        event.respondWith(fetch(request, { cache: "reload" }));
        return;
      }
      event.respondWith((async () => {
        const response = await fetch(request, { cache: "no-cache" }).catch(() => null);
        const cache = await caches.open(version).catch(() => null);
        if (response && response.ok) {
          if (cache) await cache.put(entry, response.clone()).catch(() => {});
          return response;
        }
        const offline = cache && await cache.match(entry);
        return offline || response || new Response("暂时无法连接，请联网后刷新。", {
          status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      })());
    }
  } else if (assets.some(path => new URL(path, self.registration.scope).href === request.url)) {
    event.respondWith(fetch(request).catch(async () => (await caches.open(version)).match(request)));
  }
});
