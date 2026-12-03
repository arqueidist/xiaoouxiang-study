const cachePrefix = `mond-${new URL(self.registration.scope).pathname}-`;
const version = `${cachePrefix}6b1816ae4257`;
const assets = ["./index.html", "./styles.css", "./app.js", "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", event => {
  const requests = assets.map(path => new Request(new URL(path, self.registration.scope), { cache: "reload" }));
  event.waitUntil(caches.open(version).then(cache => cache.addAll(requests)));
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
      event.respondWith(fetch(request).catch(async () => {
        const cache = await caches.open(version);
        return cache.match(new URL("./index.html", self.registration.scope));
      }));
    }
  } else if (assets.some(path => new URL(path, self.registration.scope).href === request.url)) {
    event.respondWith(fetch(request).catch(async () => (await caches.open(version)).match(request)));
  }
});
