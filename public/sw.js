// Offline support: the app is a single HTML file; optional device assets are cached on first use.
const CACHE = "aether-shell-v1";
// The speech model is deliberately not intercepted: Vosk caches it in IndexedDB itself, and
// proxying that large download through a service worker stalls model initialisation.
const ASSET_HOSTS = ["cdn.jsdelivr.net", "storage.googleapis.com"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./index.html"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("aether-shell-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const local = url.origin === self.location.origin;
  if (!local && !ASSET_HOSTS.includes(url.hostname)) return;
  if (url.pathname.endsWith(".tar.gz")) return;
  if (req.mode === "navigate") {
    // network first so updates arrive; cached shell when offline
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put("./index.html", copy));
          }
          return res;
        })
        .catch(() => caches.match("./index.html")),
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
