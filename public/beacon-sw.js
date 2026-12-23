// Lets the beacon page open again in a place without signal. It handles only pages under /beacon/ and the files they
// load; positions are stored and sent by the page itself.
const CACHE = "trailguard-beacon-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith("trailguard-beacon-") && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

// The page's files were loaded before this worker existed, so the page tells it which ones they are.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "keep") return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const wanted = [...new Set([event.data.page, ...event.data.files])].filter((url) => new URL(url, self.location.origin).origin === self.location.origin);
    await Promise.all(wanted.map(async (url) => {
      if (url !== event.data.page && (await cache.match(url))) return;
      const response = await fetch(url, { cache: "no-cache" });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      await cache.put(url, response);
    }));
    event.source?.postMessage({ type: "kept" });
  })().catch(() => undefined));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") event.respondWith(page(request, url));
  else if (url.pathname.startsWith("/_next/static/")) event.respondWith(file(request));
});

/** The newest page when there is a signal, the kept one when there is none or it crawls. */
async function page(request, url) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(url.pathname);
  try {
    const response = await fetch(request, kept ? { signal: AbortSignal.timeout(5000) } : {});
    return response.ok || !kept ? response : kept;
  } catch (error) {
    if (kept) return kept;
    throw error;
  }
}

/** File names under /_next/static change with their content, so a kept one is always right. */
async function file(request) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(request.url);
  if (kept) return kept;
  const response = await fetch(request);
  if (response.ok) await cache.put(request.url, response.clone());
  return response;
}
