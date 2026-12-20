const CACHE_NAME = "mila-yaelnet-v89";
const FSRS_ADAPTER_URL = "/static/fsrs-engine.mjs?v=4";
const FSRS_CDN_URL = "https://cdn.jsdelivr.net/npm/ts-fsrs@6.0.1/+esm";
const CORE_ASSETS = [
  "/",
  "/health",
  "/static/style.css",
  "/static/error-monitoring.js?v=1",
  "/static/catalog.js?v=3",
  "/static/catalog-data.json?v=1",
  "/static/word-index.js?v=1",
  "/static/expanded-vocabulary.js?v=1",
  "/static/academic-stage-data.js?v=1",
  "/static/stage-vocabulary.js?v=1",
  "/static/quiz-engine.js",
  "/static/fsrs-engine.mjs?v=4",
  "/static/storage.js",
  "/static/app.js",
  "/static/adaptive.css?v=2",
  "/static/premium-design.css?v=2",
  "/manifest",
  "/static/icon.svg",
  "/static/vendor/supabase.umd.js",
  "/static/adaptive-engine.js?v=5",
  "/static/adaptive-ui.js?v=5",
  "/static/smart-learning-engine.mjs?v=2",
  "/static/ai-client.mjs?v=4",
  "/static/smart-learning-ui.mjs?v=5",
  "/static/reading-lab.mjs?v=3",
  "/static/expression-storage.js?v=2",
  "/static/expression-library.js?v=2",
  "/static/expression-session.js?v=1",
  "/static/expression-memory.mjs?v=1",
  "/static/expression-ui.js?v=11",
  "/sync-config.js?v=3",
  "/sync.js?v=15",
  "/sync-merge-core.mjs?v=6",
  "/sync-core.mjs?v=9",
  "/sync-settings-core.mjs?v=3"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(CORE_ASSETS.map((asset) => cache.add(asset)));
    // The application cannot start without its catalogue or FSRS. Do not
    // activate a new shell unless these mandatory, versioned runtime assets
    // are safely available offline.
    try {
      if (!(await cache.match("/static/catalog-data.json?v=1"))) await cache.add("/static/catalog-data.json?v=1");
      if (!(await cache.match("/static/catalog.js?v=3"))) await cache.add("/static/catalog.js?v=3");
      if (!(await cache.match(FSRS_ADAPTER_URL))) await cache.add(FSRS_ADAPTER_URL);
      if (!(await cache.match(FSRS_CDN_URL))) await cache.add(FSRS_CDN_URL);
    } catch (error) {
      console.error("Required catalogue or FSRS runtime could not be cached; keeping the previous service worker.", error);
      throw error;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("mila-yaelnet-") && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.href === FSRS_CDN_URL) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(FSRS_CDN_URL);
      if (cached) return cached;
      try {
        const fresh = await fetch(request);
        if (fresh.ok) cache.put(FSRS_CDN_URL, fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        return cached || Response.error();
      }
    })());
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        const cache = await caches.open(CACHE_NAME);
        cache.put("/", fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        return (await caches.match("/")) || Response.error();
      }
    })());
    return;
  }

  const assetPath = url.pathname + url.search;
  if (CORE_ASSETS.includes(assetPath) || CORE_ASSETS.includes(url.pathname) ||
      url.pathname.startsWith("/static/") || url.pathname === "/manifest") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const fresh = await fetch(request);
        if (fresh.ok) cache.put(request, fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        return cached || Response.error();
      }
    })());
  }
});
