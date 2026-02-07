/* Simple offline cache (app shell) */
const CACHE = "urlaubsplaner-cache-v3-3-blue";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./data/seed.json",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async ()=>{
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS);
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async ()=>{
    const keys = await caches.keys();
    await Promise.all(keys.map(k => (k === CACHE ? null : caches.delete(k))));
    self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  event.respondWith((async ()=>{
    const req = event.request;
    const url = new URL(req.url);
    // same-origin: cache-first
    if (url.origin === location.origin){
      const cached = await caches.match(req);
      if (cached) return cached;
      const res = await fetch(req);
      const cache = await caches.open(CACHE);
      cache.put(req, res.clone());
      return res;
    }
    // cross-origin: network-first
    try{
      return await fetch(req);
    }catch{
      const cached = await caches.match(req);
      return cached || Response.error();
    }
  })());
});
